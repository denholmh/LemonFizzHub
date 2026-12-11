import { addDays, timeRangeLabel, utcToZoned } from '@lemonfizz/shared';
import { and, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { DbOrTx } from '../db/client';
import { rosters, shiftAssignments, shifts, shops, users } from '../db/schema';
import type { NotifyQueue } from '../notifications/queue';
import { notifyUsers, tzOr } from './common';

/** Reminders go from this time, shop time, the day before a shift. */
export const REMIND_FROM = '17:00';
/** Put on the shift (or told it's published) this recently: they've just heard, so no reminder. */
const JUST_TOLD_MS = 6 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * Shift reminders: from 5pm the day before each published shift (shop time), the person on it
 * hears "Shift tomorrow: 9:30am–1:30pm at Blackwood", and to confirm it if they haven't. A shift
 * that missed its reminder (the worker was down, say) is reminded on the day instead. Skipped,
 * and not reminded later: people told about the shift in the last six hours, and people who've
 * turned reminders off. Each assignment is reminded once; moving the shift clears that.
 */
export async function remindUpcomingShifts(
  deps: { db: DbOrTx; notifyQueue: NotifyQueue },
  now = new Date(),
): Promise<number> {
  const rows = await deps.db
    .select({
      assignmentId: shiftAssignments.id,
      userId: shiftAssignments.userId,
      assignedAt: shiftAssignments.createdAt,
      acknowledgedAt: shiftAssignments.acknowledgedAt,
      wantsReminders: users.shiftReminders,
      shiftId: shifts.id,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
      publishedAt: shifts.publishedAt,
      rosterName: rosters.name,
      shopName: shops.name,
      timezone: shops.timezone,
    })
    .from(shiftAssignments)
    .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
    .innerJoin(rosters, eq(rosters.id, shifts.rosterId))
    .leftJoin(shops, eq(shops.id, sql`coalesce(${shifts.shopId}, ${rosters.shopId})`))
    .innerJoin(users, eq(users.id, shiftAssignments.userId))
    .where(
      and(
        eq(shiftAssignments.status, 'active'),
        isNull(shiftAssignments.remindedAt),
        eq(shifts.status, 'published'),
        gt(shifts.startsAt, now),
        lt(shifts.startsAt, new Date(now.getTime() + 48 * HOUR_MS)),
      ),
    );

  const due = rows.filter((r) => {
    const tz = tzOr(r.timezone);
    const local = utcToZoned(now, tz);
    const day = utcToZoned(r.startsAt, tz).date;
    return day === local.date || (day === addDays(local.date, 1) && local.time >= REMIND_FROM);
  });
  if (due.length === 0) return 0;

  // Claim them first, so a second worker (or a slow run) never reminds twice.
  const claimed = new Set(
    (
      await deps.db
        .update(shiftAssignments)
        .set({ remindedAt: now })
        .where(
          and(
            inArray(
              shiftAssignments.id,
              due.map((r) => r.assignmentId),
            ),
            isNull(shiftAssignments.remindedAt),
          ),
        )
        .returning({ id: shiftAssignments.id })
    ).map((r) => r.id),
  );

  let sent = 0;
  for (const r of due) {
    if (!claimed.has(r.assignmentId) || !r.wantsReminders) continue;
    const told = Math.max(r.assignedAt.getTime(), r.publishedAt?.getTime() ?? 0);
    if (now.getTime() - told < JUST_TOLD_MS) continue;
    const tz = tzOr(r.timezone);
    const start = utcToZoned(r.startsAt, tz);
    const end = utcToZoned(r.endsAt, tz);
    const place =
      r.shopName && r.shopName !== r.rosterName
        ? `${r.rosterName}, ${r.shopName}`
        : (r.shopName ?? r.rosterName);
    await notifyUsers(deps, [r.userId], {
      type: 'shift.reminder',
      title: start.date === utcToZoned(now, tz).date ? 'Shift today' : 'Shift tomorrow',
      body: `${timeRangeLabel(start.time, end.time)} at ${place}.${r.acknowledgedAt ? '' : ' Please confirm it in My shifts.'}`,
      data: { shiftId: r.shiftId },
    });
    sent++;
  }
  return sent;
}
