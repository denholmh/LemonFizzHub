import {
  type EffectivePermissions,
  hasPermission,
  PERMISSIONS,
  type Permission,
  type PermissionScope,
} from '@lemonfizz/shared';
import { and, eq, inArray } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { adminAssignments, adminRoles, businessMembers, businessShops, shops, users } from '../db/schema';

/** The signed-in user, with everything needed for permission checks. Loaded once per request. */
export interface Actor {
  id: string;
  name: string;
  email: string;
  status: 'invited' | 'active' | 'disabled';
  isOwner: boolean;
  isAdmin: boolean;
  permissions: EffectivePermissions;
  businessIds: string[];
  /** Shops the user's businesses trade at. */
  shopIds: string[];
  can(permission: Permission, shopId?: string | null): boolean;
  /** Where a permission applies: 'all', a list of shop ids, or 'none'. Use to filter queries. */
  scopeOf(permission: Permission): PermissionScope | 'none';
}

/**
 * Folds role assignments into effective permissions. A role assigned with no shop applies
 * everywhere; a role assigned to a shop applies there only. Unscoped permissions (e.g.
 * knowledge.manage) are org-wide by nature, so any assignment grants them everywhere.
 */
export function computeEffectivePermissions(
  assignments: { shopId: string | null; permissions: string[] }[],
): EffectivePermissions {
  const effective: EffectivePermissions = {};
  for (const { shopId, permissions } of assignments) {
    for (const key of permissions) {
      if (!(key in PERMISSIONS)) continue;
      const permission = key as Permission;
      const current = effective[permission];
      if (current === 'all') continue;
      if (shopId === null || !PERMISSIONS[permission].scoped) {
        effective[permission] = 'all';
      } else {
        const shops = new Set(current ?? []);
        shops.add(shopId);
        effective[permission] = [...shops];
      }
    }
  }
  return effective;
}

export async function loadActor(db: DbOrTx, userId: string): Promise<Actor | null> {
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  if (!user) return null;

  const assignments = await db
    .select({ shopId: adminAssignments.shopId, permissions: adminRoles.permissions })
    .from(adminAssignments)
    .innerJoin(adminRoles, eq(adminRoles.id, adminAssignments.roleId))
    .where(eq(adminAssignments.userId, userId));

  const memberships = await db
    .select({ businessId: businessMembers.businessId })
    .from(businessMembers)
    .where(eq(businessMembers.userId, userId));
  const businessIds = memberships.map((m) => m.businessId);

  const shopRows = businessIds.length
    ? await db
        .selectDistinct({ shopId: businessShops.shopId })
        .from(businessShops)
        .innerJoin(shops, eq(shops.id, businessShops.shopId))
        .where(and(inArray(businessShops.businessId, businessIds), eq(shops.active, true)))
    : [];

  const permissions = computeEffectivePermissions(assignments);
  const isOwner = user.isOwner;

  return {
    id: user.id,
    name: user.name,
    email: user.email,
    status: user.status,
    isOwner,
    isAdmin: isOwner || assignments.length > 0,
    permissions,
    businessIds,
    shopIds: shopRows.map((r) => r.shopId),
    can: (permission, shopId) => hasPermission(permissions, isOwner, permission, shopId),
    scopeOf: (permission) => (isOwner ? 'all' : (permissions[permission] ?? 'none')),
  };
}
