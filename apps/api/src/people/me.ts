import type { MeDto } from '@lemonfizz/shared';
import { asc, eq, inArray } from 'drizzle-orm';
import type { Actor } from '../access/actor';
import type { DbOrTx } from '../db/client';
import { businesses, businessMembers, shops, users } from '../db/schema';

export async function buildMe(db: DbOrTx, actor: Actor): Promise<MeDto> {
  const [user] = await db.select().from(users).where(eq(users.id, actor.id)).limit(1);
  const memberships = await db
    .select({ id: businesses.id, name: businesses.name, role: businessMembers.role })
    .from(businessMembers)
    .innerJoin(businesses, eq(businesses.id, businessMembers.businessId))
    .where(eq(businessMembers.userId, actor.id))
    .orderBy(asc(businesses.name));
  const shopRows = actor.shopIds.length
    ? await db
        .select({ id: shops.id, name: shops.name, slug: shops.slug, timezone: shops.timezone })
        .from(shops)
        .where(inArray(shops.id, actor.shopIds))
        .orderBy(asc(shops.name))
    : [];

  return {
    id: actor.id,
    name: user?.name ?? actor.name,
    email: actor.email,
    phone: user?.phone ?? null,
    shiftReminders: user?.shiftReminders ?? true,
    emailNotifications: user?.emailNotifications ?? 'auto',
    isOwner: actor.isOwner,
    isAdmin: actor.isAdmin,
    permissions: actor.permissions,
    businesses: memberships,
    shops: shopRows,
  };
}
