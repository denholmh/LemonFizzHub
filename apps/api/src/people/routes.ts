import type { DirectoryBusinessDto, PersonSummaryDto } from '@lemonfizz/shared';
import { updateMeSchema } from '@lemonfizz/shared';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { loadActor } from '../access/actor';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import { adminAssignments, businesses, businessMembers, businessShops, shops, users } from '../db/schema';
import { parse } from '../lib/errors';
import { buildMe } from './me';

export function peopleRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/me', async (req) => buildMe(ctx.db, requireActor(req)));

  /** People can keep their own contact details current. Contractual details are admin-only. */
  app.patch('/me', async (req) => {
    const actor = requireActor(req);
    const changes = parse(updateMeSchema, req.body);
    if (Object.keys(changes).length) {
      await ctx.db
        .update(users)
        .set({ ...changes, updatedAt: new Date() })
        .where(eq(users.id, actor.id));
    }
    const fresh = await loadActor(ctx.db, actor.id);
    return buildMe(ctx.db, fresh ?? actor);
  });

  /**
   * Everyone you can start a conversation with: names and a label only. Vendor contact details
   * live in the directory; staff and admin contact details are not shared here.
   */
  app.get('/people', async (req): Promise<PersonSummaryDto[]> => {
    const actor = requireActor(req);
    const rows = await ctx.db
      .select({ id: users.id, name: users.name, isOwner: users.isOwner })
      .from(users)
      .where(ne(users.status, 'disabled'))
      .orderBy(asc(users.name));
    const memberships = await ctx.db
      .select({ userId: businessMembers.userId, business: businesses.name })
      .from(businessMembers)
      .innerJoin(businesses, eq(businesses.id, businessMembers.businessId))
      .where(ne(businesses.status, 'former'));
    const adminIds = new Set(
      (await ctx.db.selectDistinct({ userId: adminAssignments.userId }).from(adminAssignments)).map(
        (a) => a.userId,
      ),
    );
    return rows
      .filter((u) => u.id !== actor.id)
      .map((u) => {
        const biz = memberships.filter((m) => m.userId === u.id).map((m) => m.business);
        if (u.isOwner) return { id: u.id, name: u.name, kind: 'owner' as const, label: 'Owner' };
        if (adminIds.has(u.id))
          return { id: u.id, name: u.name, kind: 'admin' as const, label: biz.join(', ') || 'Admin' };
        if (biz.length) return { id: u.id, name: u.name, kind: 'vendor' as const, label: biz.join(', ') };
        return { id: u.id, name: u.name, kind: 'staff' as const, label: 'Staff' };
      });
  });

  app.get('/shops', async (req) => {
    requireActor(req);
    return ctx.db
      .select({ id: shops.id, name: shops.name, slug: shops.slug, timezone: shops.timezone })
      .from(shops)
      .where(eq(shops.active, true))
      .orderBy(asc(shops.name));
  });

  /**
   * Vendor directory. Every signed-in user sees business names, crafts, shops and contact
   * details so vendors can reach each other directly. Confidential fields are included only
   * for admins holding people.view_confidential at one of the business's shops.
   */
  app.get('/directory', async (req): Promise<DirectoryBusinessDto[]> => {
    const actor = requireActor(req);
    const rows = await ctx.db
      .select()
      .from(businesses)
      .where(ne(businesses.status, 'former'))
      .orderBy(asc(businesses.name));
    if (rows.length === 0) return [];
    const ids = rows.map((b) => b.id);

    const shopLinks = await ctx.db
      .select({ businessId: businessShops.businessId, id: shops.id, name: shops.name })
      .from(businessShops)
      .innerJoin(shops, eq(shops.id, businessShops.shopId))
      .where(and(inArray(businessShops.businessId, ids), eq(shops.active, true)))
      .orderBy(asc(shops.name));

    const people = await ctx.db
      .select({
        businessId: businessMembers.businessId,
        role: businessMembers.role,
        id: users.id,
        name: users.name,
        email: users.email,
        phone: users.phone,
        status: users.status,
      })
      .from(businessMembers)
      .innerJoin(users, eq(users.id, businessMembers.userId))
      .where(inArray(businessMembers.businessId, ids))
      .orderBy(asc(users.name));

    return rows.map((b) => {
      const bShops = shopLinks.filter((s) => s.businessId === b.id).map(({ id, name }) => ({ id, name }));
      const canSeeConfidential =
        actor.isOwner ||
        bShops.some((s) => actor.can('people.view_confidential', s.id)) ||
        actor.can('people.view_confidential', null);
      const entry: DirectoryBusinessDto = {
        id: b.id,
        name: b.name,
        craft: b.craft,
        status: b.status,
        shops: bShops,
        people: people
          .filter((p) => p.businessId === b.id && p.status !== 'disabled')
          .map(({ id, name, email, phone, role }) => ({ id, name, email, phone, role })),
      };
      if (canSeeConfidential) entry.confidential = { planTier: b.planTier, privateNotes: b.privateNotes };
      return entry;
    });
  });
}
