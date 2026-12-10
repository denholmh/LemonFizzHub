import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import type { Actor } from '../access/actor';
import type { DbOrTx } from '../db/client';
import { businessMembers, businessShops, groupMembers, rosterAccess, rosters } from '../db/schema';

export type RosterRow = typeof rosters.$inferSelect;

/** The shop whose admin permissions govern a shift: where it's worked, else the roster's shop. */
export const governingShop = (shiftShopId: string | null, roster: Pick<RosterRow, 'shopId'>) =>
  shiftShopId ?? roster.shopId ?? null;

export const canViewRoster = (actor: Actor, roster: Pick<RosterRow, 'shopId'>) =>
  actor.can('roster.view', roster.shopId) || actor.can('roster.manage', roster.shopId);

/**
 * Rosters a person can see and claim from as a vendor. Businesses trading at a shop always see
 * and can claim from that shop's roster; roster_access rows add others by group or business.
 */
export async function vendorRosterAccess(
  db: DbOrTx,
  actor: Pick<Actor, 'id' | 'businessIds' | 'shopIds'>,
): Promise<{ visible: Set<string>; claimable: Set<string> }> {
  const visible = new Set<string>();
  const claimable = new Set<string>();

  if (actor.shopIds.length) {
    const shopRosters = await db
      .select({ id: rosters.id })
      .from(rosters)
      .where(
        and(eq(rosters.kind, 'shop'), inArray(rosters.shopId, actor.shopIds), isNull(rosters.archivedAt)),
      );
    for (const r of shopRosters) {
      visible.add(r.id);
      claimable.add(r.id);
    }
  }

  const groupIds = (
    await db
      .select({ groupId: groupMembers.groupId })
      .from(groupMembers)
      .where(eq(groupMembers.userId, actor.id))
  ).map((g) => g.groupId);

  const conditions = [];
  if (actor.businessIds.length) conditions.push(inArray(rosterAccess.businessId, actor.businessIds));
  if (groupIds.length) conditions.push(inArray(rosterAccess.groupId, groupIds));
  if (conditions.length) {
    const rows = await db
      .select({ rosterId: rosterAccess.rosterId, canClaim: rosterAccess.canClaim })
      .from(rosterAccess)
      .innerJoin(rosters, eq(rosters.id, rosterAccess.rosterId))
      .where(and(or(...conditions), isNull(rosters.archivedAt)));
    for (const r of rows) {
      visible.add(r.rosterId);
      if (r.canClaim) claimable.add(r.rosterId);
    }
  }
  return { visible, claimable };
}

/** For each of `userIds`, whether they can see `roster` as a vendor. */
export async function rosterReach(db: DbOrTx, roster: RosterRow, userIds: string[]): Promise<Set<string>> {
  const reach = new Set<string>();
  if (userIds.length === 0) return reach;

  const memberships = await db
    .select({ userId: businessMembers.userId, businessId: businessMembers.businessId })
    .from(businessMembers)
    .where(inArray(businessMembers.userId, userIds));

  if (roster.kind === 'shop' && roster.shopId) {
    const trading = new Set(
      (
        await db
          .select({ businessId: businessShops.businessId })
          .from(businessShops)
          .where(eq(businessShops.shopId, roster.shopId))
      ).map((r) => r.businessId),
    );
    for (const m of memberships) if (trading.has(m.businessId)) reach.add(m.userId);
  }

  const access = await db.select().from(rosterAccess).where(eq(rosterAccess.rosterId, roster.id));
  const viaBusiness = new Set(access.map((a) => a.businessId).filter((v): v is string => !!v));
  const viaGroup = access.map((a) => a.groupId).filter((v): v is string => !!v);
  for (const m of memberships) if (viaBusiness.has(m.businessId)) reach.add(m.userId);
  if (viaGroup.length) {
    const members = await db
      .select({ userId: groupMembers.userId })
      .from(groupMembers)
      .where(and(inArray(groupMembers.groupId, viaGroup), inArray(groupMembers.userId, userIds)));
    for (const m of members) reach.add(m.userId);
  }
  return reach;
}
