import type { BusinessShiftDto, MyBusinessDto } from '@lemonfizz/shared';
import { and, asc, eq, gte, inArray, lt, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { agreementsForBusinesses, rentForBusinesses } from '../agreements/routes';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import {
  businesses,
  businessMembers,
  businessShops,
  conversationMembers,
  conversations,
  shiftAssignments,
  shifts,
  shops,
  users,
} from '../db/schema';
import { currentHours } from '../rostering/hours';
import { listShifts } from '../rostering/shifts';
import { documentsFor } from './documents';

const FORTNIGHT_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * "My business" for vendors: each business they belong to, with its people, shops, hours this
 * block and who in it is on which shift in the next fortnight. Everything here is either already
 * in the directory or about the business's own shifts and hours; contractual details (plan,
 * private notes) stay with the admins.
 */
export function myBusinessRoutes(app: FastifyInstance, ctx: AppContext) {
  const db = ctx.db;

  app.get('/me/businesses', async (req): Promise<MyBusinessDto[]> => {
    const actor = requireActor(req);
    const mine = await db
      .select({
        id: businesses.id,
        name: businesses.name,
        craft: businesses.craft,
        role: businessMembers.role,
      })
      .from(businessMembers)
      .innerJoin(businesses, eq(businesses.id, businessMembers.businessId))
      .where(and(eq(businessMembers.userId, actor.id), ne(businesses.status, 'former')))
      .orderBy(asc(businesses.name));
    if (mine.length === 0) return [];
    const ids = mine.map((b) => b.id);

    const shopRows = await db
      .select({ businessId: businessShops.businessId, id: shops.id, name: shops.name })
      .from(businessShops)
      .innerJoin(shops, eq(shops.id, businessShops.shopId))
      .where(and(inArray(businessShops.businessId, ids), eq(shops.active, true)))
      .orderBy(asc(shops.name));
    const people = await db
      .select({
        businessId: businessMembers.businessId,
        id: users.id,
        name: users.name,
        email: users.email,
        phone: users.phone,
        role: businessMembers.role,
      })
      .from(businessMembers)
      .innerJoin(users, eq(users.id, businessMembers.userId))
      .where(and(inArray(businessMembers.businessId, ids), ne(users.status, 'disabled')))
      .orderBy(asc(users.name));
    const hours = await currentHours(db, ids);
    const now = new Date();
    const upcoming = await listShifts(
      db,
      and(
        inArray(shiftAssignments.businessId, ids),
        eq(shifts.status, 'published'),
        gte(shifts.startsAt, now),
        lt(shifts.startsAt, new Date(now.getTime() + FORTNIGHT_MS)),
      ),
    );
    const chats = await db
      .select({ id: conversations.id, businessId: conversations.businessId })
      .from(conversations)
      .innerJoin(
        conversationMembers,
        and(
          eq(conversationMembers.conversationId, conversations.id),
          eq(conversationMembers.userId, actor.id),
        ),
      )
      .where(and(eq(conversations.kind, 'business'), inArray(conversations.businessId, ids)));

    const theirAgreements = await agreementsForBusinesses(db, ctx.fileLinks, ids);
    const rent = await rentForBusinesses(db, hours);
    const documents = await documentsFor(db, ctx.fileLinks, ids);

    return mine.map((b) => ({
      id: b.id,
      name: b.name,
      craft: b.craft,
      myRole: b.role,
      shops: shopRows.filter((s) => s.businessId === b.id).map(({ id, name }) => ({ id, name })),
      people: people
        .filter((p) => p.businessId === b.id)
        .map(({ id, name, email, phone, role }) => ({ id, name, email, phone, role })),
      hours: hours.filter((h) => h.business.id === b.id),
      upcoming: upcoming
        .filter((s) => s.assignee?.business?.id === b.id)
        .map(
          (s): BusinessShiftDto => ({
            id: s.id,
            date: s.date,
            start: s.start,
            end: s.end,
            roster: s.roster,
            shop: s.shop,
            person: s.assignee?.user ?? { id: '', name: '' },
            acknowledged: !!s.assignee?.acknowledgedAt,
          }),
        ),
      conversationId: chats.find((c) => c.businessId === b.id)?.id ?? null,
      agreements: theirAgreements.filter((a) => a.business.id === b.id),
      rent: rent.filter((r) => r.business.id === b.id),
      documents: documents.filter((d) => d.business.id === b.id),
    }));
  });
}
