import {
  type AudienceKind,
  DEFAULT_TIMEZONE,
  type TargetDto,
  type TargetKind,
  todayIn,
} from '@lemonfizz/shared';
import { and, eq, gte, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import {
  agreements,
  agreementTypes,
  businesses,
  businessMembers,
  businessShops,
  groupMembers,
  groups,
  shops,
  users,
} from '../db/schema';

/** One audience entry: a kind and what it points at (nothing for everyone); a shop for agreement types. */
export type Target = { kind: TargetKind; id: string | null; shopId?: string | null };

/** Audience entries with names, grouped by whatever they belong to (a form, a task…). */
export async function audienceNames(
  db: DbOrTx,
  rows: { ownerId: string; kind: TargetKind; targetId: string | null; shopId?: string | null }[],
): Promise<Map<string, TargetDto[]>> {
  const ids = (kind: TargetKind) => [
    ...new Set(rows.filter((r) => r.kind === kind && r.targetId).map((r) => r.targetId as string)),
  ];
  const names = new Map<string, string>();
  const load = async (list: { id: string; name: string }[]) => {
    for (const r of list) names.set(r.id, r.name);
  };
  const shopIds = [...new Set([...ids('shop'), ...rows.flatMap((r) => (r.shopId ? [r.shopId] : []))])];
  if (shopIds.length)
    await load(
      await db.select({ id: shops.id, name: shops.name }).from(shops).where(inArray(shops.id, shopIds)),
    );
  if (ids('agreement_type').length)
    await load(
      await db
        .select({ id: agreementTypes.id, name: agreementTypes.name })
        .from(agreementTypes)
        .where(inArray(agreementTypes.id, ids('agreement_type'))),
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

  const out = new Map<string, TargetDto[]>();
  for (const r of rows) {
    const list = out.get(r.ownerId) ?? [];
    list.push({
      kind: r.kind,
      target: r.targetId ? { id: r.targetId, name: names.get(r.targetId) ?? 'Removed' } : null,
      shop: r.shopId ? { id: r.shopId, name: names.get(r.shopId) ?? 'Removed' } : null,
    });
    out.set(r.ownerId, list);
  }
  return out;
}

/**
 * Businesses holding an agreement of a type (at the shop, if one is given) that's in force or
 * coming: active, or a draft they've been asked to sign, and not ended before today.
 */
async function holdersOf(db: DbOrTx, typeId: string, shopId: string | null | undefined): Promise<string[]> {
  const today = todayIn(DEFAULT_TIMEZONE);
  const rows = await db
    .selectDistinct({ id: agreements.businessId })
    .from(agreements)
    .innerJoin(businesses, eq(businesses.id, agreements.businessId))
    .where(
      and(
        eq(agreements.typeId, typeId),
        shopId ? eq(agreements.shopId, shopId) : undefined,
        or(
          eq(agreements.status, 'active'),
          and(eq(agreements.status, 'draft'), isNotNull(agreements.signatureRequestedAt)),
        ),
        or(isNull(agreements.endsOn), gte(agreements.endsOn, today)),
        ne(businesses.status, 'former'),
      ),
    );
  return rows.map((r) => r.id);
}

/**
 * The audience with agreement types turned into the businesses holding them now, so the other
 * resolvers (people, businesses) only see the announcement kinds.
 */
export async function expandTargets(
  db: DbOrTx,
  audience: Target[],
): Promise<{ kind: AudienceKind; id: string | null }[]> {
  const out: { kind: AudienceKind; id: string | null }[] = [];
  for (const t of audience) {
    if (t.kind !== 'agreement_type') {
      out.push({ kind: t.kind, id: t.id });
      continue;
    }
    if (!t.id) continue;
    for (const id of await holdersOf(db, t.id, t.shopId)) out.push({ kind: 'business', id });
  }
  return out;
}

const CURRENT = ['active', 'upcoming'] as const;

/**
 * The businesses an audience covers, for things asked once per business: everyone means every
 * current business; a shop, the businesses trading there; a group or person, the businesses those
 * people belong to; a business, itself. Former businesses are left out.
 */
export async function businessesOf(db: DbOrTx, targets: Target[]): Promise<Set<string>> {
  const audience = await expandTargets(db, targets);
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
