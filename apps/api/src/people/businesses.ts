import {
  addBusinessPersonSchema,
  type BusinessDetailDto,
  type BusinessPersonDto,
  type BusinessSummaryDto,
  createBusinessSchema,
  setBusinessShopsSchema,
  updateBusinessPersonSchema,
  updateBusinessSchema,
  updateVendorLoginSchema,
} from '@lemonfizz/shared';
import { and, asc, count, eq, gt, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Actor } from '../access/actor';
import { audit } from '../audit/log';
import { requireActor } from '../auth/plugin';
import { requestMagicLink } from '../auth/service';
import { syncAllDerivedConversations } from '../chat/membership';
import type { AppContext, RealtimeApi } from '../context';
import type { DbOrTx } from '../db/client';
import {
  adminAssignments,
  businesses,
  businessMembers,
  businessShops,
  conversationMembers,
  conversations,
  devices,
  hourCommitments,
  messages,
  sessions,
  shiftAssignments,
  shifts,
  shops,
  users,
} from '../db/schema';
import { toCsv } from '../lib/csv';
import { badRequest, conflict, forbidden, notFound, parse } from '../lib/errors';
import { newId } from '../lib/ids';
import { currentHours } from '../rostering/hours';

const idParams = z.object({ id: z.uuid() });
const personParams = z.object({ id: z.uuid(), userId: z.uuid() });
const userParams = z.object({ userId: z.uuid() });

const MANAGE = 'people.manage';
const CONFIDENTIAL = 'people.view_confidential';

/**
 * A business is managed by admins holding people.manage at any shop it trades at (or everywhere).
 * A business linked to no shop can only be managed by someone whose permission covers all shops.
 */
function canManage(actor: Actor, shopIds: string[]): boolean {
  const scope = actor.scopeOf(MANAGE);
  if (scope === 'all') return true;
  if (scope === 'none') return false;
  return shopIds.some((s) => scope.includes(s));
}

function canSeeConfidential(actor: Actor, shopIds: string[]): boolean {
  return actor.can(CONFIDENTIAL, null) || shopIds.some((s) => actor.can(CONFIDENTIAL, s));
}

/** Open shops the actor may link a business to or unlink it from. */
async function editableShops(db: DbOrTx, actor: Actor): Promise<string[]> {
  const scope = actor.scopeOf(MANAGE);
  if (scope === 'none') return [];
  const open = await db.select({ id: shops.id }).from(shops).where(eq(shops.active, true));
  return open.map((s) => s.id).filter((id) => scope === 'all' || scope.includes(id));
}

async function shopLinks(db: DbOrTx, businessIds: string[]) {
  if (businessIds.length === 0) return [];
  return db
    .select({ businessId: businessShops.businessId, id: shops.id, name: shops.name, active: shops.active })
    .from(businessShops)
    .innerJoin(shops, eq(shops.id, businessShops.shopId))
    .where(inArray(businessShops.businessId, businessIds))
    .orderBy(asc(shops.name));
}

/** Shifts, hours and chat messages: anything that means the business can't simply be deleted. */
async function history(db: DbOrTx, businessId: string) {
  const [assignments] = await db
    .select({ n: count() })
    .from(shiftAssignments)
    .where(eq(shiftAssignments.businessId, businessId));
  const [upcoming] = await db
    .select({ n: count() })
    .from(shiftAssignments)
    .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
    .where(
      and(
        eq(shiftAssignments.businessId, businessId),
        eq(shiftAssignments.status, 'active'),
        ne(shifts.status, 'cancelled'),
        gt(shifts.startsAt, new Date()),
      ),
    );
  const [commitments] = await db
    .select({ n: count() })
    .from(hourCommitments)
    .where(eq(hourCommitments.businessId, businessId));
  const [chat] = await db
    .select({ n: count() })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(and(eq(conversations.kind, 'business'), eq(conversations.businessId, businessId)));
  return {
    totalShifts: assignments?.n ?? 0,
    upcomingShifts: upcoming?.n ?? 0,
    anything: (assignments?.n ?? 0) + (commitments?.n ?? 0) + (chat?.n ?? 0) > 0,
  };
}

/** Two businesses with the same name would be confusing everywhere they're listed. */
async function assertNameFree(db: DbOrTx, name: string, exceptId?: string) {
  const [clash] = await db
    .select({ id: businesses.id, name: businesses.name, status: businesses.status })
    .from(businesses)
    .where(
      and(
        sql`lower(trim(${businesses.name})) = lower(trim(${name}))`,
        exceptId ? ne(businesses.id, exceptId) : undefined,
      ),
    )
    .limit(1);
  if (!clash) return;
  throw conflict(
    clash.status === 'former'
      ? `${clash.name} is already on record as a former business. Open it and change its status to bring it back.`
      : `There's already a business called ${clash.name}`,
  );
}

async function adminIds(db: DbOrTx, userIds: string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await db
    .selectDistinct({ userId: adminAssignments.userId })
    .from(adminAssignments)
    .where(inArray(adminAssignments.userId, userIds));
  return new Set(rows.map((r) => r.userId));
}

async function loadPeople(db: DbOrTx, businessId: string): Promise<BusinessPersonDto[]> {
  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      phone: users.phone,
      status: users.status,
      isOwner: users.isOwner,
      lastActiveAt: users.lastActiveAt,
      role: businessMembers.role,
    })
    .from(businessMembers)
    .innerJoin(users, eq(users.id, businessMembers.userId))
    .where(eq(businessMembers.businessId, businessId))
    .orderBy(sql`${businessMembers.role} = 'primary' desc`, asc(users.name));
  const ids = rows.map((r) => r.id);
  const admins = await adminIds(db, ids);
  const others = ids.length
    ? await db
        .select({ userId: businessMembers.userId, id: businesses.id, name: businesses.name })
        .from(businessMembers)
        .innerJoin(businesses, eq(businesses.id, businessMembers.businessId))
        .where(and(inArray(businessMembers.userId, ids), ne(businessMembers.businessId, businessId)))
        .orderBy(asc(businesses.name))
    : [];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    email: r.email,
    phone: r.phone,
    role: r.role,
    status: r.status,
    isAdmin: r.isOwner || admins.has(r.id),
    otherBusinesses: others.filter((o) => o.userId === r.id).map(({ id, name }) => ({ id, name })),
    lastActiveAt: r.lastActiveAt?.toISOString() ?? null,
  }));
}

async function loadBusinessRow(db: DbOrTx, id: string) {
  const [row] = await db.select().from(businesses).where(eq(businesses.id, id)).limit(1);
  if (!row) throw notFound('Business not found');
  return row;
}

/** Loads a business the actor may manage, or refuses. */
async function managed(db: DbOrTx, actor: Actor, id: string) {
  const row = await loadBusinessRow(db, id);
  const links = await shopLinks(db, [id]);
  const shopIds = links.map((l) => l.id);
  if (!canManage(actor, shopIds)) throw forbidden("You don't manage this business's shops");
  return { row, links, shopIds };
}

async function detail(db: DbOrTx, actor: Actor, id: string): Promise<BusinessDetailDto> {
  const { row, links, shopIds } = await managed(db, actor, id);
  const seen = canSeeConfidential(actor, shopIds);
  const h = await history(db, id);
  const dto: BusinessDetailDto = {
    id: row.id,
    name: row.name,
    craft: row.craft,
    status: row.status,
    marketplaceVendorId: row.marketplaceVendorId,
    // Closed shops stay linked (so reopening restores them) but aren't shown.
    shops: links.filter((l) => l.active).map(({ id: shopId, name }) => ({ id: shopId, name })),
    people: await loadPeople(db, id),
    hours: row.status === 'former' ? [] : await currentHours(db, [id]),
    totalShifts: h.totalShifts,
    upcomingShifts: h.upcomingShifts,
    can: { edit: true, editConfidential: seen, delete: !h.anything },
    editableShopIds: await editableShops(db, actor),
    createdAt: row.createdAt.toISOString(),
  };
  if (seen) dto.confidential = { planTier: row.planTier, privateNotes: row.privateNotes };
  return dto;
}

/**
 * Business records for admins: create and edit businesses, the shops they trade at and the
 * logins that belong to them. Chat membership follows from all three, so every change re-syncs
 * the location and business chats.
 */
export function businessRoutes(app: FastifyInstance, ctx: AppContext, realtime: RealtimeApi) {
  const resyncChats = async () => {
    for (const change of await syncAllDerivedConversations(ctx.db)) {
      realtime.toUsers([...change.added, ...change.removed], 'conversation.updated', {
        conversationId: change.conversationId,
      });
    }
  };

  app.get('/businesses', async (req): Promise<BusinessSummaryDto[]> => {
    const actor = requireActor(req);
    if (actor.scopeOf(MANAGE) === 'none') throw forbidden();
    const rows = await ctx.db.select().from(businesses).orderBy(asc(businesses.name));
    const links = await shopLinks(
      ctx.db,
      rows.map((r) => r.id),
    );
    const people = await ctx.db
      .select({
        businessId: businessMembers.businessId,
        id: users.id,
        name: users.name,
        role: businessMembers.role,
      })
      .from(businessMembers)
      .innerJoin(users, eq(users.id, businessMembers.userId))
      .orderBy(sql`${businessMembers.role} = 'primary' desc`, asc(users.name));
    return rows
      .filter((b) =>
        canManage(
          actor,
          links.filter((l) => l.businessId === b.id).map((l) => l.id),
        ),
      )
      .map((b) => ({
        id: b.id,
        name: b.name,
        craft: b.craft,
        status: b.status,
        shops: links.filter((l) => l.businessId === b.id && l.active).map(({ id, name }) => ({ id, name })),
        people: people.filter((p) => p.businessId === b.id).map(({ id, name, role }) => ({ id, name, role })),
        createdAt: b.createdAt.toISOString(),
      }));
  });

  /**
   * The businesses the admin manages as a spreadsheet (CSV): one row per login, with the shops
   * each trades at and how to reach them. Confidential details stay out. Recorded.
   */
  app.get('/businesses/export', async (req) => {
    const actor = requireActor(req);
    if (actor.scopeOf(MANAGE) === 'none') throw forbidden();
    const rows = await ctx.db.select().from(businesses).orderBy(asc(businesses.name));
    const links = await shopLinks(
      ctx.db,
      rows.map((r) => r.id),
    );
    const people = await ctx.db
      .select({
        businessId: businessMembers.businessId,
        name: users.name,
        email: users.email,
        phone: users.phone,
        role: businessMembers.role,
        status: users.status,
      })
      .from(businessMembers)
      .innerJoin(users, eq(users.id, businessMembers.userId))
      .orderBy(sql`${businessMembers.role} = 'primary' desc`, asc(users.name));
    const mine = rows.filter((b) =>
      canManage(
        actor,
        links.filter((l) => l.businessId === b.id).map((l) => l.id),
      ),
    );
    const csvRows: string[][] = [
      ['Business', 'Craft', 'Status', 'Shops', 'Person', 'Main contact', 'Email', 'Mobile', 'Sign-in'],
    ];
    for (const b of mine) {
      const shopNames = links
        .filter((l) => l.businessId === b.id && l.active)
        .map((l) => l.name)
        .join('; ');
      const theirs = people.filter((p) => p.businessId === b.id);
      const base = [b.name, b.craft ?? '', b.status, shopNames];
      if (theirs.length === 0) csvRows.push([...base, '', '', '', '', '']);
      for (const p of theirs) {
        csvRows.push([
          ...base,
          p.name,
          p.role === 'primary' ? 'Yes' : '',
          p.email,
          p.phone ?? '',
          p.status === 'disabled' ? 'Turned off' : p.status === 'invited' ? 'Not yet' : 'Yes',
        ]);
      }
    }
    await audit(
      ctx.db,
      actor,
      { action: 'export.businesses', summary: `Exported ${mine.length} businesses` },
      req,
    );
    return { fileName: 'businesses.csv', csv: toCsv(csvRows) };
  });

  app.get('/businesses/:id', async (req): Promise<BusinessDetailDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const dto = await detail(ctx.db, actor, id);
    // Seeing confidential details is recorded, when there are any to see.
    if (dto.confidential && (dto.confidential.planTier || dto.confidential.privateNotes)) {
      await audit(
        ctx.db,
        actor,
        {
          action: 'business.confidential_viewed',
          summary: `Viewed ${dto.name}'s confidential details`,
          target: { type: 'business', id, name: dto.name },
        },
        req,
      );
    }
    return dto;
  });

  app.post('/businesses', async (req, reply) => {
    const actor = requireActor(req);
    const input = parse(createBusinessSchema, req.body);
    const scope = actor.scopeOf(MANAGE);
    if (scope === 'none') throw forbidden();
    const shopIds = [...new Set(input.shopIds)];
    const editable = await editableShops(ctx.db, actor);
    if (shopIds.some((s) => !editable.includes(s))) throw badRequest('Choose open shops that you manage');
    if (scope !== 'all' && shopIds.length === 0) {
      throw badRequest('Choose at least one of your shops, so you can keep managing this business');
    }
    if ((input.planTier || input.privateNotes) && !canSeeConfidential(actor, shopIds)) {
      throw forbidden("You can't set confidential details");
    }
    await assertNameFree(ctx.db, input.name);
    const id = newId();
    await ctx.db.transaction(async (tx) => {
      await tx.insert(businesses).values({
        id,
        name: input.name,
        craft: input.craft,
        status: input.status,
        marketplaceVendorId: input.marketplaceVendorId,
        planTier: input.planTier,
        privateNotes: input.privateNotes,
      });
      if (shopIds.length)
        await tx.insert(businessShops).values(shopIds.map((shopId) => ({ businessId: id, shopId })));
    });
    await resyncChats();
    return reply.code(201).send(await detail(ctx.db, actor, id));
  });

  app.patch('/businesses/:id', async (req): Promise<BusinessDetailDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const changes = parse(updateBusinessSchema, req.body);
    const { row, shopIds } = await managed(ctx.db, actor, id);
    const touchesConfidential = changes.planTier !== undefined || changes.privateNotes !== undefined;
    if (touchesConfidential && !canSeeConfidential(actor, shopIds)) {
      throw forbidden("You can't change confidential details");
    }
    if (changes.name !== undefined) await assertNameFree(ctx.db, changes.name, id);
    const set = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
    if (Object.keys(set).length) {
      await ctx.db
        .update(businesses)
        .set({ ...set, updatedAt: new Date() })
        .where(eq(businesses.id, id));
    }
    if (touchesConfidential) {
      const fields = [
        changes.planTier !== undefined ? 'plan tier' : null,
        changes.privateNotes !== undefined ? 'private notes' : null,
      ].filter(Boolean);
      await audit(
        ctx.db,
        actor,
        {
          action: 'business.confidential_changed',
          summary: `Changed ${row.name}'s ${fields.join(' and ')}`,
          target: { type: 'business', id, name: changes.name ?? row.name },
        },
        req,
      );
    }
    if (changes.status && changes.status !== row.status) await resyncChats();
    return detail(ctx.db, actor, id);
  });

  /**
   * Sets which shops a business trades at. Only shops the admin manages change; links to other
   * shops (and to closed ones) are left as they are.
   */
  app.put('/businesses/:id/shops', async (req): Promise<BusinessDetailDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const { shopIds } = parse(setBusinessShopsSchema, req.body);
    const { shopIds: current } = await managed(ctx.db, actor, id);
    const editable = await editableShops(ctx.db, actor);
    const wanted = new Set(shopIds);
    const outside = [...wanted].filter((s) => !editable.includes(s) && !current.includes(s));
    if (outside.length) throw badRequest('Choose open shops that you manage');

    const add = editable.filter((s) => wanted.has(s) && !current.includes(s));
    const remove = editable.filter((s) => !wanted.has(s) && current.includes(s));
    const remaining = current.filter((s) => !remove.includes(s));
    if (actor.scopeOf(MANAGE) !== 'all' && remove.length && !canManage(actor, [...remaining, ...add])) {
      throw badRequest("Keep at least one of your shops, or you won't be able to manage this business");
    }
    if (add.length || remove.length) {
      await ctx.db.transaction(async (tx) => {
        if (add.length)
          await tx.insert(businessShops).values(add.map((shopId) => ({ businessId: id, shopId })));
        if (remove.length) {
          await tx
            .delete(businessShops)
            .where(and(eq(businessShops.businessId, id), inArray(businessShops.shopId, remove)));
        }
      });
      await resyncChats();
    }
    return detail(ctx.db, actor, id);
  });

  /** Deletes a business with no history. One with shifts, hours or messages is marked Former instead. */
  app.delete('/businesses/:id', async (req, reply) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const { row } = await managed(ctx.db, actor, id);
    const h = await history(ctx.db, id);
    if (h.anything) {
      throw conflict(
        `${row.name} has shifts, hours or messages on record, so it can't be deleted. Mark it as Former instead; its history is kept.`,
      );
    }
    const members = await ctx.db
      .select({ userId: conversationMembers.userId, conversationId: conversations.id })
      .from(conversationMembers)
      .innerJoin(conversations, eq(conversations.id, conversationMembers.conversationId))
      .where(and(eq(conversations.kind, 'business'), eq(conversations.businessId, id)));
    await ctx.db.delete(businesses).where(eq(businesses.id, id));
    await audit(
      ctx.db,
      actor,
      {
        action: 'business.deleted',
        summary: `Deleted ${row.name}`,
        target: { type: 'business', id, name: row.name },
      },
      req,
    );
    const conversationId = members[0]?.conversationId;
    if (conversationId) {
      realtime.toUsers(
        members.map((m) => m.userId),
        'conversation.updated',
        { conversationId },
      );
    }
    await resyncChats();
    return reply.code(204).send();
  });

  /** Links a login to the business, creating the login (and emailing a sign-in link) if it's new. */
  app.post('/businesses/:id/people', async (req, reply) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(addBusinessPersonSchema, req.body);
    const { row } = await managed(ctx.db, actor, id);

    let [person] = await ctx.db.select().from(users).where(eq(users.email, input.email)).limit(1);
    if (!person) {
      if (!input.name) throw badRequest('Enter their name; this email has no login yet', { field: 'name' });
      [person] = await ctx.db
        .insert(users)
        .values({
          id: newId(),
          name: input.name,
          email: input.email,
          phone: input.phone ?? null,
          status: 'invited',
        })
        .returning();
    }
    if (!person) throw conflict('Could not add that person');
    if (person.status === 'disabled') {
      throw conflict(
        `${person.name}'s sign-in is turned off. Turn it back on from a business they belong to first.`,
      );
    }
    const [inserted] = await ctx.db
      .insert(businessMembers)
      .values({ businessId: id, userId: person.id, role: input.role })
      .onConflictDoNothing()
      .returning();
    if (!inserted) throw conflict(`${person.name} is already part of ${row.name}`);
    await audit(
      ctx.db,
      actor,
      {
        action: 'business.login_added',
        summary: `Added ${person.name} (${person.email}) to ${row.name}`,
        target: { type: 'business', id, name: row.name },
        details: { userId: person.id },
      },
      req,
    );

    if (input.sendInvite && person.status === 'invited') await requestMagicLink(ctx, person.email);
    await resyncChats();
    return reply.code(201).send(await detail(ctx.db, actor, id));
  });

  app.patch('/businesses/:id/people/:userId', async (req): Promise<BusinessDetailDto> => {
    const actor = requireActor(req);
    const { id, userId } = parse(personParams, req.params);
    const { role } = parse(updateBusinessPersonSchema, req.body);
    await managed(ctx.db, actor, id);
    const [updated] = await ctx.db
      .update(businessMembers)
      .set({ role })
      .where(and(eq(businessMembers.businessId, id), eq(businessMembers.userId, userId)))
      .returning();
    if (!updated) throw notFound('That person is not part of this business');
    return detail(ctx.db, actor, id);
  });

  /** Takes a login off the business. The login itself stays (they may belong to others). */
  app.delete('/businesses/:id/people/:userId', async (req): Promise<BusinessDetailDto> => {
    const actor = requireActor(req);
    const { id, userId } = parse(personParams, req.params);
    const { row } = await managed(ctx.db, actor, id);
    const [removed] = await ctx.db
      .delete(businessMembers)
      .where(and(eq(businessMembers.businessId, id), eq(businessMembers.userId, userId)))
      .returning();
    if (!removed) throw notFound('That person is not part of this business');
    const [who] = await ctx.db.select({ name: users.name }).from(users).where(eq(users.id, userId));
    await audit(
      ctx.db,
      actor,
      {
        action: 'business.login_removed',
        summary: `Took ${who?.name ?? 'a login'} off ${row.name}`,
        target: { type: 'business', id, name: row.name },
        details: { userId },
      },
      req,
    );
    await resyncChats();
    return detail(ctx.db, actor, id);
  });

  /**
   * A vendor login, as seen from the businesses it belongs to: contact details and whether it can
   * sign in. Admins' logins are managed on Team & access instead.
   */
  async function vendorLogin(actor: Actor, userId: string) {
    const [person] = await ctx.db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!person) throw notFound('Person not found');
    if (person.isOwner || (await adminIds(ctx.db, [userId])).has(userId)) {
      throw forbidden("Admins' details are managed on Team & access");
    }
    const memberOf = await ctx.db
      .select({ businessId: businessMembers.businessId })
      .from(businessMembers)
      .where(eq(businessMembers.userId, userId));
    const links = await shopLinks(
      ctx.db,
      memberOf.map((m) => m.businessId),
    );
    const manages = memberOf.some((m) =>
      canManage(
        actor,
        links.filter((l) => l.businessId === m.businessId).map((l) => l.id),
      ),
    );
    if (!manages) throw forbidden("You don't manage any of this person's businesses");
    return person;
  }

  app.patch('/vendor-logins/:userId', async (req, reply) => {
    const actor = requireActor(req);
    const { userId } = parse(userParams, req.params);
    const changes = parse(updateVendorLoginSchema, req.body);
    if (userId === actor.id) throw forbidden('Change your own details on your profile');
    const person = await vendorLogin(actor, userId);

    if (changes.email && changes.email !== person.email) {
      const [taken] = await ctx.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, changes.email))
        .limit(1);
      if (taken) throw conflict('Someone else already signs in with that email');
    }
    const status =
      changes.canSignIn === false
        ? ('disabled' as const)
        : changes.canSignIn === true && person.status === 'disabled'
          ? person.lastActiveAt
            ? ('active' as const)
            : ('invited' as const)
          : undefined;

    await ctx.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({
          ...(changes.name !== undefined ? { name: changes.name } : {}),
          ...(changes.email !== undefined ? { email: changes.email } : {}),
          ...(changes.phone !== undefined ? { phone: changes.phone } : {}),
          ...(status ? { status } : {}),
          updatedAt: new Date(),
        })
        .where(eq(users.id, userId));
      if (status === 'disabled') {
        // Sign them out everywhere and stop pushes to their phones.
        await tx
          .update(sessions)
          .set({ revokedAt: new Date() })
          .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
        await tx
          .update(devices)
          .set({ disabledAt: new Date() })
          .where(and(eq(devices.userId, userId), isNull(devices.disabledAt)));
      }
      const what = [
        changes.name !== undefined && changes.name !== person.name ? 'name' : null,
        changes.email !== undefined && changes.email !== person.email ? `email (was ${person.email})` : null,
        changes.phone !== undefined && changes.phone !== person.phone ? 'phone' : null,
        status === 'disabled' ? 'turned sign-in off' : status ? 'turned sign-in back on' : null,
      ].filter(Boolean);
      if (what.length) {
        await audit(
          tx,
          actor,
          {
            action: 'login.changed',
            summary: `${person.name}: ${what.join(', ')}`,
            target: { type: 'person', id: userId, name: changes.name ?? person.name },
          },
          req,
        );
      }
    });
    if (status) await resyncChats();
    return reply.code(204).send();
  });

  /** Emails a fresh sign-in link, e.g. when the first one expired. */
  app.post('/vendor-logins/:userId/invite', async (req, reply) => {
    const actor = requireActor(req);
    const { userId } = parse(userParams, req.params);
    const person = await vendorLogin(actor, userId);
    if (person.status === 'disabled') throw conflict(`${person.name}'s sign-in is turned off`);
    await requestMagicLink(ctx, person.email);
    return reply.code(202).send();
  });
}
