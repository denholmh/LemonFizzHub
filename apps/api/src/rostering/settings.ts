import {
  addDays,
  blockSchema,
  createShopSchema,
  DEFAULT_TIMEZONE,
  type GroupDto,
  groupSchema,
  type OpeningHoursDto,
  openingHoursSchema,
  openingOverrideSchema,
  type RosterDto,
  rosterAccessSchema,
  rosterSchema,
  type ShopSummary,
  todayIn,
  type Weekday,
} from '@lemonfizz/shared';
import { and, asc, eq, gte, inArray, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Actor } from '../access/actor';
import { requireActor, requirePermission } from '../auth/plugin';
import { syncAllDerivedConversations } from '../chat/membership';
import type { AppContext, RealtimeApi } from '../context';
import type { DbOrTx } from '../db/client';
import {
  blocks,
  businesses,
  groupMembers,
  groups,
  openingHourOverrides,
  openingHours,
  rosterAccess,
  rosters,
  shifts,
  shops,
  users,
} from '../db/schema';
import { badRequest, conflict, forbidden, notFound, parse } from '../lib/errors';
import { newId } from '../lib/ids';
import { canViewRoster, type RosterRow, vendorRosterAccess } from './access';
import { EXCLUSION_VIOLATION, pgCode, tzOr, UNIQUE_VIOLATION } from './common';
import { toBlockDto } from './hours';

const idParams = z.object({ id: z.uuid() });
const overrideParams = z.object({ id: z.uuid(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });
const blocksQuery = z.object({ shopId: z.uuid().optional() });

const slugify = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/[\s_]+/g, '-')
    .slice(0, 60) || 'shop';

async function listGroups(db: DbOrTx, ids?: string[]): Promise<GroupDto[]> {
  const rows = await db
    .select()
    .from(groups)
    .where(ids ? inArray(groups.id, ids) : undefined)
    .orderBy(asc(groups.name));
  if (rows.length === 0) return [];
  const members = await db
    .select({ groupId: groupMembers.groupId, id: users.id, name: users.name })
    .from(groupMembers)
    .innerJoin(users, eq(users.id, groupMembers.userId))
    .where(
      inArray(
        groupMembers.groupId,
        rows.map((g) => g.id),
      ),
    )
    .orderBy(asc(users.name));
  return rows.map((g) => ({
    id: g.id,
    name: g.name,
    description: g.description,
    members: members.filter((m) => m.groupId === g.id).map(({ id, name }) => ({ id, name })),
  }));
}

async function checkUsersExist(db: DbOrTx, ids: string[]) {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return unique;
  const found = await db.select({ id: users.id }).from(users).where(inArray(users.id, unique));
  if (found.length !== unique.length) throw badRequest('Unknown person in the member list');
  return unique;
}

/** Rosters the actor can see: as an admin by permission, as a vendor by shop or access rows. */
export async function listRosters(db: DbOrTx, actor: Actor, onlyId?: string): Promise<RosterDto[]> {
  const rows = await db
    .select({ roster: rosters, shopName: shops.name, timezone: shops.timezone })
    .from(rosters)
    .leftJoin(shops, eq(shops.id, rosters.shopId))
    .where(and(isNull(rosters.archivedAt), onlyId ? eq(rosters.id, onlyId) : undefined))
    .orderBy(asc(rosters.kind), asc(rosters.name));

  const vendor = await vendorRosterAccess(db, actor);
  const canSettings = actor.can('settings.manage');
  const visible = rows.filter(({ roster }) => canViewRoster(actor, roster) || vendor.visible.has(roster.id));

  const access =
    canSettings || actor.isAdmin
      ? await db
          .select({
            a: rosterAccess,
            groupName: groups.name,
            businessName: businesses.name,
          })
          .from(rosterAccess)
          .leftJoin(groups, eq(groups.id, rosterAccess.groupId))
          .leftJoin(businesses, eq(businesses.id, rosterAccess.businessId))
      : [];

  return visible.map(({ roster, shopName, timezone }) => {
    const dto: RosterDto = {
      id: roster.id,
      name: roster.name,
      kind: roster.kind,
      shop: roster.shopId ? { id: roster.shopId, name: shopName ?? '' } : null,
      venue: roster.venue,
      description: roster.description,
      timezone: tzOr(timezone),
      canManage: actor.can('roster.manage', roster.shopId),
      canClaim: vendor.claimable.has(roster.id),
    };
    if (actor.isAdmin) {
      dto.access = access
        .filter((x) => x.a.rosterId === roster.id)
        .map((x) => ({
          id: x.a.id,
          groupId: x.a.groupId,
          businessId: x.a.businessId,
          label: x.groupName ?? x.businessName ?? '',
          canClaim: x.a.canClaim,
        }))
        .sort((a, b) => a.label.localeCompare(b.label));
    }
    return dto;
  });
}

export async function loadRoster(db: DbOrTx, id: string): Promise<RosterRow> {
  const [roster] = await db.select().from(rosters).where(eq(rosters.id, id)).limit(1);
  if (!roster || roster.archivedAt) throw notFound('Roster not found');
  return roster;
}

export async function openingHoursFor(db: DbOrTx, shopId: string): Promise<OpeningHoursDto> {
  const [shop] = await db.select().from(shops).where(eq(shops.id, shopId)).limit(1);
  if (!shop) throw notFound('Shop not found');
  const weekly = await db
    .select()
    .from(openingHours)
    .where(eq(openingHours.shopId, shopId))
    .orderBy(asc(openingHours.weekday));
  const overrides = await db
    .select()
    .from(openingHourOverrides)
    .where(
      and(
        eq(openingHourOverrides.shopId, shopId),
        gte(openingHourOverrides.date, addDays(todayIn(shop.timezone), -7)),
      ),
    )
    .orderBy(asc(openingHourOverrides.date));
  return {
    shopId,
    timezone: shop.timezone,
    weekly: weekly.map((w) => ({
      weekday: w.weekday as Weekday,
      opensAt: w.opensAt,
      closesAt: w.closesAt,
      staff: w.staff,
    })),
    overrides: overrides.map((o) => ({
      id: o.id,
      date: o.date,
      closed: o.closed,
      opensAt: o.opensAt,
      closesAt: o.closesAt,
      staff: o.staff,
      note: o.note,
    })),
  };
}

export function settingsRoutes(app: FastifyInstance, ctx: AppContext, realtime: RealtimeApi) {
  // ─── Groups ───────────────────────────────────────────────────────────────

  app.get('/groups', async (req) => {
    const actor = requireActor(req);
    if (!actor.isAdmin) throw forbidden();
    return listGroups(ctx.db);
  });

  app.post('/groups', async (req, reply) => {
    requirePermission(req, 'settings.manage');
    const input = parse(groupSchema, req.body);
    const memberIds = await checkUsersExist(ctx.db, input.memberIds);
    const id = newId();
    try {
      await ctx.db.transaction(async (tx) => {
        await tx.insert(groups).values({ id, name: input.name, description: input.description });
        if (memberIds.length)
          await tx.insert(groupMembers).values(memberIds.map((userId) => ({ groupId: id, userId })));
      });
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) throw conflict('A group with that name already exists');
      throw err;
    }
    const [group] = await listGroups(ctx.db, [id]);
    return reply.code(201).send(group);
  });

  app.put('/groups/:id', async (req) => {
    requirePermission(req, 'settings.manage');
    const { id } = parse(idParams, req.params);
    const input = parse(groupSchema, req.body);
    const memberIds = await checkUsersExist(ctx.db, input.memberIds);
    const [existing] = await ctx.db.select({ id: groups.id }).from(groups).where(eq(groups.id, id)).limit(1);
    if (!existing) throw notFound('Group not found');
    try {
      await ctx.db.transaction(async (tx) => {
        await tx
          .update(groups)
          .set({ name: input.name, description: input.description })
          .where(eq(groups.id, id));
        await tx.delete(groupMembers).where(eq(groupMembers.groupId, id));
        if (memberIds.length)
          await tx.insert(groupMembers).values(memberIds.map((userId) => ({ groupId: id, userId })));
      });
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) throw conflict('A group with that name already exists');
      throw err;
    }
    const [group] = await listGroups(ctx.db, [id]);
    return group;
  });

  app.delete('/groups/:id', async (req, reply) => {
    requirePermission(req, 'settings.manage');
    const { id } = parse(idParams, req.params);
    await ctx.db.delete(groups).where(eq(groups.id, id));
    return reply.code(204).send();
  });

  // ─── Shops ────────────────────────────────────────────────────────────────

  /** Opening a shop is a form, not a development job: it creates the shop, its roster and its chat. */
  app.post('/shops', async (req, reply): Promise<ShopSummary> => {
    requirePermission(req, 'settings.manage');
    const input = parse(createShopSchema, req.body);
    try {
      Intl.DateTimeFormat('en-AU', { timeZone: input.timezone });
    } catch {
      throw badRequest('Unknown time zone');
    }
    const id = newId();
    try {
      await ctx.db.transaction(async (tx) => {
        await tx.insert(shops).values({
          id,
          name: input.name,
          slug: `${slugify(input.name)}-${id.slice(-4)}`,
          address: input.address,
          timezone: input.timezone,
        });
        await tx.insert(rosters).values({ id: newId(), name: input.name, kind: 'shop', shopId: id });
      });
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) throw conflict('A shop with that name already exists');
      throw err;
    }
    const changes = await syncAllDerivedConversations(ctx.db);
    for (const change of changes) {
      realtime.toUsers([...change.added, ...change.removed], 'conversation.updated', {
        conversationId: change.conversationId,
      });
    }
    const [shop] = await ctx.db.select().from(shops).where(eq(shops.id, id)).limit(1);
    return reply.code(201).send({
      id,
      name: shop?.name ?? input.name,
      slug: shop?.slug ?? '',
      timezone: shop?.timezone ?? DEFAULT_TIMEZONE,
    });
  });

  // ─── Blocks ───────────────────────────────────────────────────────────────

  app.get('/blocks', async (req) => {
    const actor = requireActor(req);
    if (!actor.isAdmin) throw forbidden();
    const { shopId } = parse(blocksQuery, req.query);
    const rows = await ctx.db
      .select()
      .from(blocks)
      .where(shopId ? eq(blocks.shopId, shopId) : undefined)
      .orderBy(asc(blocks.startsOn));
    return rows.map(toBlockDto);
  });

  const blockConflict = (err: unknown): never => {
    if (pgCode(err) === EXCLUSION_VIOLATION)
      throw conflict('This block overlaps another block at the same shop');
    throw err;
  };

  app.post('/blocks', async (req, reply) => {
    requirePermission(req, 'settings.manage');
    const input = parse(blockSchema, req.body);
    const [shop] = await ctx.db
      .select({ id: shops.id })
      .from(shops)
      .where(eq(shops.id, input.shopId))
      .limit(1);
    if (!shop) throw badRequest('Unknown shop');
    const id = newId();
    try {
      await ctx.db.insert(blocks).values({ id, ...input });
    } catch (err) {
      blockConflict(err);
    }
    const [row] = await ctx.db.select().from(blocks).where(eq(blocks.id, id));
    return reply.code(201).send(row && toBlockDto(row));
  });

  app.put('/blocks/:id', async (req) => {
    requirePermission(req, 'settings.manage');
    const { id } = parse(idParams, req.params);
    const input = parse(blockSchema, req.body);
    let row: typeof blocks.$inferSelect | undefined;
    try {
      [row] = await ctx.db.update(blocks).set(input).where(eq(blocks.id, id)).returning();
    } catch (err) {
      blockConflict(err);
    }
    if (!row) throw notFound('Block not found');
    return toBlockDto(row);
  });

  app.delete('/blocks/:id', async (req, reply) => {
    requirePermission(req, 'settings.manage');
    const { id } = parse(idParams, req.params);
    await ctx.db.delete(blocks).where(eq(blocks.id, id));
    return reply.code(204).send();
  });

  // ─── Rosters ──────────────────────────────────────────────────────────────

  app.get('/rosters', async (req) => listRosters(ctx.db, requireActor(req)));

  app.post('/rosters', async (req, reply) => {
    const actor = requirePermission(req, 'settings.manage');
    const input = parse(rosterSchema, req.body);
    if (input.shopId) {
      const [shop] = await ctx.db
        .select({ id: shops.id })
        .from(shops)
        .where(eq(shops.id, input.shopId))
        .limit(1);
      if (!shop) throw badRequest('Unknown shop');
    }
    const id = newId();
    try {
      await ctx.db.insert(rosters).values({ id, ...input });
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) throw conflict('That shop already has a shop roster');
      throw err;
    }
    const [dto] = await listRosters(ctx.db, actor, id);
    return reply.code(201).send(dto);
  });

  app.put('/rosters/:id', async (req) => {
    const actor = requirePermission(req, 'settings.manage');
    const { id } = parse(idParams, req.params);
    const input = parse(rosterSchema, req.body);
    const existing = await loadRoster(ctx.db, id);
    if (existing.kind !== input.kind || (existing.kind === 'shop' && existing.shopId !== input.shopId)) {
      throw badRequest("A roster's kind and a shop roster's shop can't be changed");
    }
    await ctx.db
      .update(rosters)
      .set({
        name: input.name,
        shopId: input.shopId,
        venue: input.venue,
        description: input.description,
        updatedAt: new Date(),
      })
      .where(eq(rosters.id, id));
    const [dto] = await listRosters(ctx.db, actor, id);
    return dto;
  });

  /** Archives a custom roster (its history stays). Shop rosters live as long as the shop. */
  app.delete('/rosters/:id', async (req, reply) => {
    requirePermission(req, 'settings.manage');
    const { id } = parse(idParams, req.params);
    const roster = await loadRoster(ctx.db, id);
    if (roster.kind === 'shop') throw badRequest("A shop's own roster can't be removed");
    const [anyShift] = await ctx.db
      .select({ id: shifts.id })
      .from(shifts)
      .where(eq(shifts.rosterId, id))
      .limit(1);
    if (anyShift) {
      await ctx.db.update(rosters).set({ archivedAt: new Date() }).where(eq(rosters.id, id));
    } else {
      await ctx.db.delete(rosters).where(eq(rosters.id, id));
    }
    return reply.code(204).send();
  });

  /** Replaces who (beyond the shop's own vendors) can see a roster and claim its open shifts. */
  app.put('/rosters/:id/access', async (req) => {
    const actor = requirePermission(req, 'settings.manage');
    const { id } = parse(idParams, req.params);
    const { entries } = parse(rosterAccessSchema, req.body);
    await loadRoster(ctx.db, id);
    const groupIds = [...new Set(entries.map((e) => e.groupId).filter((v): v is string => !!v))];
    const businessIds = [...new Set(entries.map((e) => e.businessId).filter((v): v is string => !!v))];
    if (groupIds.length) {
      const found = await ctx.db.select({ id: groups.id }).from(groups).where(inArray(groups.id, groupIds));
      if (found.length !== groupIds.length) throw badRequest('Unknown group');
    }
    if (businessIds.length) {
      const found = await ctx.db
        .select({ id: businesses.id })
        .from(businesses)
        .where(inArray(businesses.id, businessIds));
      if (found.length !== businessIds.length) throw badRequest('Unknown business');
    }
    const seen = new Set<string>();
    const unique = entries.filter((e) => {
      const key = `${e.groupId}:${e.businessId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    await ctx.db.transaction(async (tx) => {
      await tx.delete(rosterAccess).where(eq(rosterAccess.rosterId, id));
      if (unique.length) {
        await tx.insert(rosterAccess).values(unique.map((e) => ({ id: newId(), rosterId: id, ...e })));
      }
    });
    const [dto] = await listRosters(ctx.db, actor, id);
    return dto;
  });

  // ─── Opening hours ────────────────────────────────────────────────────────

  app.get('/shops/:id/opening-hours', async (req) => {
    requireActor(req);
    const { id } = parse(idParams, req.params);
    return openingHoursFor(ctx.db, id);
  });

  app.put('/shops/:id/opening-hours', async (req) => {
    requirePermission(req, 'settings.manage');
    const { id } = parse(idParams, req.params);
    const { weekly } = parse(openingHoursSchema, req.body);
    await openingHoursFor(ctx.db, id);
    await ctx.db.transaction(async (tx) => {
      await tx.delete(openingHours).where(eq(openingHours.shopId, id));
      if (weekly.length) await tx.insert(openingHours).values(weekly.map((w) => ({ shopId: id, ...w })));
    });
    return openingHoursFor(ctx.db, id);
  });

  /** One-off changes (holidays, late nights, events). Shop roster managers can set these too. */
  app.put('/shops/:id/opening-hours/overrides', async (req) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    if (!actor.can('settings.manage') && !actor.can('roster.manage', id)) throw forbidden();
    const input = parse(openingOverrideSchema, req.body);
    await openingHoursFor(ctx.db, id);
    const values = {
      closed: input.closed,
      opensAt: input.closed ? null : input.opensAt,
      closesAt: input.closed ? null : input.closesAt,
      staff: input.closed ? null : input.staff,
      note: input.note,
    };
    await ctx.db
      .insert(openingHourOverrides)
      .values({ id: newId(), shopId: id, date: input.date, ...values })
      .onConflictDoUpdate({ target: [openingHourOverrides.shopId, openingHourOverrides.date], set: values });
    return openingHoursFor(ctx.db, id);
  });

  app.delete('/shops/:id/opening-hours/overrides/:date', async (req) => {
    const actor = requireActor(req);
    const { id, date } = parse(overrideParams, req.params);
    if (!actor.can('settings.manage') && !actor.can('roster.manage', id)) throw forbidden();
    await ctx.db
      .delete(openingHourOverrides)
      .where(and(eq(openingHourOverrides.shopId, id), eq(openingHourOverrides.date, date)));
    return openingHoursFor(ctx.db, id);
  });
}
