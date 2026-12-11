import {
  type AvailabilityDto,
  type AvailabilityFit,
  type AvailabilityMode,
  addDays,
  availabilitySchema,
  blockOutSchema,
  DATE_RE,
  DEFAULT_TIMEZONE,
  minutesOf,
  timeRangeLabel,
  todayIn,
  WEEKDAY_NAMES,
  WEEKDAYS,
  type Weekday,
  weekdayOf,
} from '@lemonfizz/shared';
import { and, asc, eq, gte, inArray } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import type { DbOrTx } from '../db/client';
import { availabilityExceptions, availabilityProfiles, availabilityWeekly, users } from '../db/schema';
import { badRequest, forbidden, notFound, parse } from '../lib/errors';
import { newId } from '../lib/ids';

export interface DayAvailability {
  mode: AvailabilityMode;
  start: string | null;
  end: string | null;
  /** Where the answer came from. "default" = nothing entered for that day. */
  source: 'weekly' | 'exception' | 'default';
  note: string | null;
}

export interface AvailabilityLookup {
  /** The person's availability on a date. */
  on(userId: string, date: string): DayAvailability;
  /** People who have never saved their availability. */
  missing: Set<string>;
}

const ANY: DayAvailability = { mode: 'any', start: null, end: null, source: 'default', note: null };

/** Loads availability for several people over several dates in three queries. */
export async function loadAvailability(
  db: DbOrTx,
  userIds: string[],
  dates: string[],
): Promise<AvailabilityLookup> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return { on: () => ANY, missing: new Set() };

  const weekly = await db.select().from(availabilityWeekly).where(inArray(availabilityWeekly.userId, ids));
  const exceptions = dates.length
    ? await db
        .select()
        .from(availabilityExceptions)
        .where(
          and(
            inArray(availabilityExceptions.userId, ids),
            inArray(availabilityExceptions.date, [...new Set(dates)]),
          ),
        )
    : [];
  const profiles = await db
    .select({ userId: availabilityProfiles.userId })
    .from(availabilityProfiles)
    .where(inArray(availabilityProfiles.userId, ids));

  const weeklyMap = new Map(weekly.map((w) => [`${w.userId}:${w.weekday}`, w]));
  const exceptionMap = new Map(exceptions.map((e) => [`${e.userId}:${e.date}`, e]));
  const saved = new Set(profiles.map((p) => p.userId));

  return {
    missing: new Set(ids.filter((id) => !saved.has(id))),
    on(userId, date) {
      const ex = exceptionMap.get(`${userId}:${date}`);
      if (ex)
        return { mode: ex.mode, start: ex.startsAt, end: ex.endsAt, source: 'exception', note: ex.note };
      const w = weeklyMap.get(`${userId}:${weekdayOf(date)}`);
      if (w) return { mode: w.mode, start: w.startsAt, end: w.endsAt, source: 'weekly', note: null };
      return ANY;
    },
  };
}

/** Whether a shift from `start` to `end` (local "HH:MM") fits a day's availability. */
export function fitFor(day: DayAvailability, date: string, start: string, end: string) {
  const when = day.source === 'exception' ? 'on that date' : `on ${WEEKDAY_NAMES[weekdayOf(date) - 1]}s`;
  const why = day.note ? ` (${day.note})` : '';
  if (day.mode === 'none') {
    return { fit: 'unavailable' as AvailabilityFit, note: `Not available ${when}${why}` };
  }
  if (day.mode === 'between' && day.start && day.end) {
    const inside = minutesOf(start) >= minutesOf(day.start) && minutesOf(end) <= minutesOf(day.end);
    if (!inside) {
      return {
        fit: 'outside_window' as AvailabilityFit,
        note: `Only available ${timeRangeLabel(day.start, day.end)} ${when}${why}`,
      };
    }
  }
  return { fit: 'available' as AvailabilityFit, note: null };
}

export async function getAvailability(db: DbOrTx, userId: string): Promise<AvailabilityDto> {
  const today = todayIn(DEFAULT_TIMEZONE);
  const weekly = await db.select().from(availabilityWeekly).where(eq(availabilityWeekly.userId, userId));
  const exceptions = await db
    .select()
    .from(availabilityExceptions)
    .where(and(eq(availabilityExceptions.userId, userId), gte(availabilityExceptions.date, today)))
    .orderBy(asc(availabilityExceptions.date));
  const [profile] = await db
    .select()
    .from(availabilityProfiles)
    .where(eq(availabilityProfiles.userId, userId))
    .limit(1);
  return {
    userId,
    weekly: WEEKDAYS.map((weekday) => {
      const w = weekly.find((r) => r.weekday === weekday);
      return w
        ? { weekday, mode: w.mode, start: w.startsAt, end: w.endsAt }
        : { weekday, mode: 'any' as const, start: null, end: null };
    }),
    exceptions: exceptions.map((e) => ({
      id: e.id,
      date: e.date,
      mode: e.mode,
      start: e.startsAt,
      end: e.endsAt,
      note: e.note,
    })),
    note: profile?.note ?? null,
    updatedAt: profile?.updatedAt.toISOString() ?? null,
  };
}

const userParams = z.object({ userId: z.uuid() });

export function availabilityRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/me/availability', async (req) => getAvailability(ctx.db, requireActor(req).id));

  /**
   * Replaces the person's weekly pattern and their upcoming date exceptions. Past exceptions are
   * kept as history. Availability is entered once and every roster reads it.
   */
  app.put('/me/availability', async (req) => {
    const actor = requireActor(req);
    const input = parse(availabilitySchema, req.body);
    const today = todayIn(DEFAULT_TIMEZONE);
    const keepWindow = (mode: AvailabilityMode, start: string | null, end: string | null) =>
      mode === 'between' ? { startsAt: start, endsAt: end } : { startsAt: null, endsAt: null };

    await ctx.db.transaction(async (tx) => {
      await tx.delete(availabilityWeekly).where(eq(availabilityWeekly.userId, actor.id));
      const weekly = input.weekly.filter((d) => d.mode !== 'any');
      if (weekly.length) {
        await tx.insert(availabilityWeekly).values(
          weekly.map((d) => ({
            userId: actor.id,
            weekday: d.weekday as Weekday,
            mode: d.mode,
            ...keepWindow(d.mode, d.start, d.end),
          })),
        );
      }
      await tx
        .delete(availabilityExceptions)
        .where(and(eq(availabilityExceptions.userId, actor.id), gte(availabilityExceptions.date, today)));
      const upcoming = input.exceptions.filter((e) => e.date >= today);
      if (upcoming.length) {
        await tx.insert(availabilityExceptions).values(
          upcoming.map((e) => ({
            id: newId(),
            userId: actor.id,
            date: e.date,
            mode: e.mode,
            note: e.note,
            ...keepWindow(e.mode, e.start, e.end),
          })),
        );
      }
      await tx
        .insert(availabilityProfiles)
        .values({ userId: actor.id, note: input.note, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: availabilityProfiles.userId,
          set: { note: input.note, updatedAt: new Date() },
        });
    });
    return getAvailability(ctx.db, actor.id);
  });

  /**
   * Marks whole days as unavailable, keeping everything else: what Fizz's "block out these dates"
   * does once the person confirms. Days already in the past are left alone.
   */
  app.post('/me/availability/block-out', async (req) => {
    const actor = requireActor(req);
    const input = parse(blockOutSchema, req.body);
    const today = todayIn(DEFAULT_TIMEZONE);
    const dates = [...new Set(input.dates)].filter(
      (d) => DATE_RE.test(d) && d >= today && d <= addDays(today, 366),
    );
    if (dates.length === 0) throw badRequest('Choose days from today onwards');
    await ctx.db.transaction(async (tx) => {
      await tx
        .delete(availabilityExceptions)
        .where(and(eq(availabilityExceptions.userId, actor.id), inArray(availabilityExceptions.date, dates)));
      await tx.insert(availabilityExceptions).values(
        dates.map((date) => ({
          id: newId(),
          userId: actor.id,
          date,
          mode: 'none' as const,
          note: input.note,
          startsAt: null,
          endsAt: null,
        })),
      );
      await tx
        .insert(availabilityProfiles)
        .values({ userId: actor.id, updatedAt: new Date() })
        .onConflictDoUpdate({ target: availabilityProfiles.userId, set: { updatedAt: new Date() } });
    });
    return getAvailability(ctx.db, actor.id);
  });

  /** Admins who can see rosters can see anyone's availability. */
  app.get('/people/:userId/availability', async (req) => {
    const actor = requireActor(req);
    const { userId } = parse(userParams, req.params);
    const allowed =
      userId === actor.id ||
      actor.scopeOf('roster.view') !== 'none' ||
      actor.scopeOf('roster.manage') !== 'none';
    if (!allowed) throw forbidden();
    const [person] = await ctx.db.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1);
    if (!person) throw notFound('Person not found');
    return getAvailability(ctx.db, userId);
  });
}
