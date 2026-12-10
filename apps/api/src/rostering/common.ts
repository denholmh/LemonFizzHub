import {
  addDays,
  DEFAULT_TIMEZONE,
  hasPermission,
  type NotificationType,
  type Permission,
  weekdayOf,
  zonedToUtc,
} from '@lemonfizz/shared';
import { eq, ne } from 'drizzle-orm';
import { computeEffectivePermissions } from '../access/actor';
import type { AppContext } from '../context';
import type { DbOrTx } from '../db/client';
import { adminAssignments, adminRoles, rosterChanges, users } from '../db/schema';
import { HttpError } from '../lib/errors';
import { newId } from '../lib/ids';

/** The Postgres error code (e.g. 23P01) behind a driver or Drizzle error, if any. */
export function pgCode(err: unknown): string | undefined {
  let e = err as { code?: unknown; cause?: unknown } | undefined;
  for (let i = 0; i < 4 && e; i++) {
    if (typeof e.code === 'string' && /^[0-9A-Z]{5}$/.test(e.code)) return e.code;
    e = e.cause as typeof e;
  }
  return undefined;
}

/** Exclusion-constraint violation: overlapping shifts for one person, or overlapping blocks. */
export const EXCLUSION_VIOLATION = '23P01';
export const UNIQUE_VIOLATION = '23505';

export const clashError = (message: string, details?: unknown) =>
  new HttpError(409, 'clash', message, details);
export const availabilityConflict = (message: string, details?: unknown) =>
  new HttpError(409, 'availability_conflict', message, details);

export const tzOr = (timezone: string | null | undefined) => timezone ?? DEFAULT_TIMEZONE;

export interface OpeningDay {
  opensAt: string;
  closesAt: string;
  staff: number;
}

/** A shop's hours on a date: a one-off override if there is one, else its usual week. Null when closed. */
export function openingOn(
  weekly: { weekday: number; opensAt: string; closesAt: string; staff: number }[],
  overrides: {
    date: string;
    closed: boolean;
    opensAt: string | null;
    closesAt: string | null;
    staff: number | null;
  }[],
  date: string,
): OpeningDay | null {
  const o = overrides.find((x) => x.date === date);
  const w = weekly.find((x) => x.weekday === weekdayOf(date));
  if (o) {
    if (o.closed || !o.opensAt || !o.closesAt) return null;
    return { opensAt: o.opensAt, closesAt: o.closesAt, staff: o.staff ?? w?.staff ?? 1 };
  }
  return w ? { opensAt: w.opensAt, closesAt: w.closesAt, staff: w.staff } : null;
}

/** UTC instants for a local date and start/end times. */
export function shiftInstants(date: string, start: string, end: string, timezone: string) {
  return { startsAt: zonedToUtc(date, start, timezone), endsAt: zonedToUtc(date, end, timezone) };
}

/** [from 00:00, the day after `to` 00:00) in `timezone`, as UTC instants. */
export function rangeBounds(from: string, to: string, timezone: string) {
  return { from: zonedToUtc(from, '00:00', timezone), to: zonedToUtc(addDays(to, 1), '00:00', timezone) };
}

/** Everyone who holds `permission` at `shopId` (null = needs it everywhere), including the owner. */
export async function usersWithPermission(
  db: DbOrTx,
  permission: Permission,
  shopId: string | null,
): Promise<string[]> {
  const rows = await db
    .select({
      userId: adminAssignments.userId,
      shopId: adminAssignments.shopId,
      permissions: adminRoles.permissions,
    })
    .from(adminAssignments)
    .innerJoin(adminRoles, eq(adminRoles.id, adminAssignments.roleId))
    .innerJoin(users, eq(users.id, adminAssignments.userId))
    .where(ne(users.status, 'disabled'));
  const byUser = new Map<string, { shopId: string | null; permissions: string[] }[]>();
  for (const r of rows) {
    const list = byUser.get(r.userId) ?? [];
    list.push({ shopId: r.shopId, permissions: r.permissions });
    byUser.set(r.userId, list);
  }
  const ids = new Set<string>();
  for (const [userId, assignments] of byUser) {
    if (hasPermission(computeEffectivePermissions(assignments), false, permission, shopId)) ids.add(userId);
  }
  const owners = await db
    .select({ id: users.id, status: users.status })
    .from(users)
    .where(eq(users.isOwner, true));
  for (const o of owners) if (o.status !== 'disabled') ids.add(o.id);
  return [...ids];
}

export async function logChange(
  db: DbOrTx,
  change: {
    rosterId: string;
    shiftId?: string | null;
    actorId: string | null;
    action: string;
    detail?: Record<string, unknown>;
  },
) {
  await db.insert(rosterChanges).values({
    id: newId(),
    rosterId: change.rosterId,
    shiftId: change.shiftId ?? null,
    actorId: change.actorId,
    action: change.action,
    detail: change.detail ?? {},
  });
}

/** Queues an inbox notification + push for each user. */
export async function notifyUsers(
  ctx: Pick<AppContext, 'notifyQueue'>,
  userIds: string[],
  notification: { type: NotificationType; title: string; body: string; data?: Record<string, unknown> },
) {
  const unique = [...new Set(userIds)];
  if (unique.length === 0) return;
  await ctx.notifyQueue.add('notify', { kind: 'notify', userIds: unique, ...notification });
}
