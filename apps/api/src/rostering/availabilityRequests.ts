import {
  type AvailabilityRequestDto,
  type AvailabilityRequestPersonDto,
  type AvailabilitySummaryDto,
  addDays,
  availabilityRequestSchema,
  dayLabel,
  type MyAvailabilityRequestDto,
  type NamedRef,
  todayIn,
  utcToZoned,
} from '@lemonfizz/shared';
import { and, asc, desc, eq, gte, inArray, isNull, ne, notInArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import type { DbOrTx } from '../db/client';
import {
  availabilityProfiles,
  availabilityRequests,
  businesses,
  businessMembers,
  businessShops,
  shops,
  users,
} from '../db/schema';
import { badRequest, forbidden, notFound, parse } from '../lib/errors';
import { newId } from '../lib/ids';
import type { NotifyQueue } from '../notifications/queue';
import { notifyUsers, tzOr } from './common';

const shopParams = z.object({ id: z.uuid() });
/** Reminders go from this time, shop time, the day before a request is due. */
const REMIND_FROM = '09:00';
const MAX_DAYS_AHEAD = 60;

type Row = typeof availabilityRequests.$inferSelect;

/** The people a request goes to: everyone in a business that trades at the shop. */
async function recipientsOf(db: DbOrTx, shopId: string) {
  const rows = await db
    .select({ id: users.id, name: users.name, businessId: businesses.id, businessName: businesses.name })
    .from(businessShops)
    .innerJoin(businesses, eq(businesses.id, businessShops.businessId))
    .innerJoin(businessMembers, eq(businessMembers.businessId, businesses.id))
    .innerJoin(users, eq(users.id, businessMembers.userId))
    .where(
      and(
        eq(businessShops.shopId, shopId),
        notInArray(businesses.status, ['former', 'inactive']),
        ne(users.status, 'disabled'),
      ),
    )
    .orderBy(asc(users.name), asc(businesses.name));
  const people = new Map<string, { id: string; name: string; businesses: NamedRef[] }>();
  for (const r of rows) {
    const p = people.get(r.id) ?? { id: r.id, name: r.name, businesses: [] };
    p.businesses.push({ id: r.businessId, name: r.businessName });
    people.set(r.id, p);
  }
  return [...people.values()];
}

/** When each person last saved their availability. */
async function savedAt(db: DbOrTx, userIds: string[]) {
  if (userIds.length === 0) return new Map<string, Date>();
  const rows = await db
    .select({ userId: availabilityProfiles.userId, updatedAt: availabilityProfiles.updatedAt })
    .from(availabilityProfiles)
    .where(inArray(availabilityProfiles.userId, userIds));
  return new Map(rows.map((r) => [r.userId, r.updatedAt]));
}

async function toDto(db: DbOrTx, row: Row, shop: NamedRef): Promise<AvailabilityRequestDto> {
  const people = await recipientsOf(db, row.shopId);
  const saved = await savedAt(
    db,
    people.map((p) => p.id),
  );
  const [creator] = row.createdBy
    ? await db.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, row.createdBy))
    : [];
  const list: AvailabilityRequestPersonDto[] = people
    .map((p) => {
      const at = saved.get(p.id) ?? null;
      return {
        user: { id: p.id, name: p.name },
        businesses: p.businesses,
        updatedAt: at?.toISOString() ?? null,
        done: !!at && at >= row.createdAt,
      };
    })
    .sort((a, b) => Number(a.done) - Number(b.done) || a.user.name.localeCompare(b.user.name));
  return {
    id: row.id,
    shop,
    dueOn: row.dueOn,
    note: row.note,
    createdBy: creator ?? null,
    createdAt: row.createdAt.toISOString(),
    done: list.filter((p) => p.done).length,
    total: list.length,
    people: list,
  };
}

/** Who still hasn't checked, among those a request went to. */
async function stillToCheck(db: DbOrTx, row: Row) {
  const people = await recipientsOf(db, row.shopId);
  const saved = await savedAt(
    db,
    people.map((p) => p.id),
  );
  return people.filter((p) => {
    const at = saved.get(p.id);
    return !at || at < row.createdAt;
  });
}

/**
 * The day before a request is due (from 9am, shop time), or on the day if that was missed,
 * whoever still hasn't checked their availability gets a reminder. Once per request.
 */
export async function remindAvailabilityRequests(
  deps: { db: DbOrTx; notifyQueue: NotifyQueue },
  now = new Date(),
): Promise<number> {
  const open = await deps.db
    .select({ request: availabilityRequests, shopName: shops.name, timezone: shops.timezone })
    .from(availabilityRequests)
    .innerJoin(shops, eq(shops.id, availabilityRequests.shopId))
    .where(
      and(
        isNull(availabilityRequests.remindedAt),
        gte(availabilityRequests.dueOn, addDays(todayIn(tzOr(null)), -1)),
      ),
    );
  let sent = 0;
  for (const { request, shopName, timezone } of open) {
    const local = utcToZoned(now, tzOr(timezone));
    const due =
      local.time >= REMIND_FROM && (request.dueOn === addDays(local.date, 1) || request.dueOn === local.date);
    if (!due) continue;
    const claimed = await deps.db
      .update(availabilityRequests)
      .set({ remindedAt: now })
      .where(and(eq(availabilityRequests.id, request.id), isNull(availabilityRequests.remindedAt)))
      .returning({ id: availabilityRequests.id });
    if (claimed.length === 0) continue;
    const waiting = await stillToCheck(deps.db, request);
    if (waiting.length === 0) continue;
    await notifyUsers(
      deps,
      waiting.map((p) => p.id),
      {
        type: 'availability.requested',
        title: 'Reminder: check your availability',
        body: `${shopName} needs it by ${request.dueOn === local.date ? 'today' : 'tomorrow'}. Saving it, even if nothing's changed, lets them know you've checked.`,
        data: { availabilityRequestId: request.id },
      },
    );
    sent += waiting.length;
  }
  return sent;
}

export function availabilityRequestRoutes(app: FastifyInstance, ctx: AppContext) {
  const db = ctx.db;

  async function loadShop(id: string) {
    const [shop] = await db.select().from(shops).where(eq(shops.id, id)).limit(1);
    if (!shop) throw notFound('Shop not found');
    return shop;
  }

  /** Recent requests for a shop, newest first, with who has checked. */
  app.get('/shops/:id/availability-requests', async (req): Promise<AvailabilityRequestDto[]> => {
    const actor = requireActor(req);
    const { id } = parse(shopParams, req.params);
    const shop = await loadShop(id);
    if (!actor.can('roster.manage', shop.id)) throw forbidden();
    const rows = await db
      .select()
      .from(availabilityRequests)
      .where(eq(availabilityRequests.shopId, shop.id))
      .orderBy(desc(availabilityRequests.createdAt))
      .limit(5);
    return Promise.all(rows.map((r) => toDto(db, r, { id: shop.id, name: shop.name })));
  });

  /** Before drafting: who has never entered availability, and how the last request is going. */
  app.get('/shops/:id/availability-summary', async (req): Promise<AvailabilitySummaryDto> => {
    const actor = requireActor(req);
    const { id } = parse(shopParams, req.params);
    const shop = await loadShop(id);
    if (!actor.can('roster.manage', shop.id)) throw forbidden();
    const people = await recipientsOf(db, shop.id);
    const saved = await savedAt(
      db,
      people.map((p) => p.id),
    );
    const [last] = await db
      .select()
      .from(availabilityRequests)
      .where(eq(availabilityRequests.shopId, shop.id))
      .orderBy(desc(availabilityRequests.createdAt))
      .limit(1);
    const done = last
      ? people.filter((p) => {
          const at = saved.get(p.id);
          return !!at && at >= last.createdAt;
        }).length
      : 0;
    return {
      total: people.length,
      neverEntered: people
        .filter((p) => !saved.has(p.id))
        .map((p) => ({
          user: { id: p.id, name: p.name },
          businesses: p.businesses,
          updatedAt: null,
          done: false,
        })),
      lastRequest: last
        ? {
            id: last.id,
            dueOn: last.dueOn,
            createdAt: last.createdAt.toISOString(),
            done,
            total: people.length,
          }
        : null,
    };
  });

  /** Asks everyone in a business that trades at the shop to check their availability by a date. */
  app.post('/shops/:id/availability-requests', async (req, reply): Promise<AvailabilityRequestDto> => {
    const actor = requireActor(req);
    const { id } = parse(shopParams, req.params);
    const input = parse(availabilityRequestSchema, req.body);
    const shop = await loadShop(id);
    if (!actor.can('roster.manage', shop.id)) throw forbidden();
    if (!shop.active) throw badRequest(`${shop.name} is closed`);
    const today = todayIn(tzOr(shop.timezone));
    if (input.dueOn < today) throw badRequest('Choose a date from today on');
    if (input.dueOn > addDays(today, MAX_DAYS_AHEAD)) throw badRequest('Choose a date within two months');

    const [row] = await db
      .insert(availabilityRequests)
      .values({ id: newId(), shopId: shop.id, dueOn: input.dueOn, note: input.note, createdBy: actor.id })
      .returning();
    if (!row) throw new Error('Request not saved');
    const people = await recipientsOf(db, shop.id);
    await notifyUsers(
      ctx,
      people.map((p) => p.id).filter((p) => p !== actor.id),
      {
        type: 'availability.requested',
        title: `Check your availability for ${shop.name}`,
        body: `Please check it by ${dayLabel(input.dueOn)}, so the roster can be planned. Saving it, even if nothing's changed, lets them know you've checked.${input.note ? `\n\n${input.note}` : ''}`,
        data: { availabilityRequestId: row.id },
      },
    );
    return reply.code(201).send(await toDto(db, row, { id: shop.id, name: shop.name }));
  });

  /** Open requests for me: due today or later, at a shop I trade at, and not checked since. */
  app.get('/me/availability-requests', async (req): Promise<MyAvailabilityRequestDto[]> => {
    const actor = requireActor(req);
    if (actor.businessIds.length === 0) return [];
    const myShops = await db
      .select({ shopId: businessShops.shopId })
      .from(businessShops)
      .innerJoin(businesses, eq(businesses.id, businessShops.businessId))
      .where(
        and(
          inArray(businessShops.businessId, actor.businessIds),
          notInArray(businesses.status, ['former', 'inactive']),
        ),
      );
    const shopIds = [...new Set(myShops.map((s) => s.shopId))];
    if (shopIds.length === 0) return [];
    const rows = await db
      .select({ request: availabilityRequests, shopName: shops.name, askedBy: users.name })
      .from(availabilityRequests)
      .innerJoin(shops, eq(shops.id, availabilityRequests.shopId))
      .leftJoin(users, eq(users.id, availabilityRequests.createdBy))
      .where(
        and(
          inArray(availabilityRequests.shopId, shopIds),
          gte(availabilityRequests.dueOn, todayIn(tzOr(null))),
        ),
      )
      .orderBy(desc(availabilityRequests.createdAt));
    const [saved] = await db
      .select({ updatedAt: availabilityProfiles.updatedAt })
      .from(availabilityProfiles)
      .where(eq(availabilityProfiles.userId, actor.id));
    const seen = new Set<string>();
    const out: MyAvailabilityRequestDto[] = [];
    for (const { request: r, shopName, askedBy } of rows) {
      // The latest request per shop is the one that counts.
      if (seen.has(r.shopId)) continue;
      seen.add(r.shopId);
      if (saved && saved.updatedAt >= r.createdAt) continue;
      out.push({
        id: r.id,
        shop: { id: r.shopId, name: shopName },
        dueOn: r.dueOn,
        note: r.note,
        askedBy: r.createdBy && askedBy ? { id: r.createdBy, name: askedBy } : null,
        createdAt: r.createdAt.toISOString(),
      });
    }
    return out.sort((a, b) => a.dueOn.localeCompare(b.dueOn));
  });
}
