import { PERMISSIONS } from '@lemonfizz/shared';
import { and, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import {
  adminAssignments,
  adminRoles,
  businesses,
  businessMembers,
  businessShops,
  conversationMembers,
  conversations,
  shops,
  users,
} from '../db/schema';
import { newId } from '../lib/ids';

/**
 * Location and business chats have *derived* membership: who belongs is decided by business
 * membership, the shops a business trades at, and admin permissions. We still store members
 * explicitly (for read state and fast queries) and re-sync whenever any of those inputs change.
 */

const PARTICIPATE = 'chat.participate';

/** Users holding chat.participate either everywhere or at one of `shopIds` (plus the owner). */
async function participatingAdmins(db: DbOrTx, shopIds: string[]): Promise<string[]> {
  const owners = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.isOwner, true), sql`${users.status} <> 'disabled'`));

  const scopedPermission = PERMISSIONS[PARTICIPATE].scoped;
  const assigned = await db
    .selectDistinct({ id: adminAssignments.userId })
    .from(adminAssignments)
    .innerJoin(adminRoles, eq(adminRoles.id, adminAssignments.roleId))
    .innerJoin(users, eq(users.id, adminAssignments.userId))
    .where(
      and(
        sql`${PARTICIPATE} = any(${adminRoles.permissions})`,
        sql`${users.status} <> 'disabled'`,
        scopedPermission && shopIds.length
          ? sql`(${adminAssignments.shopId} is null or ${inArray(adminAssignments.shopId, shopIds)})`
          : scopedPermission
            ? isNull(adminAssignments.shopId)
            : undefined,
      ),
    );
  return [...new Set([...owners.map((o) => o.id), ...assigned.map((a) => a.id)])];
}

async function businessUserIds(db: DbOrTx, businessIds: string[]): Promise<string[]> {
  if (businessIds.length === 0) return [];
  const rows = await db
    .selectDistinct({ id: businessMembers.userId })
    .from(businessMembers)
    .innerJoin(users, eq(users.id, businessMembers.userId))
    .innerJoin(businesses, eq(businesses.id, businessMembers.businessId))
    .where(
      and(
        inArray(businessMembers.businessId, businessIds),
        sql`${users.status} <> 'disabled'`,
        inArray(businesses.status, ['active', 'upcoming']),
      ),
    );
  return rows.map((r) => r.id);
}

export async function desiredMembers(
  db: DbOrTx,
  conversation: { kind: string; shopId: string | null; businessId: string | null },
): Promise<string[] | null> {
  if (conversation.kind === 'location' && conversation.shopId) {
    const [shop] = await db
      .select({ active: shops.active })
      .from(shops)
      .where(eq(shops.id, conversation.shopId))
      .limit(1);
    if (!shop?.active) return participatingAdmins(db, [conversation.shopId]);
    const atShop = await db
      .select({ businessId: businessShops.businessId })
      .from(businessShops)
      .where(eq(businessShops.shopId, conversation.shopId));
    const vendors = await businessUserIds(
      db,
      atShop.map((r) => r.businessId),
    );
    const admins = await participatingAdmins(db, [conversation.shopId]);
    return [...new Set([...vendors, ...admins])];
  }
  if (conversation.kind === 'business' && conversation.businessId) {
    const vendors = await businessUserIds(db, [conversation.businessId]);
    const shopRows = await db
      .select({ shopId: businessShops.shopId })
      .from(businessShops)
      .where(eq(businessShops.businessId, conversation.businessId));
    const admins = await participatingAdmins(
      db,
      shopRows.map((r) => r.shopId),
    );
    return [...new Set([...vendors, ...admins])];
  }
  // direct and group chats have hand-managed membership
  return null;
}

export interface MembershipChange {
  conversationId: string;
  added: string[];
  removed: string[];
}

export async function syncConversation(db: DbOrTx, conversationId: string): Promise<MembershipChange> {
  const [conversation] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1);
  if (!conversation) return { conversationId, added: [], removed: [] };
  const desired = await desiredMembers(db, conversation);
  if (desired === null) return { conversationId, added: [], removed: [] };

  const current = await db
    .select({ userId: conversationMembers.userId })
    .from(conversationMembers)
    .where(eq(conversationMembers.conversationId, conversationId));
  const currentIds = new Set(current.map((c) => c.userId));
  const desiredIds = new Set(desired);

  const added = desired.filter((id) => !currentIds.has(id));
  const removed = [...currentIds].filter((id) => !desiredIds.has(id));

  if (added.length) {
    await db
      .insert(conversationMembers)
      .values(added.map((userId) => ({ conversationId, userId })))
      .onConflictDoNothing();
  }
  if (removed.length) {
    await db
      .delete(conversationMembers)
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          inArray(conversationMembers.userId, removed),
        ),
      );
  }
  return { conversationId, added, removed };
}

/** Creates any missing location/business chats, then re-syncs every derived chat. */
export async function syncAllDerivedConversations(db: DbOrTx): Promise<MembershipChange[]> {
  const activeShops = await db.select({ id: shops.id }).from(shops).where(eq(shops.active, true));
  if (activeShops.length) {
    await db
      .insert(conversations)
      .values(activeShops.map((s) => ({ id: newId(), kind: 'location' as const, shopId: s.id })))
      .onConflictDoNothing();
  }
  const liveBusinesses = await db
    .select({ id: businesses.id })
    .from(businesses)
    .where(notInArray(businesses.status, ['former']));
  if (liveBusinesses.length) {
    await db
      .insert(conversations)
      .values(liveBusinesses.map((b) => ({ id: newId(), kind: 'business' as const, businessId: b.id })))
      .onConflictDoNothing();
  }

  const derived = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(inArray(conversations.kind, ['location', 'business']));
  const changes: MembershipChange[] = [];
  for (const c of derived) {
    const change = await syncConversation(db, c.id);
    if (change.added.length || change.removed.length) changes.push(change);
  }
  return changes;
}
