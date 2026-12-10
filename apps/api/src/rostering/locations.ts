import { type LocationDto, type RemoveLocationResultDto, updateShopSchema } from '@lemonfizz/shared';
import { and, eq, gt, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requirePermission } from '../auth/plugin';
import { syncAllDerivedConversations } from '../chat/membership';
import type { AppContext, RealtimeApi } from '../context';
import type { DbOrTx } from '../db/client';
import { rosters, shifts, shops } from '../db/schema';
import { badRequest, conflict, notFound, parse } from '../lib/errors';
import { logChange } from './common';

const idParams = z.object({ id: z.uuid() });

export function validTimezone(timezone: string): boolean {
  try {
    Intl.DateTimeFormat('en-AU', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/** Every shop, open first, with what's attached to it. */
export async function listLocations(db: DbOrTx, onlyId?: string): Promise<LocationDto[]> {
  const rows = await db.execute<{
    id: string;
    name: string;
    slug: string;
    address: string | null;
    timezone: string;
    active: boolean;
    created_at: Date | string;
    business_count: number;
    upcoming_shifts: number;
    total_shifts: number;
  }>(sql`
    select s.id, s.name, s.slug, s.address, s.timezone, s.active, s.created_at,
      (select count(*)::int from business_shops bs where bs.shop_id = s.id) as business_count,
      (select count(*)::int from shifts sh
        where sh.shop_id = s.id and sh.status <> 'cancelled' and sh.starts_at > now()) as upcoming_shifts,
      (select count(*)::int from shifts sh where sh.shop_id = s.id) as total_shifts
    from shops s
    ${onlyId ? sql`where s.id = ${onlyId}` : sql``}
    order by s.active desc, s.name asc`);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    slug: r.slug,
    address: r.address,
    timezone: r.timezone,
    active: r.active,
    businessCount: r.business_count,
    upcomingShifts: r.upcoming_shifts,
    totalShifts: r.total_shifts,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

async function loadLocation(db: DbOrTx, id: string): Promise<LocationDto> {
  const [location] = await listLocations(db, id);
  if (!location) throw notFound('Location not found');
  return location;
}

/**
 * Locations (shops): list, edit, close or delete, reopen. Adding one is POST /shops, which also
 * creates its roster and chat.
 */
export function locationRoutes(app: FastifyInstance, ctx: AppContext, realtime: RealtimeApi) {
  const resyncChats = async () => {
    for (const change of await syncAllDerivedConversations(ctx.db)) {
      realtime.toUsers([...change.added, ...change.removed], 'conversation.updated', {
        conversationId: change.conversationId,
      });
    }
  };

  app.get('/locations', async (req): Promise<LocationDto[]> => {
    requirePermission(req, 'settings.manage');
    return listLocations(ctx.db);
  });

  /** Renames, moves or reopens a location. Its shop roster keeps the shop's name. */
  app.patch('/shops/:id', async (req): Promise<LocationDto> => {
    const actor = requirePermission(req, 'settings.manage');
    const { id } = parse(idParams, req.params);
    const input = parse(updateShopSchema, req.body);
    const current = await loadLocation(ctx.db, id);
    if (input.timezone && !validTimezone(input.timezone)) throw badRequest('Unknown time zone');

    const reopening = input.active === true && !current.active;
    await ctx.db.transaction(async (tx) => {
      await tx
        .update(shops)
        .set({
          name: input.name ?? current.name,
          address: input.address === undefined ? current.address : input.address,
          timezone: input.timezone ?? current.timezone,
          active: reopening ? true : current.active,
        })
        .where(eq(shops.id, id));
      const [roster] = await tx
        .select({ id: rosters.id })
        .from(rosters)
        .where(and(eq(rosters.shopId, id), eq(rosters.kind, 'shop')))
        .limit(1);
      if (roster) {
        await tx
          .update(rosters)
          .set({
            name: input.name ?? current.name,
            archivedAt: reopening ? null : undefined,
            updatedAt: new Date(),
          })
          .where(eq(rosters.id, roster.id));
        if (reopening) await logChange(tx, { rosterId: roster.id, actorId: actor.id, action: 'reopened' });
      }
    });
    if (reopening) await resyncChats();
    return loadLocation(ctx.db, id);
  });

  /**
   * Removes a location. One that has never been rostered or chatted in is deleted outright.
   * Otherwise it is closed: hidden everywhere, its roster archived, future drafts removed and
   * vendors taken out of its chat, while past shifts, hours and which businesses traded there
   * stay on record for when it reopens. Refused while published
   * shifts are still to come, because people have been told about them.
   */
  app.delete('/shops/:id', async (req): Promise<RemoveLocationResultDto> => {
    const actor = requirePermission(req, 'settings.manage');
    const { id } = parse(idParams, req.params);
    const location = await loadLocation(ctx.db, id);

    const [upcoming] = await ctx.db
      .select({ n: sql<number>`count(*)::int` })
      .from(shifts)
      .where(and(eq(shifts.shopId, id), eq(shifts.status, 'published'), gt(shifts.startsAt, new Date())));
    if ((upcoming?.n ?? 0) > 0) {
      throw conflict(
        `${location.name} has ${upcoming?.n} published ${upcoming?.n === 1 ? 'shift' : 'shifts'} still to come. Cancel or move ${upcoming?.n === 1 ? 'it' : 'them'} first.`,
      );
    }

    const [chat] = await ctx.db.execute<{ n: number }>(sql`
      select count(*)::int as n from messages m
      join conversations c on c.id = m.conversation_id
      where c.kind = 'location' and c.shop_id = ${id}`);
    const [credited] = await ctx.db.execute<{ n: number }>(sql`
      select count(*)::int as n from shift_assignments where credited_shop_id = ${id}`);
    // Deleting the shop deletes rosters linked to it; a custom roster may have shifts elsewhere.
    const [linked] = await ctx.db.execute<{ n: number }>(sql`
      select count(*)::int as n from shifts sh join rosters r on r.id = sh.roster_id
      where r.shop_id = ${id}`);
    const unused =
      location.totalShifts === 0 &&
      (linked?.n ?? 0) === 0 &&
      (chat?.n ?? 0) === 0 &&
      (credited?.n ?? 0) === 0;

    if (unused) {
      // Its roster, opening hours, blocks, chat and any admin access limited to it go with it.
      await ctx.db.delete(shops).where(eq(shops.id, id));
      await resyncChats();
      return { outcome: 'deleted', draftsRemoved: 0 };
    }

    const draftsRemoved = await ctx.db.transaction(async (tx) => {
      const removed = await tx
        .delete(shifts)
        .where(and(eq(shifts.shopId, id), eq(shifts.status, 'draft'), gt(shifts.startsAt, new Date())))
        .returning({ id: shifts.id, rosterId: shifts.rosterId });
      await tx.update(shops).set({ active: false }).where(eq(shops.id, id));
      const [roster] = await tx
        .update(rosters)
        .set({ archivedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(rosters.shopId, id), eq(rosters.kind, 'shop')))
        .returning({ id: rosters.id });
      if (roster) {
        await logChange(tx, {
          rosterId: roster.id,
          actorId: actor.id,
          action: 'closed',
          detail: { draftsRemoved: removed.length },
        });
      }
      return removed.length;
    });
    await resyncChats();
    return { outcome: 'closed', draftsRemoved };
  });
}
