import type { AudienceDto, AudienceKind } from '@lemonfizz/shared';
import { and, eq, inArray, ne } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { businesses, businessMembers, businessShops, groupMembers, groups, shops, users } from '../db/schema';

/** One audience entry: a kind and what it points at (nothing for everyone). */
export type Target = { kind: AudienceKind; id: string | null };

/** Audience entries with names, grouped by whatever they belong to (an announcement, a form…). */
export async function audienceNames(
  db: DbOrTx,
  rows: { ownerId: string; kind: AudienceKind; targetId: string | null }[],
): Promise<Map<string, AudienceDto[]>> {
  const ids = (kind: AudienceKind) => [
    ...new Set(rows.filter((r) => r.kind === kind && r.targetId).map((r) => r.targetId as string)),
  ];
  const names = new Map<string, string>();
  const load = async (list: { id: string; name: string }[]) => {
    for (const r of list) names.set(r.id, r.name);
  };
  if (ids('shop').length)
    await load(
      await db
        .select({ id: shops.id, name: shops.name })
        .from(shops)
        .where(inArray(shops.id, ids('shop'))),
    );
  if (ids('group').length)
    await load(
      await db
        .select({ id: groups.id, name: groups.name })
        .from(groups)
        .where(inArray(groups.id, ids('group'))),
    );
  if (ids('business').length)
    await load(
      await db
        .select({ id: businesses.id, name: businesses.name })
        .from(businesses)
        .where(inArray(businesses.id, ids('business'))),
    );
  if (ids('person').length)
    await load(
      await db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(inArray(users.id, ids('person'))),
    );

  const out = new Map<string, AudienceDto[]>();
  for (const r of rows) {
    const list = out.get(r.ownerId) ?? [];
    list.push({
      kind: r.kind,
      target: r.targetId ? { id: r.targetId, name: names.get(r.targetId) ?? 'Removed' } : null,
    });
    out.set(r.ownerId, list);
  }
  return out;
}

const CURRENT = ['active', 'upcoming'] as const;

/**
 * The businesses an audience covers, for things asked once per business: everyone means every
 * current business; a shop, the businesses trading there; a group or person, the businesses those
 * people belong to; a business, itself. Former businesses are left out.
 */
export async function businessesOf(db: DbOrTx, audience: Target[]): Promise<Set<string>> {
  const ids = (kind: AudienceKind) =>
    audience.filter((t) => t.kind === kind && t.id).map((t) => t.id as string);
  const out = new Set<string>();
  const add = (rows: { id: string }[]) => {
    for (const r of rows) out.add(r.id);
  };

  if (audience.some((t) => t.kind === 'everyone')) {
    add(
      await db
        .select({ id: businesses.id })
        .from(businesses)
        .where(inArray(businesses.status, [...CURRENT])),
    );
    return out;
  }
  if (ids('shop').length) {
    add(
      await db
        .selectDistinct({ id: businessShops.businessId })
        .from(businessShops)
        .innerJoin(businesses, eq(businesses.id, businessShops.businessId))
        .where(and(inArray(businessShops.shopId, ids('shop')), inArray(businesses.status, [...CURRENT]))),
    );
  }
  for (const id of ids('business')) out.add(id);

  const people = [...ids('person')];
  if (ids('group').length) {
    const members = await db
      .select({ id: groupMembers.userId })
      .from(groupMembers)
      .where(inArray(groupMembers.groupId, ids('group')));
    people.push(...members.map((m) => m.id));
  }
  if (people.length) {
    add(
      await db
        .selectDistinct({ id: businessMembers.businessId })
        .from(businessMembers)
        .where(inArray(businessMembers.userId, [...new Set(people)])),
    );
  }

  if (out.size === 0) return out;
  const kept = await db
    .select({ id: businesses.id })
    .from(businesses)
    .where(and(inArray(businesses.id, [...out]), ne(businesses.status, 'former')));
  return new Set(kept.map((b) => b.id));
}

/** The people who sign in for these businesses, leaving out anyone whose sign-in is turned off. */
export async function membersOf(db: DbOrTx, businessIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (businessIds.length === 0) return out;
  const rows = await db
    .select({ businessId: businessMembers.businessId, userId: businessMembers.userId })
    .from(businessMembers)
    .innerJoin(users, eq(users.id, businessMembers.userId))
    .where(and(inArray(businessMembers.businessId, businessIds), ne(users.status, 'disabled')));
  for (const r of rows) out.set(r.businessId, [...(out.get(r.businessId) ?? []), r.userId]);
  return out;
}
