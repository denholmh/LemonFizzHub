import {
  addDays,
  dateRange,
  describeRule,
  type generateSchema,
  minutesOf,
  type RosterRunDto,
  RULE_LIMITS,
  type RunBusinessDto,
  type RunFlag,
  type ShiftDto,
  startOfWeek,
  timeOf,
  todayIn,
  utcToZoned,
  weekdayOf,
} from '@lemonfizz/shared';
import { and, asc, desc, eq, gt, gte, inArray, lt, lte, ne, notInArray } from 'drizzle-orm';
import type { PgInsertValue } from 'drizzle-orm/pg-core';
import type { z } from 'zod';
import type { Actor } from '../access/actor';
import type { AppContext } from '../context';
import {
  blocks,
  businesses,
  businessMembers,
  businessShops,
  hourCommitments,
  openingHourOverrides,
  openingHours,
  rosterRuns,
  shiftAssignments,
  shifts,
  shops,
  users,
} from '../db/schema';
import { badRequest, conflict, HttpError, notFound } from '../lib/errors';
import { newId } from '../lib/ids';
import type { RosterRow } from './access';
import { rosterReach } from './access';
import { loadAvailability } from './availability';
import { EXCLUSION_VIOLATION, logChange, openingOn, pgCode, rangeBounds, shiftInstants } from './common';
import type { EngineProblem, EngineProgress } from './engine';
import { creditedMinutes } from './hours';
import { rulesFor } from './rules';
import { listShifts, rangeSql } from './shifts';

type GenerateInput = z.output<typeof generateSchema>;
type Summary = Omit<RosterRunDto, 'id' | 'rosterId' | 'from' | 'to' | 'createdBy' | 'createdAt'>;

const DAY = 24 * 60;
/** The longest gap a rule can ask for between shifts (RULE_LIMITS.rest_days). */
const MAX_REST_DAYS = RULE_LIMITS.rest_days[1];
/**
 * Under its share by more than this, a business is flagged. Shifts come in whole lengths, so
 * anything under half the shortest shift is just rounding.
 */
const shortBy = (target: number, shortestShift: number) => Math.max(60, shortestShift / 2, target * 0.1);

/** Someone stopped the draft before the engine found one: nothing changes. */
export class DraftStopped extends Error {
  constructor() {
    super('The draft was stopped before it found anything. Nothing was changed.');
  }
}

/** How a draft made in the background reports where it's got to. */
export interface DraftHooks {
  /** The id to save the run under; the engine can be stopped by it. */
  runId?: string;
  /** Everything's gathered and the engine is about to start. Throwing here stops the draft. */
  ready?: (info: { neededMinutes: number; limitSeconds: number }) => Promise<void> | void;
  /** The engine is busy with other drafts; this one waits its turn. */
  waiting?: () => void;
  progress?: (progress: EngineProgress) => void;
  /** The engine has finished; the draft is being saved. */
  saving?: () => void;
}

/**
 * Drafts a shop roster for a date range with the rostering engine.
 *
 * Published shifts and locked drafts stay as they are; every other draft in the range is
 * replaced. Each business's share of the hours comes from its block: hours needed ÷ hours
 * required × its required hours, less what it already has, spread over the block's remaining
 * unrostered days. Nothing is published: the admin reviews the draft.
 */
export async function generateDraft(
  ctx: AppContext,
  actor: Actor,
  roster: RosterRow,
  input: GenerateInput,
  hooks: DraftHooks = {},
): Promise<RosterRunDto> {
  const { db } = ctx;
  const shopId = roster.shopId;
  if (roster.kind !== 'shop' || !shopId) {
    throw badRequest('Automatic drafts work on shop rosters, which follow opening hours');
  }
  const [shop] = await db.select().from(shops).where(eq(shops.id, shopId)).limit(1);
  if (!shop) throw notFound('Shop not found');
  const tz = shop.timezone;
  const today = todayIn(tz);
  if (input.from < today) {
    throw badRequest('Choose dates from today onwards. Past shifts are left as they are.');
  }
  const days = dateRange(input.from, input.to);

  // ─── Opening hours and blocks ───────────────────────────────────────────
  const blockRows = await db
    .select()
    .from(blocks)
    .where(and(eq(blocks.shopId, shopId), lte(blocks.startsOn, input.to), gte(blocks.endsOn, input.from)))
    .orderBy(asc(blocks.startsOn));
  const horizon = [input.to, ...blockRows.map((b) => b.endsOn)].sort().at(-1) ?? input.to;
  const earliest = [input.from, ...blockRows.map((b) => b.startsOn)].sort()[0] ?? input.from;
  const weekly = await db.select().from(openingHours).where(eq(openingHours.shopId, shopId));
  const overrides = await db
    .select()
    .from(openingHourOverrides)
    .where(
      and(
        eq(openingHourOverrides.shopId, shopId),
        gte(openingHourOverrides.date, earliest),
        lte(openingHourOverrides.date, horizon),
      ),
    );
  const opening = (date: string) => openingOn(weekly, overrides, date);
  /** Staffed minutes a day needs. */
  const demand = (date: string) => {
    const o = opening(date);
    return o ? Math.max(0, minutesOf(o.closesAt) - minutesOf(o.opensAt)) * o.staff : 0;
  };

  // ─── The roster's shifts: what's replaced and what stays ───────────────
  const from = rangeBounds(today, horizon, tz);
  const upcoming = await listShifts(
    db,
    and(
      eq(shifts.rosterId, roster.id),
      ne(shifts.status, 'cancelled'),
      gte(shifts.startsAt, from.from),
      lt(shifts.startsAt, from.to),
    ),
  );
  const replaceable = (s: ShiftDto) => s.status === 'draft' && !s.locked;
  const inRange = upcoming.filter((s) => s.date >= input.from && s.date <= input.to);
  const replace = inRange.filter(replaceable);
  const kept = inRange.filter((s) => !replaceable(s));
  const replaceIds = new Set(replace.map((s) => s.id));
  /** Minutes already staffed on a day by shifts that stay. */
  const staffed = new Map<string, number>();
  for (const s of upcoming) {
    if (replaceIds.has(s.id)) continue;
    staffed.set(s.date, (staffed.get(s.date) ?? 0) + s.minutes);
  }
  const unstaffed = (date: string) => Math.max(0, demand(date) - (staffed.get(date) ?? 0));

  // ─── People who can work here, and whose hours they count towards ─────
  const everyone = await db.select({ id: users.id }).from(users).where(ne(users.status, 'disabled'));
  const peopleIds = [
    ...(await rosterReach(
      db,
      roster,
      everyone.map((u) => u.id),
    )),
  ];
  const memberships = peopleIds.length
    ? await db
        .select({ userId: businessMembers.userId, businessId: businesses.id })
        .from(businessMembers)
        .innerJoin(businesses, eq(businesses.id, businessMembers.businessId))
        .where(
          and(
            inArray(businessMembers.userId, peopleIds),
            notInArray(businesses.status, ['former', 'inactive']),
          ),
        )
        .orderBy(asc(businesses.name))
    : [];
  const trading = new Set(
    (
      await db
        .select({ businessId: businessShops.businessId })
        .from(businessShops)
        .where(eq(businessShops.shopId, shopId))
    ).map((t) => t.businessId),
  );
  const businessOf = new Map<string, string | null>();
  for (const id of peopleIds) {
    const mine = memberships.filter((m) => m.userId === id);
    businessOf.set(id, (mine.find((m) => trading.has(m.businessId)) ?? mine[0])?.businessId ?? null);
  }

  // ─── Fair shares, per block ─────────────────────────────────────────────
  const target = new Map<string, number>();
  const required = new Map<string, number>();
  const blockTarget = new Map<string, number>();
  const prior = new Map<string, number>();
  let demandRatio: number | null = null;
  for (const block of blockRows) {
    const commitments = await db.select().from(hourCommitments).where(eq(hourCommitments.blockId, block.id));
    const blockDays = dateRange(block.startsOn, block.endsOn);
    const needed = blockDays.reduce((sum, d) => sum + demand(d), 0);
    const totalRequired = commitments.reduce((sum, c) => sum + c.requiredMinutes, 0);
    // Below 1: fewer hours are needed than required, so every share shrinks in proportion.
    // Above 1: the shop needs more than everyone's requirements; the extra is shared the same way.
    const ratio = totalRequired > 0 ? needed / totalRequired : null;
    if (ratio !== null) demandRatio = demandRatio === null ? ratio : Math.min(demandRatio, ratio);

    // Credited so far, less the drafts about to be replaced.
    const credited = await creditedMinutes(db, shopId, block);
    const have = new Map<string, number>();
    for (const [id, m] of credited) have.set(id, m.allocated + m.completed + m.draft);
    for (const s of replace) {
      const a = s.assignee;
      if (!a?.business || a.creditedShop?.id !== shopId) continue;
      if (s.date < block.startsOn || s.date > block.endsOn) continue;
      have.set(a.business.id, (have.get(a.business.id) ?? 0) - s.minutes);
    }

    // This range's slice of what's still to roster in the block.
    const stillToRoster = blockDays.filter((d) => d >= today).reduce((sum, d) => sum + unstaffed(d), 0);
    const here = days.filter((d) => d >= block.startsOn && d <= block.endsOn);
    const slice = stillToRoster > 0 ? here.reduce((sum, d) => sum + unstaffed(d), 0) / stillToRoster : 0;

    for (const c of commitments) {
      const share = (ratio ?? 0) * c.requiredMinutes;
      const already = Math.max(0, have.get(c.businessId) ?? 0);
      add(required, c.businessId, c.requiredMinutes);
      add(blockTarget, c.businessId, share);
      add(prior, c.businessId, already);
      add(target, c.businessId, Math.max(0, share - already) * slice);
    }
    for (const [id, minutes] of have)
      if (!commitments.some((c) => c.businessId === id)) add(prior, id, minutes);
  }

  // Shares come from block-wide figures; make them add up to exactly what these dates need.
  const rangeNeed = days.reduce((sum, d) => sum + unstaffed(d), 0);
  const shareTotal = [...target.values()].reduce((sum, v) => sum + v, 0);
  if (shareTotal > 0) for (const [id, v] of target) target.set(id, (v * rangeNeed) / shareTotal);

  // ─── Who's free when ────────────────────────────────────────────────────
  const engineDays = days.flatMap((date) => {
    const o = opening(date);
    if (!o || o.staff <= 0) return [];
    return [
      {
        date,
        opens: minutesOf(o.opensAt),
        closes: minutesOf(o.closesAt),
        staff: o.staff,
        kept: kept.filter((s) => s.date === date).map((s) => ({ start: minutesOf(s.start), end: endOf(s) })),
      },
    ];
  });
  if (engineDays.length === 0) throw badRequest(`${shop.name} is closed on all of those dates`);

  const range = rangeBounds(input.from, input.to, tz);
  // Look a little either side, for weekly limits and clear days between shifts.
  const lookFrom = [addDays(input.from, -MAX_REST_DAYS), startOfWeek(input.from)].sort()[0] ?? input.from;
  const lookTo =
    [addDays(input.to, MAX_REST_DAYS), addDays(startOfWeek(input.to), 6)].sort().at(-1) ?? input.to;
  const around = rangeBounds(lookFrom, lookTo, tz);
  const fixed = peopleIds.length
    ? await db
        .select({
          userId: shiftAssignments.userId,
          shiftId: shifts.id,
          startsAt: shifts.startsAt,
          endsAt: shifts.endsAt,
        })
        .from(shiftAssignments)
        .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
        .where(
          and(
            eq(shiftAssignments.status, 'active'),
            ne(shifts.status, 'cancelled'),
            inArray(shiftAssignments.userId, peopleIds),
            lt(shifts.startsAt, around.to),
            gt(shifts.endsAt, around.from),
          ),
        )
    : [];
  /** Times already taken per person and date; dates with a shift; each week's shifts and minutes. */
  const busy = new Map<string, [number, number][]>();
  const busyDates = new Map<string, Set<string>>();
  const booked = new Map<string, { shifts: number; minutes: number }>();
  for (const f of fixed) {
    if (replaceIds.has(f.shiftId)) continue;
    const start = utcToZoned(f.startsAt, tz);
    const end = utcToZoned(f.endsAt, tz);
    const key = `${f.userId}:${start.date}`;
    const list = busy.get(key) ?? [];
    list.push([minutesOf(start.time), end.date === start.date ? minutesOf(end.time) : DAY]);
    busy.set(key, list);
    const dates = busyDates.get(f.userId) ?? new Set<string>();
    dates.add(start.date);
    busyDates.set(f.userId, dates);
    const weekKey = `${f.userId}:${startOfWeek(start.date)}`;
    const week = booked.get(weekKey) ?? { shifts: 0, minutes: 0 };
    week.shifts += 1;
    week.minutes += Math.round((f.endsAt.getTime() - f.startsAt.getTime()) / 60_000);
    booked.set(weekKey, week);
  }
  const personRules = await rulesFor(
    db,
    shopId,
    peopleIds.map((id) => ({ id, businessId: businessOf.get(id) ?? null })),
  );
  const weeks = [...new Set(engineDays.map((d) => startOfWeek(d.date)))];

  const availability = await loadAvailability(db, peopleIds, days);
  const people: EngineProblem['people'] = peopleIds.map((id) => {
    const rules = personRules.get(id) ?? {};
    const personDays: EngineProblem['people'][number]['days'] = {};
    for (const d of engineDays) {
      const a = availability.on(id, d.date);
      if (a.mode === 'none') continue;
      const [from, to] =
        a.mode === 'between' && a.start && a.end ? [minutesOf(a.start), minutesOf(a.end)] : [0, DAY];
      // Rules narrow availability: start no earlier, finish no later.
      const window: [number, number] = [
        Math.max(from, rules.earliestStart ?? 0),
        Math.min(to, rules.latestFinish ?? DAY),
      ];
      if (window[1] <= window[0]) continue;
      const theirs = busy.get(`${id}:${d.date}`) ?? [];
      personDays[d.date] = { windows: [window], busy: theirs, booked: theirs.length };
    }
    const person: EngineProblem['people'][number] = {
      id,
      business: businessOf.get(id) ?? null,
      days: personDays,
    };
    if (rules.maxShift !== undefined) person.maxShiftMinutes = rules.maxShift;
    if (rules.minShift !== undefined) person.minShiftMinutes = rules.minShift;
    if (rules.restDays) {
      person.restDays = rules.restDays;
      person.busyDates = [...(busyDates.get(id) ?? [])];
    }
    // Preferences: kept when possible.
    const dates = engineDays.map((d) => d.date);
    if (rules.avoidDays?.length) {
      person.avoidDates = dates.filter((d) => rules.avoidDays?.includes(weekdayOf(d)));
    }
    if (rules.preferDays?.length) {
      person.preferDates = dates.filter((d) => rules.preferDays?.includes(weekdayOf(d)));
    }
    if (rules.softStart !== undefined) person.softStart = rules.softStart;
    if (rules.softFinish !== undefined) person.softFinish = rules.softFinish;
    if (
      rules.maxShiftsPerWeek !== undefined ||
      rules.maxMinutesPerWeek !== undefined ||
      rules.preferMinutesPerWeek !== undefined
    ) {
      person.weeks = weeks.map((week) => {
        const already = booked.get(`${id}:${week}`) ?? { shifts: 0, minutes: 0 };
        const dates = engineDays.filter((d) => startOfWeek(d.date) === week).map((d) => d.date);
        // Calendar days of this week being drafted, open or not.
        const drafted = Array.from({ length: 7 }, (_, i) => addDays(week, i)).filter(
          (d) => d >= input.from && d <= input.to,
        ).length;
        return {
          dates,
          // The hours they'd like, less what they already have that week; for a part of a week,
          // no more than that part's share, so one drafted day doesn't take the whole week's.
          ...(rules.preferMinutesPerWeek !== undefined && {
            preferMinutes: Math.max(
              0,
              Math.min(
                rules.preferMinutesPerWeek - already.minutes,
                Math.round((rules.preferMinutesPerWeek * drafted) / 7),
              ),
            ),
          }),
          ...(rules.maxShiftsPerWeek !== undefined && {
            maxShifts: Math.max(0, rules.maxShiftsPerWeek - already.shifts),
          }),
          ...(rules.maxMinutesPerWeek !== undefined && {
            maxMinutes: Math.max(0, rules.maxMinutesPerWeek - already.minutes),
          }),
        };
      });
    }
    return person;
  });

  const businessIds = new Set([
    ...target.keys(),
    ...[...businessOf.values()].filter((b): b is string => !!b),
  ]);
  const problem: EngineProblem = {
    days: engineDays,
    people,
    businesses: [...businessIds].map((id) => ({
      id,
      targetMinutes: Math.round(target.get(id) ?? 0),
      requiredMinutes: required.get(id) ?? 0,
    })),
    stepMinutes: 30,
    minShiftMinutes: input.minShiftMinutes,
    maxShiftMinutes: input.maxShiftMinutes,
    maxShiftsPerDay: 1,
    timeLimitSeconds: Math.min(30, 5 + engineDays.length),
  };
  // Drafting these dates again: keep the last draft where nothing needs to change.
  const previous = replace.flatMap((s) =>
    s.assignee
      ? [{ person: s.assignee.user.id, date: s.date, start: minutesOf(s.start), end: endOf(s) }]
      : [],
  );
  if (previous.length) problem.previous = previous;

  const neededMinutes = engineDays.reduce((sum, d) => sum + (d.closes - d.opens) * d.staff, 0);
  await hooks.ready?.({ neededMinutes, limitSeconds: problem.timeLimitSeconds });

  const result = await ctx.engine.solve(problem, {
    runId: hooks.runId,
    onProgress: hooks.progress,
    onWaiting: hooks.waiting,
  });
  if (result.status === 'failed') {
    if (result.stopped) throw new DraftStopped();
    throw new HttpError(
      503,
      'engine_timeout',
      "The engine couldn't finish a draft in the time allowed. Try fewer days at a time.",
    );
  }

  hooks.saving?.();

  // ─── The new drafts ─────────────────────────────────────────────────────
  type ShiftInsert = typeof shifts.$inferInsert;
  type AssignmentInsert = PgInsertValue<typeof shiftAssignments>;
  const newShifts: ShiftInsert[] = [];
  const newAssignments: AssignmentInsert[] = [];
  const draftShift = (date: string, start: number, end: number): ShiftInsert => {
    const { startsAt, endsAt } = shiftInstants(date, timeOf(start), timeOf(end), tz);
    return { id: newId(), rosterId: roster.id, shopId, startsAt, endsAt, createdBy: actor.id };
  };
  for (const a of result.assignments) {
    const row = draftShift(a.date, a.start, a.end);
    newShifts.push(row);
    newAssignments.push({
      id: newId(),
      shiftId: row.id,
      userId: a.person,
      businessId: businessOf.get(a.person) ?? null,
      creditedShopId: shopId,
      source: 'allocated',
      during: rangeSql(row.startsAt, row.endsAt),
      createdBy: actor.id,
    });
  }
  // Leave empty drafts where nobody could work, so the gaps show on the roster.
  let empty = 0;
  for (const g of result.gaps) {
    for (const [start, end] of splitGap(g.start, g.end, input.maxShiftMinutes)) {
      for (let i = 0; i < g.missing; i++) {
        newShifts.push(draftShift(g.date, start, end));
        empty++;
      }
    }
  }

  // ─── Preferences the draft couldn't keep ────────────────────────────────
  const missed: { personId: string; date: string; start: number; end: number; preference: string }[] = [];
  for (const a of result.assignments) {
    const rules = personRules.get(a.person);
    if (!rules) continue;
    const day = weekdayOf(a.date);
    const words: string[] = [];
    if (rules.avoidDays?.includes(day)) words.push(describeRule('avoid_day', day));
    if (rules.softStart !== undefined && a.start < rules.softStart) {
      words.push(describeRule('avoid_start_before', rules.softStart));
    }
    if (rules.softFinish !== undefined && a.end > rules.softFinish) {
      words.push(describeRule('avoid_finish_after', rules.softFinish));
    }
    for (const preference of words)
      missed.push({ personId: a.person, date: a.date, start: a.start, end: a.end, preference });
  }
  const missedNames = missed.length
    ? new Map(
        (
          await db
            .select({ id: users.id, name: users.name })
            .from(users)
            .where(inArray(users.id, [...new Set(missed.map((m) => m.personId))]))
        ).map((u) => [u.id, u.name]),
      )
    : new Map<string, string>();

  // ─── Summary ────────────────────────────────────────────────────────────
  const assignedBy = new Map(result.businesses.map((b) => [b.id, b]));
  const names = businessIds.size
    ? await db
        .select({ id: businesses.id, name: businesses.name })
        .from(businesses)
        .where(inArray(businesses.id, [...businessIds]))
    : [];
  const gapMinutes = result.gaps.reduce((sum, g) => sum + (g.end - g.start) * g.missing, 0);
  const summary: Summary = {
    explanation: null,
    status: result.status,
    ...(result.stopped && { stoppedEarly: true }),
    seconds: result.seconds,
    minShiftMinutes: input.minShiftMinutes,
    maxShiftMinutes: input.maxShiftMinutes,
    filled: result.assignments.length,
    empty,
    replaced: replace.length,
    kept: kept.length,
    ...(previous.length > 0 && {
      sameAsBefore: {
        shifts: result.assignments.filter((a) =>
          previous.some((p) => p.person === a.person && p.date === a.date),
        ).length,
        of: previous.length,
      },
    }),
    neededMinutes,
    coveredMinutes: Math.max(0, neededMinutes - gapMinutes),
    demandRatio: demandRatio === null ? null : Math.round(demandRatio * 1000) / 1000,
    gaps: result.gaps.map((g) => ({
      date: g.date,
      start: timeOf(g.start),
      end: timeOf(g.end),
      missing: g.missing,
    })),
    preferencesMissed: missed.map((m) => ({
      person: { id: m.personId, name: missedNames.get(m.personId) ?? '' },
      date: m.date,
      start: timeOf(m.start),
      end: timeOf(m.end),
      preference: m.preference,
    })),
    businesses: names
      .map((b): RunBusinessDto => {
        const got = assignedBy.get(b.id);
        const req = required.get(b.id) ?? null;
        const targetMinutes = Math.round(target.get(b.id) ?? 0);
        const assignedMinutes = got?.assignedMinutes ?? 0;
        const capacityMinutes = got?.capacityMinutes ?? 0;
        const flags: RunFlag[] = [];
        if (!req) flags.push('no_target');
        else {
          if (demandRatio !== null && demandRatio < 1) flags.push('low_demand');
          if (assignedMinutes < targetMinutes - shortBy(targetMinutes, input.minShiftMinutes)) {
            flags.push(capacityMinutes < targetMinutes ? 'limited_availability' : 'coverage_tradeoff');
          }
        }
        return {
          business: b,
          requiredMinutes: req,
          blockTargetMinutes: req === null ? null : Math.round(blockTarget.get(b.id) ?? 0),
          priorMinutes: Math.round(prior.get(b.id) ?? 0),
          targetMinutes,
          assignedMinutes,
          capacityMinutes,
          flags,
        };
      })
      .sort(
        (a, b) =>
          Number(a.requiredMinutes === null) - Number(b.requiredMinutes === null) ||
          a.business.name.localeCompare(b.business.name),
      ),
  };

  // ─── Write it ───────────────────────────────────────────────────────────
  const runId = hooks.runId ?? newId();
  try {
    await db.transaction(async (tx) => {
      // Someone may have edited the roster while the engine worked.
      const now = await tx
        .select({ id: shifts.id })
        .from(shifts)
        .where(
          and(
            eq(shifts.rosterId, roster.id),
            eq(shifts.status, 'draft'),
            eq(shifts.locked, false),
            gte(shifts.startsAt, range.from),
            lt(shifts.startsAt, range.to),
          ),
        );
      if (now.length !== replaceIds.size || now.some((s) => !replaceIds.has(s.id))) {
        throw conflict('The roster changed while the draft was being made. Please try again.');
      }
      if (replaceIds.size) await tx.delete(shifts).where(inArray(shifts.id, [...replaceIds]));
      if (newShifts.length) await tx.insert(shifts).values(newShifts);
      if (newAssignments.length) await tx.insert(shiftAssignments).values(newAssignments);
      await tx.insert(rosterRuns).values({
        id: runId,
        rosterId: roster.id,
        from: input.from,
        to: input.to,
        summary: summary as unknown as Record<string, unknown>,
        createdBy: actor.id,
      });
      await logChange(tx, {
        rosterId: roster.id,
        actorId: actor.id,
        action: 'generated',
        detail: { runId, from: input.from, to: input.to, filled: summary.filled, replaced: summary.replaced },
      });
    });
  } catch (err) {
    if (pgCode(err) === EXCLUSION_VIOLATION) {
      throw conflict('Someone was booked elsewhere while the draft was being made. Please try again.');
    }
    throw err;
  }

  return {
    id: runId,
    rosterId: roster.id,
    from: input.from,
    to: input.to,
    ...summary,
    createdBy: { id: actor.id, name: actor.name },
    createdAt: new Date().toISOString(),
  };
}

/** Recent drafts for a roster, newest first; or the one with `runId`. */
export async function listRuns(
  ctx: AppContext,
  rosterId: string,
  { limit = 10, runId }: { limit?: number; runId?: string } = {},
): Promise<RosterRunDto[]> {
  const rows = await ctx.db
    .select({ run: rosterRuns, userName: users.name })
    .from(rosterRuns)
    .leftJoin(users, eq(users.id, rosterRuns.createdBy))
    .where(and(eq(rosterRuns.rosterId, rosterId), runId ? eq(rosterRuns.id, runId) : undefined))
    .orderBy(desc(rosterRuns.createdAt))
    .limit(limit);
  return rows.map(({ run, userName }) => ({
    id: run.id,
    rosterId: run.rosterId,
    from: run.from,
    to: run.to,
    ...(run.summary as unknown as Summary),
    explanation: (run.summary as { explanation?: string | null }).explanation ?? null,
    createdBy: run.createdBy && userName ? { id: run.createdBy, name: userName } : null,
    createdAt: run.createdAt.toISOString(),
  }));
}

function add(map: Map<string, number>, key: string, value: number) {
  map.set(key, (map.get(key) ?? 0) + value);
}

/** A shift's end in minutes, counting a shift that runs past midnight as ending at midnight. */
function endOf(s: Pick<ShiftDto, 'start' | 'end'>) {
  const end = minutesOf(s.end);
  return end > minutesOf(s.start) ? end : DAY;
}

/** Cuts an uncovered stretch into shifts no longer than `max`, on half hours where it can. */
export function splitGap(start: number, end: number, max: number): [number, number][] {
  const count = Math.max(1, Math.ceil((end - start) / max));
  const marks = [start];
  for (let i = 1; i < count; i++) {
    const at = start + Math.round(((end - start) * i) / count / 30) * 30;
    marks.push(Math.min(end, Math.max(marks[marks.length - 1] ?? start, at)));
  }
  marks.push(end);
  const out: [number, number][] = [];
  for (let i = 0; i < marks.length - 1; i++) {
    const a = marks[i] ?? start;
    const b = marks[i + 1] ?? end;
    if (b > a) out.push([a, b]);
  }
  return out;
}
