import {
  type BlockDto,
  commitmentSchema,
  creditSchema,
  type HoursReportDto,
  type HoursRowDto,
  type MyHoursDto,
  todayIn,
} from '@lemonfizz/shared';
import { and, asc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Actor } from '../access/actor';
import { audit } from '../audit/log';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import type { DbOrTx } from '../db/client';
import { blocks, businesses, businessShops, hourCommitments, shiftAssignments, shops } from '../db/schema';
import { toCsv } from '../lib/csv';
import { badRequest, forbidden, notFound, parse } from '../lib/errors';
import { newId } from '../lib/ids';
import { governingShop } from './access';
import { logChange, tzOr } from './common';
import type { HoursLookup } from './shifts';
import { loadShift, withWarnings } from './shifts';

type BlockRow = typeof blocks.$inferSelect;

export const toBlockDto = (b: BlockRow): BlockDto => ({
  id: b.id,
  shopId: b.shopId,
  name: b.name,
  startsOn: b.startsOn,
  endsOn: b.endsOn,
  renewalDeadline: b.renewalDeadline,
});

interface Minutes {
  allocated: number;
  completed: number;
  draft: number;
}

/**
 * Minutes credited to a shop during a block, per business. A shift counts towards the block
 * containing its local date at the credited shop; ended assignments and cancelled shifts don't count.
 */
export async function creditedMinutes(
  db: DbOrTx,
  shopId: string,
  block: Pick<BlockRow, 'startsOn' | 'endsOn'>,
) {
  const rows = await db.execute<{
    business_id: string;
    allocated: number;
    completed: number;
    draft: number;
  }>(sql`
    select sa.business_id,
      coalesce(sum(extract(epoch from s.ends_at - s.starts_at) / 60)
        filter (where s.status = 'published' and s.ends_at > now()), 0)::int as allocated,
      coalesce(sum(extract(epoch from s.ends_at - s.starts_at) / 60)
        filter (where s.status = 'published' and s.ends_at <= now()), 0)::int as completed,
      coalesce(sum(extract(epoch from s.ends_at - s.starts_at) / 60)
        filter (where s.status = 'draft'), 0)::int as draft
    from shift_assignments sa
    join shifts s on s.id = sa.shift_id
    join shops cs on cs.id = sa.credited_shop_id
    where sa.status = 'active'
      and sa.credited_shop_id = ${shopId}
      and sa.business_id is not null
      and (s.starts_at at time zone cs.timezone)::date between ${block.startsOn}::date and ${block.endsOn}::date
    group by sa.business_id
  `);
  const out = new Map<string, Minutes>();
  for (const r of rows)
    out.set(r.business_id, { allocated: r.allocated, completed: r.completed, draft: r.draft });
  return out;
}

export async function blockOn(db: DbOrTx, shopId: string, date: string): Promise<BlockRow | undefined> {
  const [b] = await db
    .select()
    .from(blocks)
    .where(and(eq(blocks.shopId, shopId), lte(blocks.startsOn, date), gte(blocks.endsOn, date)))
    .limit(1);
  return b;
}

/** For the roster builder: each business's required and allocated (incl. drafts) minutes. */
export function hoursLookup(db: DbOrTx): HoursLookup {
  return async (shopId, date) => {
    const block = await blockOn(db, shopId, date);
    if (!block) return null;
    const minutes = await creditedMinutes(db, shopId, block);
    const commitments = await db.select().from(hourCommitments).where(eq(hourCommitments.blockId, block.id));
    const out = new Map<string, { requiredMinutes: number | null; allocatedMinutes: number }>();
    const ids = new Set([...minutes.keys(), ...commitments.map((c) => c.businessId)]);
    for (const id of ids) {
      const m = minutes.get(id);
      out.set(id, {
        requiredMinutes: commitments.find((c) => c.businessId === id)?.requiredMinutes ?? null,
        allocatedMinutes: (m?.allocated ?? 0) + (m?.completed ?? 0) + (m?.draft ?? 0),
      });
    }
    return out;
  };
}

export async function hoursReport(db: DbOrTx, block: BlockRow): Promise<HoursReportDto> {
  const [shop] = await db.select().from(shops).where(eq(shops.id, block.shopId)).limit(1);
  const minutes = await creditedMinutes(db, block.shopId, block);
  const commitments = await db.select().from(hourCommitments).where(eq(hourCommitments.blockId, block.id));
  const trading = await db
    .select({ businessId: businessShops.businessId })
    .from(businessShops)
    .where(eq(businessShops.shopId, block.shopId));
  const ids = [
    ...new Set([
      ...minutes.keys(),
      ...commitments.map((c) => c.businessId),
      ...trading.map((t) => t.businessId),
    ]),
  ];
  const names = ids.length
    ? await db
        .select({ id: businesses.id, name: businesses.name, status: businesses.status })
        .from(businesses)
        .where(inArray(businesses.id, ids))
        .orderBy(asc(businesses.name))
    : [];
  const rows: HoursRowDto[] = names
    .filter(
      (b) => b.status !== 'former' || minutes.has(b.id) || commitments.some((c) => c.businessId === b.id),
    )
    .map((b) => {
      const m = minutes.get(b.id);
      const c = commitments.find((x) => x.businessId === b.id);
      return {
        business: { id: b.id, name: b.name },
        requiredMinutes: c?.requiredMinutes ?? null,
        note: c?.note ?? null,
        allocatedMinutes: m?.allocated ?? 0,
        completedMinutes: m?.completed ?? 0,
        draftMinutes: m?.draft ?? 0,
      };
    });
  return { block: toBlockDto(block), shop: { id: block.shopId, name: shop?.name ?? '' }, rows };
}

const canSeeHours = (actor: Actor, shopId: string) =>
  actor.can('hours.manage', shopId) || actor.can('roster.view', shopId) || actor.can('roster.manage', shopId);

const blockQuery = z.object({ blockId: z.uuid() });
const assignmentParams = z.object({ id: z.uuid() });

/** Each business's hours at each open shop it trades at, in that shop's current block. */
export async function currentHours(db: DbOrTx, businessIds: string[]): Promise<MyHoursDto[]> {
  if (businessIds.length === 0) return [];
  const links = await db
    .select({
      businessId: businessShops.businessId,
      businessName: businesses.name,
      shopId: shops.id,
      shopName: shops.name,
      timezone: shops.timezone,
    })
    .from(businessShops)
    .innerJoin(businesses, eq(businesses.id, businessShops.businessId))
    .innerJoin(shops, eq(shops.id, businessShops.shopId))
    .where(
      and(
        inArray(businessShops.businessId, businessIds),
        ne(businesses.status, 'former'),
        eq(shops.active, true),
      ),
    )
    .orderBy(asc(businesses.name), asc(shops.name));

  const out: MyHoursDto[] = [];
  const cache = new Map<string, { block: BlockRow; minutes: Map<string, Minutes> } | null>();
  for (const link of links) {
    if (!cache.has(link.shopId)) {
      const block = await blockOn(db, link.shopId, todayIn(tzOr(link.timezone)));
      cache.set(
        link.shopId,
        block ? { block, minutes: await creditedMinutes(db, link.shopId, block) } : null,
      );
    }
    const current = cache.get(link.shopId);
    if (!current) continue;
    const [commitment] = await db
      .select()
      .from(hourCommitments)
      .where(
        and(eq(hourCommitments.blockId, current.block.id), eq(hourCommitments.businessId, link.businessId)),
      )
      .limit(1);
    const m = current.minutes.get(link.businessId);
    out.push({
      business: { id: link.businessId, name: link.businessName },
      shop: { id: link.shopId, name: link.shopName },
      block: toBlockDto(current.block),
      requiredMinutes: commitment?.requiredMinutes ?? null,
      allocatedMinutes: m?.allocated ?? 0,
      completedMinutes: m?.completed ?? 0,
    });
  }
  return out;
}

export function hoursRoutes(app: FastifyInstance, ctx: AppContext) {
  /** Required, allocated and completed hours for every business at a block's shop. */
  app.get('/hours', async (req) => {
    const actor = requireActor(req);
    const { blockId } = parse(blockQuery, req.query);
    const [block] = await ctx.db.select().from(blocks).where(eq(blocks.id, blockId)).limit(1);
    if (!block) throw notFound('Block not found');
    if (!canSeeHours(actor, block.shopId)) throw forbidden();
    return hoursReport(ctx.db, block);
  });

  /** The same report as a CSV for Excel. Recorded in the audit log. */
  app.get('/hours/export', async (req) => {
    const actor = requireActor(req);
    const { blockId } = parse(blockQuery, req.query);
    const [block] = await ctx.db.select().from(blocks).where(eq(blocks.id, blockId)).limit(1);
    if (!block) throw notFound('Block not found');
    if (!canSeeHours(actor, block.shopId)) throw forbidden();
    const report = await hoursReport(ctx.db, block);
    const h = (minutes: number) => Math.round((minutes / 60) * 100) / 100;
    const rows: (string | number)[][] = [
      ['Business', 'Required hours', 'Worked', 'Still to come', 'In drafts', 'Short by', 'Note'],
      ...report.rows.map((r) => {
        const booked = r.completedMinutes + r.allocatedMinutes;
        return [
          r.business.name,
          r.requiredMinutes === null ? '' : h(r.requiredMinutes),
          h(r.completedMinutes),
          h(r.allocatedMinutes),
          h(r.draftMinutes),
          r.requiredMinutes === null ? '' : h(Math.max(0, r.requiredMinutes - booked)),
          r.note ?? '',
        ];
      }),
    ];
    await audit(
      ctx.db,
      actor,
      {
        action: 'export.hours',
        summary: `Exported hours for ${report.shop.name}, ${block.name}`,
        target: { type: 'block', id: block.id, name: `${report.shop.name}, ${block.name}` },
      },
      req,
    );
    const slug = `${report.shop.name} ${block.name}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    return { fileName: `hours-${slug}.csv`, csv: toCsv(rows) };
  });

  /** A vendor's own hours in the current block at each shop they trade at. */
  app.get('/me/hours', async (req): Promise<MyHoursDto[]> => {
    const actor = requireActor(req);
    return currentHours(ctx.db, actor.businessIds);
  });

  /** Sets a business's required hours for a block. */
  app.put('/hours/commitments', async (req) => {
    const actor = requireActor(req);
    const input = parse(commitmentSchema, req.body);
    const [block] = await ctx.db.select().from(blocks).where(eq(blocks.id, input.blockId)).limit(1);
    if (!block) throw notFound('Block not found');
    if (!actor.can('hours.manage', block.shopId)) throw forbidden();
    const [business] = await ctx.db
      .select({ id: businesses.id, name: businesses.name })
      .from(businesses)
      .where(eq(businesses.id, input.businessId))
      .limit(1);
    if (!business) throw notFound('Business not found');
    const requiredMinutes = Math.round(input.requiredHours * 4) * 15;
    await ctx.db
      .insert(hourCommitments)
      .values({
        id: newId(),
        blockId: block.id,
        businessId: input.businessId,
        requiredMinutes,
        note: input.note,
        updatedBy: actor.id,
      })
      .onConflictDoUpdate({
        target: [hourCommitments.businessId, hourCommitments.blockId],
        set: { requiredMinutes, note: input.note, updatedBy: actor.id, updatedAt: new Date() },
      });
    await audit(
      ctx.db,
      actor,
      {
        action: 'hours.required_changed',
        summary: `Set ${business.name}'s required hours for ${block.name} to ${requiredMinutes / 60}${input.note ? ` (${input.note})` : ''}`,
        target: { type: 'business', id: business.id, name: business.name },
        details: { blockId: block.id, requiredMinutes },
      },
      req,
    );
    return hoursReport(ctx.db, block);
  });

  /**
   * Changes which shop's hours an assignment counts towards (e.g. Mount Barker hours worked at
   * Blackwood). Needs Adjust hours at the shop where it's worked and at the shop credited.
   */
  app.patch('/assignments/:id/credit', async (req) => {
    const actor = requireActor(req);
    const { id } = parse(assignmentParams, req.params);
    const input = parse(creditSchema, req.body);
    const [a] = await ctx.db.select().from(shiftAssignments).where(eq(shiftAssignments.id, id)).limit(1);
    if (a?.status !== 'active') throw notFound('Assignment not found');
    const target = await loadShift(ctx.db, a.shiftId);
    const worked = governingShop(target.row.shift.shopId, target.roster);
    if (!actor.can('hours.manage', worked)) throw forbidden();
    const credited = input.creditedShopId ?? target.row.shift.shopId;
    if (credited && credited !== worked) {
      const [shop] = await ctx.db.select({ id: shops.id }).from(shops).where(eq(shops.id, credited)).limit(1);
      if (!shop) throw badRequest('Unknown shop');
      if (!actor.can('hours.manage', credited))
        throw forbidden('You need Adjust hours at the shop being credited');
    }
    await ctx.db.transaction(async (tx) => {
      await tx
        .update(shiftAssignments)
        .set({
          creditedShopId: credited,
          creditNote: credited === target.row.shift.shopId ? null : input.note,
        })
        .where(eq(shiftAssignments.id, a.id));
      await logChange(tx, {
        rosterId: target.roster.id,
        shiftId: a.shiftId,
        actorId: actor.id,
        action: 'credited',
        detail: { from: a.creditedShopId, to: credited, note: input.note },
      });
      const names = new Map(
        (await tx.select({ id: shops.id, name: shops.name }).from(shops)).map((s) => [s.id, s.name]),
      );
      await audit(
        tx,
        actor,
        {
          action: 'hours.credit_changed',
          summary: `A ${target.dto.date} shift at ${names.get(worked ?? '') ?? 'a shop'} now counts towards ${names.get(credited ?? '') ?? 'its own shop'}${input.note ? ` (${input.note})` : ''}`,
          target: { type: 'shift', id: a.shiftId, name: null },
          details: { assignmentId: a.id, from: a.creditedShopId, to: credited },
        },
        req,
      );
    });
    const [fresh] = await withWarnings(ctx.db, [(await loadShift(ctx.db, a.shiftId)).dto]);
    return fresh;
  });
}
