import {
  type AssignmentSource,
  addDays,
  type CandidateDto,
  dayLabel,
  daysBetween,
  describeRule,
  minutesOf,
  RULE_LIMITS,
  type RuleKind,
  type ShiftDto,
  type ShiftWarning,
  startOfWeek,
  timeRangeLabel,
  utcToZoned,
  weekdayOf,
} from '@lemonfizz/shared';
import { and, asc, eq, gte, inArray, lt, ne, type SQL, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { Actor } from '../access/actor';
import type { AppContext } from '../context';
import type { DbOrTx } from '../db/client';
import {
  businesses,
  businessMembers,
  businessShops,
  rosterRules,
  rosters,
  shiftAssignments,
  shifts,
  shops,
  users,
} from '../db/schema';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { newId } from '../lib/ids';
import { governingShop, type RosterRow, rosterReach } from './access';
import { fitFor, loadAvailability } from './availability';
import {
  availabilityConflict,
  clashError,
  EXCLUSION_VIOLATION,
  logChange,
  notifyUsers,
  pgCode,
  rangeBounds,
  tzOr,
  UNIQUE_VIOLATION,
  usersWithPermission,
} from './common';
import { combineRules } from './rules';

const creditedShops = alias(shops, 'credited_shops');

export function selectShifts(db: DbOrTx, where: SQL | undefined) {
  return db
    .select({
      shift: shifts,
      rosterName: rosters.name,
      shopName: shops.name,
      shopTimezone: shops.timezone,
      assignment: shiftAssignments,
      userName: users.name,
      businessName: businesses.name,
      creditedShopName: creditedShops.name,
    })
    .from(shifts)
    .innerJoin(rosters, eq(rosters.id, shifts.rosterId))
    .leftJoin(shops, eq(shops.id, shifts.shopId))
    .leftJoin(
      shiftAssignments,
      and(eq(shiftAssignments.shiftId, shifts.id), eq(shiftAssignments.status, 'active')),
    )
    .leftJoin(users, eq(users.id, shiftAssignments.userId))
    .leftJoin(businesses, eq(businesses.id, shiftAssignments.businessId))
    .leftJoin(creditedShops, eq(creditedShops.id, shiftAssignments.creditedShopId))
    .where(where)
    .orderBy(asc(shifts.startsAt), asc(shifts.id));
}

export type ShiftRow = Awaited<ReturnType<typeof selectShifts>>[number];

export function toShiftDto(row: ShiftRow): ShiftDto {
  const { shift, assignment: a } = row;
  const timezone = tzOr(row.shopTimezone);
  const start = utcToZoned(shift.startsAt, timezone);
  const end = utcToZoned(shift.endsAt, timezone);
  return {
    id: shift.id,
    roster: { id: shift.rosterId, name: row.rosterName },
    shop: shift.shopId ? { id: shift.shopId, name: row.shopName ?? '' } : null,
    timezone,
    startsAt: shift.startsAt.toISOString(),
    endsAt: shift.endsAt.toISOString(),
    date: start.date,
    start: start.time,
    end: end.time,
    minutes: Math.round((shift.endsAt.getTime() - shift.startsAt.getTime()) / 60_000),
    status: shift.status,
    open: shift.open,
    locked: shift.locked,
    notes: shift.notes,
    assignee: a
      ? {
          assignmentId: a.id,
          user: { id: a.userId, name: row.userName ?? '' },
          business: a.businessId ? { id: a.businessId, name: row.businessName ?? '' } : null,
          creditedShop: a.creditedShopId ? { id: a.creditedShopId, name: row.creditedShopName ?? '' } : null,
          creditNote: a.creditNote,
          source: a.source,
          acknowledgedAt: a.acknowledgedAt?.toISOString() ?? null,
        }
      : null,
  };
}

/** "Sat 14 Dec, 9am–1pm at Blackwood" */
export function shiftLabel(s: Pick<ShiftDto, 'date' | 'start' | 'end' | 'shop' | 'roster'>): string {
  return `${dayLabel(s.date)}, ${timeRangeLabel(s.start, s.end)} at ${s.shop?.name ?? s.roster.name}`;
}

/** Adds availability and roster-rule warnings for each assigned shift (admin views). */
export async function withWarnings(db: DbOrTx, dtos: ShiftDto[]): Promise<ShiftDto[]> {
  const assigned = dtos.filter((d) => d.assignee);
  const lookup = await loadAvailability(
    db,
    assigned.map((d) => d.assignee?.user.id ?? ''),
    assigned.map((d) => d.date),
  );
  const broken = await ruleBreaches(db, assigned);
  return dtos.map((d) => {
    if (!d.assignee) return { ...d, warnings: [] };
    const { fit, note } = fitFor(lookup.on(d.assignee.user.id, d.date), d.date, d.start, d.end);
    const warnings: ShiftWarning[] =
      fit === 'available'
        ? []
        : [{ kind: fit === 'unavailable' ? 'unavailable' : 'outside_window', message: note ?? '' }];
    const found = broken.get(d.id);
    if (found?.rules.length) {
      warnings.push({
        kind: 'rule',
        message: `Breaks ${d.assignee.user.name}'s rule${found.rules.length === 1 ? '' : 's'}: ${found.rules.join('; ')}`,
      });
    }
    if (found?.preferences.length) {
      warnings.push({
        kind: 'preference',
        message: `${d.assignee.user.name.split(' ')[0]} ${found.preferences.join('; ')}`,
      });
    }
    return { ...d, warnings };
  });
}

/** Rules a placement breaks (in words), and preferences it goes against. */
export interface Breaches {
  rules: string[];
  preferences: string[];
}

/** Someone on a shift: as rostered, or as proposed. */
export interface Placement {
  shift: ShiftDto;
  userId: string;
  businessId: string | null;
}

/** Which roster rules each assigned shift breaks, by shift id (only those that break any). */
async function ruleBreaches(db: DbOrTx, assigned: ShiftDto[]): Promise<Map<string, Breaches>> {
  const placements = assigned.flatMap((d) =>
    d.assignee ? [{ shift: d, userId: d.assignee.user.id, businessId: d.assignee.business?.id ?? null }] : [],
  );
  const found = await breachesFor(db, placements);
  const out = new Map<string, Breaches>();
  placements.forEach((p, i) => {
    const b = found[i];
    if (b && (b.rules.length || b.preferences.length)) out.set(p.shift.id, b);
  });
  return out;
}

/**
 * Which roster rules each placement breaks, counting the person's other shifts that week and
 * nearby, at any shop (in the same order as given). The engine never breaks them; by hand it
 * takes Override allocations, and vendors can't claim a shift that would.
 */
export async function breachesFor(db: DbOrTx, placements: Placement[]): Promise<Breaches[]> {
  const none = (): Breaches => ({ rules: [], preferences: [] });
  if (placements.length === 0) return [];
  const rows = await db.select().from(rosterRules);
  if (rows.length === 0) return placements.map(none);

  const dates = placements.map((p) => p.shift.date).sort();
  const first = dates[0] ?? '';
  const last = dates.at(-1) ?? first;
  const rest = RULE_LIMITS.rest_days[1];
  const from = [startOfWeek(first), addDays(first, -rest)].sort()[0] ?? first;
  const to = [addDays(startOfWeek(last), 6), addDays(last, rest)].sort().at(-1) ?? last;
  const bounds = rangeBounds(from, to, tzOr(null));
  const userIds = [...new Set(placements.map((p) => p.userId))];
  const theirs = await listShifts(
    db,
    and(
      inArray(shiftAssignments.userId, userIds),
      ne(shifts.status, 'cancelled'),
      gte(shifts.startsAt, bounds.from),
      lt(shifts.startsAt, bounds.to),
    ),
  );

  return placements.map(({ shift: d, userId, businessId }) => {
    const r = combineRules(rows, { id: userId, businessId }, d.shop?.id ?? null);
    if (Object.keys(r).length === 0) return none();
    const mine = [...theirs.filter((o) => o.assignee?.user.id === userId && o.id !== d.id), d];
    const week = mine.filter((o) => startOfWeek(o.date) === startOfWeek(d.date));
    const start = minutesOf(d.start);
    const end = minutesOf(d.end) > start ? minutesOf(d.end) : 24 * 60;
    const breaks: [RuleKind, number][] = [];
    if (r.maxShift !== undefined && d.minutes > r.maxShift) breaks.push(['max_shift', r.maxShift]);
    if (r.minShift !== undefined && d.minutes < r.minShift) breaks.push(['min_shift', r.minShift]);
    if (r.earliestStart !== undefined && start < r.earliestStart)
      breaks.push(['earliest_start', r.earliestStart]);
    if (r.latestFinish !== undefined && end > r.latestFinish) breaks.push(['latest_finish', r.latestFinish]);
    if (r.maxShiftsPerWeek !== undefined && week.length > r.maxShiftsPerWeek) {
      breaks.push(['max_shifts_per_week', r.maxShiftsPerWeek]);
    }
    if (
      r.maxMinutesPerWeek !== undefined &&
      week.reduce((sum, o) => sum + o.minutes, 0) > r.maxMinutesPerWeek
    ) {
      breaks.push(['max_hours_per_week', r.maxMinutesPerWeek]);
    }
    const restDays = r.restDays;
    if (
      restDays &&
      mine.some((o) => o.date !== d.date && Math.abs(daysBetween(o.date, d.date)) <= restDays)
    ) {
      breaks.push(['rest_days', restDays]);
    }
    // Preferences: worth knowing, not a problem.
    const soft: [RuleKind, number][] = [];
    const day = weekdayOf(d.date);
    if (r.avoidDays?.includes(day)) soft.push(['avoid_day', day]);
    if (r.softStart !== undefined && start < r.softStart) soft.push(['avoid_start_before', r.softStart]);
    if (r.softFinish !== undefined && end > r.softFinish) soft.push(['avoid_finish_after', r.softFinish]);
    return {
      rules: breaks.map(([kind, value]) => describeRule(kind, value).toLowerCase()),
      // "would rather not work on Saturdays": lower-case the first letter only.
      preferences: soft.map(([kind, value]) => {
        const words = describeRule(kind, value);
        return words.charAt(0).toLowerCase() + words.slice(1);
      }),
    };
  });
}

export async function listShifts(db: DbOrTx, where: SQL | undefined): Promise<ShiftDto[]> {
  return (await selectShifts(db, where)).map(toShiftDto);
}

export interface LoadedShift {
  row: ShiftRow;
  dto: ShiftDto;
  roster: RosterRow;
  /** Shop whose admin permissions apply. */
  shopId: string | null;
}

export async function loadShift(db: DbOrTx, id: string): Promise<LoadedShift> {
  const [row] = await selectShifts(db, eq(shifts.id, id));
  if (!row) throw notFound('Shift not found');
  const [roster] = await db.select().from(rosters).where(eq(rosters.id, row.shift.rosterId)).limit(1);
  if (!roster) throw notFound('Roster not found');
  return { row, dto: toShiftDto(row), roster, shopId: governingShop(row.shift.shopId, roster) };
}

/** tstzrange literal for an assignment's `during`. */
export const rangeSql = (startsAt: Date, endsAt: Date) =>
  sql`tstzrange(${startsAt.toISOString()}::timestamptz, ${endsAt.toISOString()}::timestamptz, '[)')`;

export interface Clash {
  userId: string;
  shiftId: string;
  roster: string;
  date: string;
  start: string;
  end: string;
}

/** Active shifts that overlap [startsAt, endsAt) for any of `userIds`, other than `excludeShiftId`. */
export async function findClashes(
  db: DbOrTx,
  userIds: string[],
  startsAt: Date,
  endsAt: Date,
  excludeShiftId: string | null,
): Promise<Map<string, Clash>> {
  const out = new Map<string, Clash>();
  if (userIds.length === 0) return out;
  const conditions = [
    inArray(shiftAssignments.userId, userIds),
    eq(shiftAssignments.status, 'active'),
    sql`${shiftAssignments.during} && ${rangeSql(startsAt, endsAt)}`,
  ];
  if (excludeShiftId) conditions.push(ne(shifts.id, excludeShiftId));
  const rows = await db
    .select({
      userId: shiftAssignments.userId,
      shiftId: shifts.id,
      roster: rosters.name,
      startsAt: shifts.startsAt,
      endsAt: shifts.endsAt,
      timezone: shops.timezone,
    })
    .from(shiftAssignments)
    .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
    .innerJoin(rosters, eq(rosters.id, shifts.rosterId))
    .leftJoin(shops, eq(shops.id, shifts.shopId))
    .where(and(...conditions));
  for (const r of rows) {
    if (out.has(r.userId)) continue;
    const tz = tzOr(r.timezone);
    const s = utcToZoned(r.startsAt, tz);
    out.set(r.userId, {
      userId: r.userId,
      shiftId: r.shiftId,
      roster: r.roster,
      date: s.date,
      start: s.time,
      end: utcToZoned(r.endsAt, tz).time,
    });
  }
  return out;
}

const clashWhen = (c: Clash) => `${c.roster}, ${dayLabel(c.date)} ${timeRangeLabel(c.start, c.end)}`;
const clashMessage = (name: string, c: Clash) => `${name} is already on ${clashWhen(c)}`;

/** Turns constraint violations from an assignment write into clear 409s. */
function rethrowConflict(err: unknown, name: string): never {
  const code = pgCode(err);
  if (code === EXCLUSION_VIOLATION) throw clashError(`${name} already has a shift at that time`);
  if (code === UNIQUE_VIOLATION)
    throw conflict('Someone else has just been put on this shift. Refresh and try again.');
  throw err;
}

/**
 * Whose obligation the shift meets: the business asked for (if the person belongs to it),
 * else their business that trades at the shop, else their first business. Null for staff.
 */
export async function chooseBusiness(
  db: DbOrTx,
  userId: string,
  requested: string | null,
  shopId: string | null,
): Promise<string | null> {
  const memberships = await db
    .select({ id: businesses.id })
    .from(businessMembers)
    .innerJoin(businesses, eq(businesses.id, businessMembers.businessId))
    .where(and(eq(businessMembers.userId, userId), ne(businesses.status, 'former')))
    .orderBy(asc(businesses.name));
  if (requested) {
    if (!memberships.some((m) => m.id === requested))
      throw badRequest('That person is not part of that business');
    return requested;
  }
  if (memberships.length === 0) return null;
  if (shopId) {
    const [trading] = await db
      .select({ businessId: businessShops.businessId })
      .from(businessShops)
      .where(
        and(
          eq(businessShops.shopId, shopId),
          inArray(
            businessShops.businessId,
            memberships.map((m) => m.id),
          ),
        ),
      )
      .limit(1);
    if (trading) return trading.businessId;
  }
  return memberships[0]?.id ?? null;
}

export class ShiftService {
  constructor(private readonly ctx: AppContext) {}

  private get db() {
    return this.ctx.db;
  }

  /**
   * Puts a person on a shift (replacing whoever is on it). Checks availability and clashes
   * first so the admin gets a clear reason; Postgres refuses overlaps regardless.
   */
  async assign(
    actor: Actor,
    target: LoadedShift,
    input: { userId: string; businessId: string | null; override: boolean },
    source: AssignmentSource = 'allocated',
  ): Promise<void> {
    const { row, dto, shopId } = target;
    if (row.shift.status === 'cancelled') throw badRequest('This shift has been cancelled');

    const [person] = await this.db
      .select({ id: users.id, name: users.name, status: users.status })
      .from(users)
      .where(eq(users.id, input.userId))
      .limit(1);
    if (!person || person.status === 'disabled') throw notFound('Person not found');

    const current = row.assignment;
    if (current?.userId === input.userId && (!input.businessId || input.businessId === current.businessId)) {
      return;
    }
    if (current && row.shift.status === 'published' && !actor.can('roster.assign_override', shopId)) {
      throw forbidden('Only an admin with Override allocations can take someone off a published shift');
    }

    const businessId = await chooseBusiness(this.db, input.userId, input.businessId, row.shift.shopId);
    const lookup = await loadAvailability(this.db, [input.userId], [dto.date]);
    const { fit, note } = fitFor(lookup.on(input.userId, dto.date), dto.date, dto.start, dto.end);
    // Outside their availability, or against their personal rules: only with Override allocations.
    const [broken] = await breachesFor(this.db, [{ shift: dto, userId: input.userId, businessId }]);
    const rules = broken?.rules ?? [];
    const problems = [
      fit === 'available' ? null : (note ?? 'Outside their availability'),
      rules.length ? `breaks their rule${rules.length === 1 ? '' : 's'}: ${rules.join('; ')}` : null,
    ].filter((p): p is string => !!p);
    const canOverride = actor.can('roster.assign_override', shopId);
    if (problems.length) {
      if (!input.override) {
        throw availabilityConflict(`${person.name}: ${problems.join('; ')}`, { fit, rules, canOverride });
      }
      if (!canOverride) {
        throw forbidden(
          fit === 'available'
            ? 'Going against their rules needs Override allocations'
            : 'Assigning someone outside their availability needs Override allocations',
        );
      }
    }

    const clash = (
      await findClashes(this.db, [input.userId], row.shift.startsAt, row.shift.endsAt, row.shift.id)
    ).get(input.userId);
    if (clash) throw clashError(clashMessage(person.name, clash), { clash });

    try {
      await this.db.transaction(async (tx) => {
        if (current) {
          await tx
            .update(shiftAssignments)
            .set({ status: 'ended', endedAt: new Date(), endedBy: actor.id, endReason: 'reassigned' })
            .where(eq(shiftAssignments.id, current.id));
        }
        await tx.insert(shiftAssignments).values({
          id: newId(),
          shiftId: row.shift.id,
          userId: input.userId,
          businessId,
          creditedShopId: row.shift.shopId,
          source,
          during: rangeSql(row.shift.startsAt, row.shift.endsAt),
          createdBy: actor.id,
        });
        await tx
          .update(shifts)
          .set({ open: false, updatedAt: new Date() })
          .where(eq(shifts.id, row.shift.id));
        await logChange(tx, {
          rosterId: row.shift.rosterId,
          shiftId: row.shift.id,
          actorId: actor.id,
          action: current ? 'reassigned' : 'assigned',
          detail: {
            userId: input.userId,
            previousUserId: current?.userId ?? null,
            overrode: problems.length > 0,
            ...(rules.length && { rulesBroken: rules }),
          },
        });
      });
    } catch (err) {
      rethrowConflict(err, person.name);
    }

    if (row.shift.status === 'published') {
      const label = shiftLabel(dto);
      await notifyUsers(this.ctx, [input.userId], {
        type: 'shift.acknowledge_required',
        title: 'New shift',
        body: `You're rostered on ${label}. Please acknowledge it.`,
        data: { shiftId: row.shift.id },
      });
      if (current) {
        await notifyUsers(this.ctx, [current.userId], {
          type: 'shift.changed',
          title: 'Shift change',
          body: `You're no longer on ${label}.`,
          data: { shiftId: row.shift.id },
        });
      }
    }
  }

  /** Takes the person off a shift. Published shifts need Override allocations. */
  async unassign(actor: Actor, target: LoadedShift, reopen: boolean): Promise<void> {
    const { row, dto, shopId } = target;
    const current = row.assignment;
    if (!current) throw notFound('Nobody is on this shift');
    if (row.shift.status === 'published' && !actor.can('roster.assign_override', shopId)) {
      throw forbidden('Only an admin with Override allocations can take someone off a published shift');
    }
    await this.db.transaction(async (tx) => {
      await tx
        .update(shiftAssignments)
        .set({ status: 'ended', endedAt: new Date(), endedBy: actor.id, endReason: 'removed' })
        .where(eq(shiftAssignments.id, current.id));
      await tx.update(shifts).set({ open: reopen, updatedAt: new Date() }).where(eq(shifts.id, row.shift.id));
      await logChange(tx, {
        rosterId: row.shift.rosterId,
        shiftId: row.shift.id,
        actorId: actor.id,
        action: 'unassigned',
        detail: { userId: current.userId, reopen },
      });
    });
    if (row.shift.status === 'published') {
      await notifyUsers(this.ctx, [current.userId], {
        type: 'shift.changed',
        title: 'Shift change',
        body: `You're no longer on ${shiftLabel(dto)}.`,
        data: { shiftId: row.shift.id },
      });
    }
  }

  /** Re-times a shift and keeps its assignment's `during` in step (Postgres re-checks overlaps). */
  async retime(
    actor: Actor,
    target: LoadedShift,
    next: {
      startsAt: Date;
      endsAt: Date;
      shopId: string | null;
      notes: string | null;
      open: boolean;
      locked: boolean;
    },
  ): Promise<void> {
    const { row, dto } = target;
    const timesChanged =
      next.startsAt.getTime() !== row.shift.startsAt.getTime() ||
      next.endsAt.getTime() !== row.shift.endsAt.getTime();
    const shopChanged = next.shopId !== row.shift.shopId;
    const a = row.assignment;

    try {
      await this.db.transaction(async (tx) => {
        await tx
          .update(shifts)
          .set({ ...next, open: a ? false : next.open, updatedAt: new Date() })
          .where(eq(shifts.id, row.shift.id));
        if (a && (timesChanged || shopChanged)) {
          const creditFollows = a.creditedShopId === row.shift.shopId;
          await tx
            .update(shiftAssignments)
            .set({
              during: rangeSql(next.startsAt, next.endsAt),
              ...(creditFollows ? { creditedShopId: next.shopId } : {}),
              ...(row.shift.status === 'published' ? { acknowledgedAt: null } : {}),
              // A new time, so a new reminder.
              ...(timesChanged ? { remindedAt: null } : {}),
            })
            .where(eq(shiftAssignments.id, a.id));
        }
        await logChange(tx, {
          rosterId: row.shift.rosterId,
          shiftId: row.shift.id,
          actorId: actor.id,
          action: 'updated',
          detail: {
            before: { date: dto.date, start: dto.start, end: dto.end, shopId: row.shift.shopId },
            after: {
              startsAt: next.startsAt.toISOString(),
              endsAt: next.endsAt.toISOString(),
              shopId: next.shopId,
            },
          },
        });
      });
    } catch (err) {
      rethrowConflict(err, row.userName ?? 'This person');
    }

    if (a && row.shift.status === 'published' && (timesChanged || shopChanged)) {
      const fresh = await loadShift(this.db, row.shift.id);
      await notifyUsers(this.ctx, [a.userId], {
        type: 'shift.acknowledge_required',
        title: 'Shift changed',
        body: `Your shift on ${dayLabel(dto.date)} is now ${shiftLabel(fresh.dto)}. Please acknowledge the change.`,
        data: { shiftId: row.shift.id },
      });
    }
  }

  /** Deletes a draft shift, or cancels a published one (keeping its history). */
  async remove(actor: Actor, target: LoadedShift): Promise<void> {
    const { row, dto, shopId } = target;
    if (row.shift.status === 'cancelled') return;
    if (row.shift.status === 'draft') {
      await this.db.transaction(async (tx) => {
        await tx.delete(shifts).where(eq(shifts.id, row.shift.id));
        await logChange(tx, {
          rosterId: row.shift.rosterId,
          shiftId: row.shift.id,
          actorId: actor.id,
          action: 'deleted',
          detail: { date: dto.date, start: dto.start, end: dto.end },
        });
      });
      return;
    }
    const a = row.assignment;
    if (a && !actor.can('roster.assign_override', shopId)) {
      throw forbidden('Cancelling a shift someone is on needs Override allocations');
    }
    await this.db.transaction(async (tx) => {
      await tx
        .update(shifts)
        .set({ status: 'cancelled', open: false, updatedAt: new Date() })
        .where(eq(shifts.id, row.shift.id));
      if (a) {
        await tx
          .update(shiftAssignments)
          .set({ status: 'ended', endedAt: new Date(), endedBy: actor.id, endReason: 'shift cancelled' })
          .where(eq(shiftAssignments.id, a.id));
      }
      await logChange(tx, {
        rosterId: row.shift.rosterId,
        shiftId: row.shift.id,
        actorId: actor.id,
        action: 'cancelled',
      });
    });
    if (a) {
      await notifyUsers(this.ctx, [a.userId], {
        type: 'shift.changed',
        title: 'Shift cancelled',
        body: `${shiftLabel(dto)} has been cancelled.`,
        data: { shiftId: row.shift.id },
      });
    }
  }

  /** A vendor takes an open shift on a roster they can claim from. */
  async claim(actor: Actor, target: LoadedShift): Promise<void> {
    const { row, dto } = target;
    const stillOpen =
      row.shift.status === 'published' &&
      row.shift.open &&
      !row.assignment &&
      row.shift.startsAt > new Date();
    if (!stillOpen) throw conflict('This shift is no longer open');

    const clash = (
      await findClashes(this.db, [actor.id], row.shift.startsAt, row.shift.endsAt, row.shift.id)
    ).get(actor.id);
    if (clash) throw clashError(`You're already on ${clashWhen(clash)}`, { clash });

    const businessId = await chooseBusiness(this.db, actor.id, null, row.shift.shopId);
    const [broken] = await breachesFor(this.db, [{ shift: dto, userId: actor.id, businessId }]);
    if (broken?.rules.length) {
      throw conflict(
        `You can't take this shift: it goes against a limit set for you (${broken.rules.join('; ')}). Ask an admin if it should change.`,
      );
    }
    try {
      await this.db.transaction(async (tx) => {
        await tx.insert(shiftAssignments).values({
          id: newId(),
          shiftId: row.shift.id,
          userId: actor.id,
          businessId,
          creditedShopId: row.shift.shopId,
          source: 'claimed',
          during: rangeSql(row.shift.startsAt, row.shift.endsAt),
          acknowledgedAt: new Date(),
          createdBy: actor.id,
        });
        await tx
          .update(shifts)
          .set({ open: false, updatedAt: new Date() })
          .where(eq(shifts.id, row.shift.id));
        await logChange(tx, {
          rosterId: row.shift.rosterId,
          shiftId: row.shift.id,
          actorId: actor.id,
          action: 'claimed',
        });
      });
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) throw conflict('Someone else claimed this shift first');
      rethrowConflict(err, 'You');
    }
    return this.notifyManagers(actor, target, `${actor.name} claimed ${shiftLabel(dto)}.`);
  }

  private async notifyManagers(actor: Actor, target: LoadedShift, body: string) {
    const managers = (await usersWithPermission(this.db, 'roster.manage', target.shopId)).filter(
      (id) => id !== actor.id,
    );
    await notifyUsers(this.ctx, managers, {
      type: 'shift.changed',
      title: 'Open shift claimed',
      body,
      data: { shiftId: target.row.shift.id, rosterId: target.roster.id },
    });
  }

  /** People who could fill a shift, best fits first. */
  async candidates(target: LoadedShift, hoursFor: HoursLookup): Promise<CandidateDto[]> {
    const { row, dto, roster } = target;
    const people = await this.db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(ne(users.status, 'disabled'))
      .orderBy(asc(users.name));
    const ids = people.map((p) => p.id);

    const memberships = await this.db
      .select({ userId: businessMembers.userId, id: businesses.id, name: businesses.name })
      .from(businessMembers)
      .innerJoin(businesses, eq(businesses.id, businessMembers.businessId))
      .where(and(inArray(businessMembers.userId, ids), ne(businesses.status, 'former')))
      .orderBy(asc(businesses.name));

    const reach = await rosterReach(this.db, roster, ids);
    const lookup = await loadAvailability(this.db, ids, [dto.date]);
    const clashes = await findClashes(this.db, ids, row.shift.startsAt, row.shift.endsAt, row.shift.id);
    const hours = row.shift.shopId ? await hoursFor(row.shift.shopId, dto.date) : null;

    const fitRank = { available: 0, outside_window: 1, unavailable: 2 } as const;
    const firstBusiness = (id: string) => memberships.find((m) => m.userId === id)?.id ?? null;
    const broken = await breachesFor(
      this.db,
      people.map((p) => ({ shift: dto, userId: p.id, businessId: firstBusiness(p.id) })),
    );
    const list: CandidateDto[] = people.map((p, i) => {
      const biz = memberships.filter((m) => m.userId === p.id).map(({ id, name }) => ({ id, name }));
      const { fit, note } = fitFor(lookup.on(p.id, dto.date), dto.date, dto.start, dto.end);
      const clash = clashes.get(p.id);
      const firstBiz = biz[0];
      const h = hours && firstBiz ? hours.get(firstBiz.id) : undefined;
      return {
        user: { id: p.id, name: p.name },
        businesses: biz,
        hasAccess: reach.has(p.id),
        fit,
        availabilityMissing: lookup.missing.has(p.id),
        fitNote: note,
        clash: clash
          ? {
              shiftId: clash.shiftId,
              roster: clash.roster,
              date: clash.date,
              start: clash.start,
              end: clash.end,
            }
          : null,
        rules: broken[i]?.rules ?? [],
        hours:
          hours && firstBiz
            ? { requiredMinutes: h?.requiredMinutes ?? null, allocatedMinutes: h?.allocatedMinutes ?? 0 }
            : null,
      };
    });

    const share = (c: CandidateDto) =>
      c.hours?.requiredMinutes
        ? c.hours.allocatedMinutes / c.hours.requiredMinutes
        : Number.POSITIVE_INFINITY;
    const needsOverride = (c: CandidateDto) => c.fit !== 'available' || c.rules.length > 0;
    return list
      .filter((c) => c.businesses.length > 0 || c.user.id === row.assignment?.userId)
      .sort(
        (a, b) =>
          Number(!!a.clash) - Number(!!b.clash) ||
          Number(needsOverride(a)) - Number(needsOverride(b)) ||
          fitRank[a.fit] - fitRank[b.fit] ||
          Number(b.hasAccess) - Number(a.hasAccess) ||
          share(a) - share(b) ||
          a.user.name.localeCompare(b.user.name),
      );
  }
}

/** Business id -> required and allocated minutes at a shop, for the block covering a date. */
export type HoursLookup = (
  shopId: string,
  date: string,
) => Promise<Map<string, { requiredMinutes: number | null; allocatedMinutes: number }> | null>;
