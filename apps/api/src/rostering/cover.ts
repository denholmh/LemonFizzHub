import {
  COVER_OPTION_LABELS,
  type CoverCandidateDto,
  type CoverListDto,
  type CoverRequestDto,
  chooseOfferSchema,
  coverOfferSchema,
  coverRequestSchema,
  dayLabel,
  moneyLabel,
  OPEN_COVER_STATUSES,
  resolveCoverSchema,
  type ShiftDto,
  shortTime,
  utcToZoned,
} from '@lemonfizz/shared';
import { and, asc, desc, eq, gt, gte, inArray, lt, ne, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Actor } from '../access/actor';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import type { DbOrTx } from '../db/client';
import {
  businesses,
  businessMembers,
  coverOffers,
  coverRequests,
  shiftAssignments,
  shifts,
  users,
} from '../db/schema';
import { badRequest, conflict, forbidden, notFound, parse } from '../lib/errors';
import { newId } from '../lib/ids';
import type { NotifyQueue } from '../notifications/queue';
import { rosterReach, vendorRosterAccess } from './access';
import { fitFor, loadAvailability } from './availability';
import {
  clashError,
  EXCLUSION_VIOLATION,
  logChange,
  notifyUsers,
  pgCode,
  UNIQUE_VIOLATION,
  usersWithPermission,
} from './common';
import {
  chooseBusiness,
  findClashes,
  type LoadedShift,
  listShifts,
  loadShift,
  rangeSql,
  shiftLabel,
} from './shifts';

const idParams = z.object({ id: z.uuid() });
type CoverRow = typeof coverRequests.$inferSelect;
type Deps = { db: DbOrTx; notifyQueue: NotifyQueue };

/** How far ahead swap partners' shifts are offered. */
const SWAP_DAYS = 28;

/**
 * Unanswered requests go to the admins 24 hours before the shift, or within the hour for a
 * shift that's sooner.
 */
export function coverDeadline(startsAt: Date, now = new Date()): Date {
  const dayBefore = startsAt.getTime() - 24 * 3_600_000;
  const soonest = now.getTime() + 3_600_000;
  return new Date(Math.min(startsAt.getTime(), Math.max(dayBefore, soonest)));
}

const deadlineLabel = (deadline: Date, timezone: string) => {
  const local = utcToZoned(deadline, timezone);
  return `${shortTime(local.time)} ${dayLabel(local.date)}`;
};

const isOpen = (r: CoverRow) => OPEN_COVER_STATUSES.includes(r.status);

async function userName(db: DbOrTx, id: string): Promise<string> {
  const [u] = await db.select({ name: users.name }).from(users).where(eq(users.id, id));
  return u?.name ?? 'Someone';
}

async function loadRequest(db: DbOrTx, id: string): Promise<CoverRow> {
  const [r] = await db.select().from(coverRequests).where(eq(coverRequests.id, id));
  if (!r) throw notFound('Cover request not found');
  return r;
}

/** Full DTOs for some requests, with the shifts as they stand now. */
/**
 * Full DTOs for some requests, with the shifts as they stand now. Offers on paid cover are
 * shown in full to the vendor and to admins; anyone else sees only their own.
 */
async function toDtos(db: DbOrTx, rows: CoverRow[], viewer?: Actor): Promise<CoverRequestDto[]> {
  if (rows.length === 0) return [];
  const offerRows = await db
    .select({ offer: coverOffers, name: users.name })
    .from(coverOffers)
    .innerJoin(users, eq(users.id, coverOffers.userId))
    .where(
      inArray(
        coverOffers.requestId,
        rows.map((r) => r.id),
      ),
    )
    .orderBy(asc(coverOffers.createdAt));
  const shiftIds = [
    ...new Set(rows.flatMap((r) => [r.shiftId, r.targetShiftId].filter((v): v is string => !!v))),
  ];
  const shiftList = await listShifts(db, inArray(shifts.id, shiftIds));
  const byShift = new Map(shiftList.map((s) => [s.id, s]));
  const userIds = [
    ...new Set(
      rows.flatMap((r) => [r.requesterId, r.targetUserId, r.resolvedBy].filter((v): v is string => !!v)),
    ),
  ];
  const people = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, userIds));
  const person = (id: string | null) => (id ? (people.find((p) => p.id === id) ?? { id, name: '' }) : null);
  return rows.flatMap((r) => {
    const shift = byShift.get(r.shiftId);
    if (!shift) return [];
    const seeAll =
      !viewer || viewer.id === r.requesterId || viewer.can('roster.manage', shift.shop?.id ?? null);
    const offers = offerRows
      .filter(({ offer }) => offer.requestId === r.id && (seeAll || offer.userId === viewer?.id))
      .map(({ offer, name }) => ({
        id: offer.id,
        user: { id: offer.userId, name },
        note: offer.note,
        status: offer.status,
        createdAt: offer.createdAt.toISOString(),
      }));
    return [
      {
        id: r.id,
        option: r.option,
        status: r.status,
        shift,
        requester: person(r.requesterId) ?? { id: r.requesterId, name: '' },
        target: person(r.targetUserId),
        targetShift: r.targetShiftId ? (byShift.get(r.targetShiftId) ?? null) : null,
        note: r.note,
        offerCents: r.offerCents,
        offers,
        deadline: r.deadline.toISOString(),
        createdAt: r.createdAt.toISOString(),
        resolvedAt: r.resolvedAt?.toISOString() ?? null,
        resolvedBy: person(r.resolvedBy),
        resolution: r.resolution,
      },
    ];
  });
}

/**
 * Moves a shift from one person to another: ends the current assignment and adds theirs. The
 * new person has agreed, so it counts as acknowledged. Postgres refuses it if they'd be
 * double-booked.
 */
async function handOver(
  tx: DbOrTx,
  input: {
    shift: LoadedShift;
    fromAssignmentId: string;
    toUserId: string;
    businessId: string | null;
    source: 'swap' | 'own_replacement' | 'paid_cover' | 'lfc_cover';
    creditNote: string | null;
    actorId: string;
  },
) {
  const { row } = input.shift;
  const ended = await tx
    .update(shiftAssignments)
    .set({ status: 'ended', endedAt: new Date(), endedBy: input.actorId, endReason: input.source })
    .where(and(eq(shiftAssignments.id, input.fromAssignmentId), eq(shiftAssignments.status, 'active')))
    .returning({ creditedShopId: shiftAssignments.creditedShopId });
  if (ended.length === 0)
    throw conflict('This shift has changed since the request was made. Please refresh.');
  await tx.insert(shiftAssignments).values({
    id: newId(),
    shiftId: row.shift.id,
    userId: input.toUserId,
    businessId: input.businessId,
    creditedShopId: ended[0]?.creditedShopId ?? row.shift.shopId,
    creditNote: input.creditNote,
    source: input.source,
    during: rangeSql(row.shift.startsAt, row.shift.endsAt),
    acknowledgedAt: new Date(),
    createdBy: input.actorId,
  });
}

/** Of `userIds`, those who can work on the shift's roster and aren't on elsewhere then. */
async function eligibleFor(db: DbOrTx, shift: LoadedShift, userIds: string[]): Promise<Set<string>> {
  const reach = await rosterReach(db, shift.roster, userIds);
  const ids = userIds.filter((id) => reach.has(id));
  const clashes = await findClashes(db, ids, shift.row.shift.startsAt, shift.row.shift.endsAt, shift.dto.id);
  return new Set(ids.filter((id) => !clashes.has(id)));
}

/** Admins who manage rosters where the shift is worked. */
const managersOf = (db: DbOrTx, shift: LoadedShift) => usersWithPermission(db, 'roster.manage', shift.shopId);

/** Marks overdue requests as escalated and tells the admins. Run by the worker every few minutes. */
export async function escalateOverdueCover(deps: Deps, now = new Date()): Promise<number> {
  const due = await deps.db
    .update(coverRequests)
    .set({ status: 'escalated', updatedAt: now })
    .where(and(eq(coverRequests.status, 'pending'), lt(coverRequests.deadline, now)))
    .returning();
  for (const r of due) {
    const shift = await loadShift(deps.db, r.shiftId).catch(() => null);
    if (!shift) continue;
    const requester = await userName(deps.db, r.requesterId);
    const managers = (await managersOf(deps.db, shift)).filter((id) => id !== r.requesterId);
    await notifyUsers(deps, managers, {
      type: 'cover.deadline',
      title: `Cover needed for ${requester}`,
      body: `${shiftLabel(shift.dto)}. ${COVER_OPTION_LABELS[r.option]} wasn't settled in time.`,
      data: { coverRequestId: r.id, shiftId: r.shiftId },
    });
    await notifyUsers(deps, [r.requesterId], {
      type: 'cover.deadline',
      title: 'Your cover request has gone to the admins',
      body: `${shiftLabel(shift.dto)}. It's still yours until someone takes it.`,
      data: { coverRequestId: r.id, shiftId: r.shiftId },
    });
  }
  return due.length;
}

export function coverRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;

  /** The shift must be the actor's, published and not started. */
  async function ownShift(actor: Actor, shiftId: string): Promise<LoadedShift> {
    const shift = await loadShift(db, shiftId);
    if (shift.row.assignment?.userId !== actor.id)
      throw forbidden('Only the person on this shift can arrange cover');
    if (shift.row.shift.status !== 'published') throw badRequest('Only published shifts need cover');
    if (shift.row.shift.startsAt <= new Date()) throw badRequest('This shift has already started');
    return shift;
  }

  /** People who could take the shift: they can work on the roster and aren't on elsewhere then. */
  app.get('/shifts/:id/cover-candidates', async (req): Promise<CoverCandidateDto[]> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const shift = await ownShift(actor, id);
    const everyone = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(and(ne(users.status, 'disabled'), ne(users.id, actor.id)))
      .orderBy(asc(users.name));
    const reach = await rosterReach(
      db,
      shift.roster,
      everyone.map((u) => u.id),
    );
    const people = everyone.filter((u) => reach.has(u.id));
    if (people.length === 0) return [];
    const ids = people.map((p) => p.id);
    const clashes = await findClashes(
      db,
      ids,
      shift.row.shift.startsAt,
      shift.row.shift.endsAt,
      shift.dto.id,
    );
    const availability = await loadAvailability(db, ids, [shift.dto.date]);
    const memberships = await db
      .select({ userId: businessMembers.userId, id: businesses.id, name: businesses.name })
      .from(businessMembers)
      .innerJoin(businesses, eq(businesses.id, businessMembers.businessId))
      .where(and(inArray(businessMembers.userId, ids), ne(businesses.status, 'former')));
    const rank = { available: 0, outside_window: 1, unavailable: 2 } as const;
    return people
      .filter((p) => !clashes.has(p.id))
      .map((p) => {
        const { fit, note } = fitFor(
          availability.on(p.id, shift.dto.date),
          shift.dto.date,
          shift.dto.start,
          shift.dto.end,
        );
        return {
          user: p,
          businesses: memberships
            .filter((m) => m.userId === p.id)
            .map(({ id: bid, name }) => ({ id: bid, name })),
          fit,
          fitNote: note,
        };
      })
      .sort((a, b) => rank[a.fit] - rank[b.fit] || a.user.name.localeCompare(b.user.name));
  });

  /** Other people's upcoming shifts the actor could swap theirs for. */
  app.get('/shifts/:id/swap-options', async (req): Promise<ShiftDto[]> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const mine = await ownShift(actor, id);
    const now = new Date();
    const theirs = (
      await listShifts(
        db,
        and(
          eq(shifts.status, 'published'),
          gt(shifts.startsAt, now),
          lt(shifts.startsAt, new Date(now.getTime() + SWAP_DAYS * 86_400_000)),
          eq(shiftAssignments.status, 'active'),
          ne(shiftAssignments.userId, actor.id),
        ),
      )
    ).filter((s) => s.id !== mine.dto.id && s.assignee);
    if (theirs.length === 0) return [];
    const { visible } = await vendorRosterAccess(db, actor);
    const others = [...new Set(theirs.map((s) => s.assignee?.user.id ?? ''))];
    const canWorkMine = await rosterReach(db, mine.roster, others);
    const busyThen = await findClashes(
      db,
      others,
      mine.row.shift.startsAt,
      mine.row.shift.endsAt,
      mine.dto.id,
    );
    const myShifts = await listShifts(
      db,
      and(
        eq(shiftAssignments.userId, actor.id),
        eq(shiftAssignments.status, 'active'),
        ne(shifts.status, 'cancelled'),
        gt(shifts.endsAt, now),
      ),
    );
    return theirs
      .filter((s) => {
        const other = s.assignee?.user.id ?? '';
        if (!visible.has(s.roster.id) || !canWorkMine.has(other)) return false;
        // After the swap they'd be on mine (their own shift aside), and I'd be on theirs (mine aside).
        const clash = busyThen.get(other);
        if (clash && clash.shiftId !== s.id) return false;
        return !myShifts.some((m) => m.id !== mine.dto.id && m.startsAt < s.endsAt && s.startsAt < m.endsAt);
      })
      .slice(0, 60);
  });

  app.post('/shifts/:id/cover', async (req, reply) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(coverRequestSchema, req.body);
    const shift = await ownShift(actor, id);
    const assignment = shift.row.assignment;
    if (!assignment) throw badRequest('Nobody is on this shift');

    let target: { id: string; name: string } | null = null;
    let swapWith: LoadedShift | null = null;
    if (input.option === 'swap' || input.option === 'replacement') {
      const [u] = await db
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(and(eq(users.id, input.targetUserId ?? ''), ne(users.status, 'disabled')));
      if (!u) throw badRequest('Unknown person');
      if (u.id === actor.id) throw badRequest('Choose someone else');
      target = u;
      if (!(await rosterReach(db, shift.roster, [u.id])).has(u.id)) {
        throw badRequest(`${u.name} can't work on the ${shift.roster.name} roster`);
      }
      if (input.option === 'swap') {
        swapWith = await loadShift(db, input.targetShiftId ?? '');
        const s = swapWith.row;
        if (
          s.assignment?.userId !== u.id ||
          s.shift.status !== 'published' ||
          s.shift.startsAt <= new Date()
        ) {
          throw badRequest(`That isn't an upcoming shift of ${u.name}'s`);
        }
        if (s.shift.id === shift.dto.id) throw badRequest('Choose a different shift');
        const { visible } = await vendorRosterAccess(db, actor);
        if (!visible.has(swapWith.roster.id))
          throw badRequest(`You can't work on the ${swapWith.roster.name} roster`);
        const mineThen = await findClashes(db, [actor.id], s.shift.startsAt, s.shift.endsAt, shift.dto.id);
        if (mineThen.size) throw clashError(`You're already on at the time of ${u.name}'s shift`);
      }
      const theirsThen = await findClashes(
        db,
        [u.id],
        shift.row.shift.startsAt,
        shift.row.shift.endsAt,
        swapWith ? swapWith.dto.id : shift.dto.id,
      );
      if (theirsThen.size) throw clashError(`${u.name} is already on at that time`);
    }

    const now = new Date();
    const deadline = coverDeadline(shift.row.shift.startsAt, now);
    const requestId = newId();
    try {
      await db.transaction(async (tx) => {
        await tx.insert(coverRequests).values({
          id: requestId,
          shiftId: shift.dto.id,
          assignmentId: assignment.id,
          requesterId: actor.id,
          option: input.option,
          targetUserId: target?.id ?? null,
          targetShiftId: swapWith?.dto.id ?? null,
          note: input.note,
          offerCents: input.option === 'paid' ? input.offerCents : null,
          deadline,
        });
        await logChange(tx, {
          rosterId: shift.roster.id,
          shiftId: shift.dto.id,
          actorId: actor.id,
          action: 'cover_requested',
          detail: {
            option: input.option,
            targetUserId: target?.id ?? null,
            targetShiftId: swapWith?.dto.id ?? null,
          },
        });
      });
    } catch (err) {
      if (pgCode(err) === UNIQUE_VIOLATION) {
        throw conflict(
          "You've already asked for cover for this shift. Withdraw that request to try something else.",
        );
      }
      throw err;
    }

    const by = deadlineLabel(deadline, shift.dto.timezone);
    const data = { coverRequestId: requestId, shiftId: shift.dto.id };
    if (input.option === 'swap' && target && swapWith) {
      await notifyUsers(ctx, [target.id], {
        type: 'cover.requested',
        title: `${actor.name} would like to swap shifts`,
        body: `You'd take their ${shiftLabel(shift.dto)}, and they'd take your ${shiftLabel(swapWith.dto)}. Please answer by ${by}.`,
        data,
      });
    } else if (input.option === 'replacement' && target) {
      await notifyUsers(ctx, [target.id], {
        type: 'cover.requested',
        title: `${actor.name} asked you to cover a shift`,
        body: `${shiftLabel(shift.dto)}. Please accept or decline by ${by}.`,
        data,
      });
    } else if (input.option === 'paid') {
      const everyone = await db
        .select({ id: users.id })
        .from(users)
        .where(and(ne(users.status, 'disabled'), ne(users.id, actor.id)));
      const eligible = await eligibleFor(
        db,
        shift,
        everyone.map((u) => u.id),
      );
      await notifyUsers(ctx, [...eligible], {
        type: 'cover.advertised',
        title: `${actor.name} will pay ${moneyLabel(input.offerCents ?? 0)} for cover`,
        body: `${shiftLabel(shift.dto)}. Offer to take it, under Cover in My shifts, by ${by}.`,
        data,
      });
    } else {
      const managers = (await managersOf(db, shift)).filter((uid) => uid !== actor.id);
      await notifyUsers(ctx, managers, {
        type: 'cover.requested',
        title: `${actor.name} needs Lemon Fizz cover`,
        body: `${shiftLabel(shift.dto)}${input.note ? `. "${input.note}"` : ''}`,
        data,
      });
    }
    const [dto] = await toDtos(db, [await loadRequest(db, requestId)], actor);
    return reply.code(201).send(dto);
  });

  app.get('/cover', async (req): Promise<CoverListDto> => {
    const actor = requireActor(req);
    const monthAgo = new Date(Date.now() - 30 * 86_400_000);
    const openStatus = inArray(coverRequests.status, OPEN_COVER_STATUSES);
    const mine = await db
      .select()
      .from(coverRequests)
      .where(
        and(eq(coverRequests.requesterId, actor.id), or(openStatus, gte(coverRequests.createdAt, monthAgo))),
      )
      .orderBy(desc(coverRequests.createdAt));
    const forMe = await db
      .select()
      .from(coverRequests)
      .where(and(eq(coverRequests.targetUserId, actor.id), openStatus))
      .orderBy(asc(coverRequests.deadline));
    let toManage: CoverRequestDto[] = [];
    if (actor.scopeOf('roster.manage') !== 'none') {
      const open = await db
        .select()
        .from(coverRequests)
        .where(openStatus)
        .orderBy(asc(coverRequests.deadline));
      toManage = (await toDtos(db, open, actor)).filter((r) =>
        actor.can('roster.manage', r.shift.shop?.id ?? null),
      );
    }
    const paid = await db
      .select()
      .from(coverRequests)
      .where(and(openStatus, eq(coverRequests.option, 'paid'), ne(coverRequests.requesterId, actor.id)))
      .orderBy(asc(coverRequests.deadline));
    const now = new Date();
    const couldTake: CoverRow[] = [];
    for (const r of paid) {
      const shift = await loadShift(db, r.shiftId);
      if (shift.row.shift.startsAt <= now) continue;
      if ((await eligibleFor(db, shift, [actor.id])).has(actor.id)) couldTake.push(r);
    }
    return {
      mine: await toDtos(db, mine, actor),
      forMe: await toDtos(db, forMe, actor),
      toManage,
      advertised: await toDtos(db, couldTake, actor),
    };
  });

  /** The person asked says yes: the shift (or both, for a swap) moves over now. */
  app.post('/cover/:id/accept', async (req): Promise<CoverRequestDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const r = await loadRequest(db, id);
    if (r.targetUserId !== actor.id || (r.option !== 'swap' && r.option !== 'replacement')) throw forbidden();
    if (!isOpen(r)) throw conflict('This request has already been settled');
    const shift = await loadShift(db, r.shiftId);
    if (shift.row.shift.startsAt <= new Date()) throw badRequest('This shift has already started');
    const requester = await userName(db, r.requesterId);
    let resolution: string;
    try {
      if (r.option === 'swap') {
        const other = await loadShift(db, r.targetShiftId ?? '');
        const theirs = other.row.assignment;
        if (!theirs || theirs.userId !== actor.id) {
          throw conflict("Your shift has changed since the swap was asked for, so it can't go ahead.");
        }
        const [myBusiness, theirBusiness] = await Promise.all([
          chooseBusiness(db, actor.id, null, shift.shopId),
          chooseBusiness(db, r.requesterId, null, other.shopId),
        ]);
        await db.transaction(async (tx) => {
          // End both first, so neither person is briefly on two shifts at once.
          await handOver(tx, {
            shift,
            fromAssignmentId: r.assignmentId,
            toUserId: actor.id,
            businessId: myBusiness,
            source: 'swap',
            creditNote: null,
            actorId: actor.id,
          });
          await handOver(tx, {
            shift: other,
            fromAssignmentId: theirs.id,
            toUserId: r.requesterId,
            businessId: theirBusiness,
            source: 'swap',
            creditNote: null,
            actorId: actor.id,
          });
          await settle(tx, r, 'accepted', actor.id, `Swapped with ${actor.name}`);
          await logChange(tx, {
            rosterId: shift.roster.id,
            shiftId: shift.dto.id,
            actorId: actor.id,
            action: 'cover_swapped',
            detail: { coverRequestId: r.id, withShiftId: other.dto.id },
          });
        });
        resolution = `${actor.name} swapped with you: you're now on ${shiftLabel(other.dto)}.`;
      } else {
        await db.transaction(async (tx) => {
          await handOver(tx, {
            shift,
            fromAssignmentId: r.assignmentId,
            toUserId: actor.id,
            businessId: shift.row.assignment?.businessId ?? null,
            source: 'own_replacement',
            creditNote: `Own replacement for ${requester}`,
            actorId: actor.id,
          });
          await settle(tx, r, 'accepted', actor.id, `${actor.name} is covering`);
          await logChange(tx, {
            rosterId: shift.roster.id,
            shiftId: shift.dto.id,
            actorId: actor.id,
            action: 'cover_accepted',
            detail: { coverRequestId: r.id },
          });
        });
        resolution = `${actor.name} is covering your ${shiftLabel(shift.dto)}. It's off your shifts.`;
      }
    } catch (err) {
      if (pgCode(err) === EXCLUSION_VIOLATION)
        throw clashError("Someone's already on at that time, so this can't go ahead");
      throw err;
    }
    await notifyUsers(ctx, [r.requesterId], {
      type: 'cover.accepted',
      title: r.option === 'swap' ? `${actor.name} agreed to swap` : `${actor.name} is covering your shift`,
      body: resolution,
      data: { coverRequestId: r.id, shiftId: r.shiftId },
    });
    const [dto] = await toDtos(db, [await loadRequest(db, id)], actor);
    if (!dto) throw notFound();
    return dto;
  });

  app.post('/cover/:id/decline', async (req): Promise<CoverRequestDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const r = await loadRequest(db, id);
    if (r.targetUserId !== actor.id) throw forbidden();
    if (!isOpen(r)) throw conflict('This request has already been settled');
    await settle(db, r, 'declined', actor.id, `Declined by ${actor.name}`);
    const shift = await loadShift(db, r.shiftId);
    await notifyUsers(ctx, [r.requesterId], {
      type: 'cover.declined',
      title: `${actor.name} can't take your shift`,
      body: `${shiftLabel(shift.dto)} is still yours. You can ask someone else or request Lemon Fizz cover.`,
      data: { coverRequestId: r.id, shiftId: r.shiftId },
    });
    const [dto] = await toDtos(db, [await loadRequest(db, id)], actor);
    if (!dto) throw notFound();
    return dto;
  });

  app.post('/cover/:id/withdraw', async (req): Promise<CoverRequestDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const r = await loadRequest(db, id);
    if (r.requesterId !== actor.id) throw forbidden();
    if (!isOpen(r)) throw conflict('This request has already been settled');
    await settle(db, r, 'withdrawn', actor.id, 'Withdrawn');
    const offered = await db
      .update(coverOffers)
      .set({ status: 'not_chosen' })
      .where(and(eq(coverOffers.requestId, r.id), eq(coverOffers.status, 'offered')))
      .returning({ userId: coverOffers.userId });
    if (offered.length) {
      await notifyUsers(
        ctx,
        offered.map((o) => o.userId),
        {
          type: 'cover.withdrawn',
          title: `${actor.name} no longer needs cover`,
          body: 'Thanks for offering. Nothing has changed on your shifts.',
          data: { coverRequestId: r.id, shiftId: r.shiftId },
        },
      );
    }
    if (r.targetUserId) {
      await notifyUsers(ctx, [r.targetUserId], {
        type: 'cover.withdrawn',
        title: `${actor.name} withdrew their request`,
        body: 'Nothing has changed on your shifts.',
        data: { coverRequestId: r.id, shiftId: r.shiftId },
      });
    }
    const [dto] = await toDtos(db, [await loadRequest(db, id)], actor);
    if (!dto) throw notFound();
    return dto;
  });

  /** Offer to take an advertised paid-cover shift. If the vendor chooses you, it's yours. */
  app.post('/cover/:id/offer', async (req): Promise<CoverRequestDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(coverOfferSchema, req.body ?? {});
    const r = await loadRequest(db, id);
    if (r.option !== 'paid') throw badRequest('Only paid cover takes offers');
    if (!isOpen(r)) throw conflict('This shift has already been covered');
    if (r.requesterId === actor.id) throw badRequest("You can't offer to take your own shift");
    const shift = await loadShift(db, r.shiftId);
    if (shift.row.shift.startsAt <= new Date()) throw badRequest('This shift has already started');
    if (!(await eligibleFor(db, shift, [actor.id])).has(actor.id)) {
      throw badRequest(
        "You can't take this shift: it's on a roster you can't work, or you're on elsewhere then",
      );
    }
    const [existing] = await db
      .select()
      .from(coverOffers)
      .where(and(eq(coverOffers.requestId, id), eq(coverOffers.userId, actor.id)));
    if (existing && existing.status !== 'withdrawn')
      throw conflict("You've already offered to take this shift");
    if (existing) {
      await db
        .update(coverOffers)
        .set({ status: 'offered', note: input.note, createdAt: new Date() })
        .where(eq(coverOffers.id, existing.id));
    } else {
      await db.insert(coverOffers).values({ id: newId(), requestId: id, userId: actor.id, note: input.note });
    }
    await notifyUsers(ctx, [r.requesterId], {
      type: 'cover.offered',
      title: `${actor.name} can take your shift`,
      body: `${shiftLabel(shift.dto)}. Choose who takes it under Cover in My shifts.`,
      data: { coverRequestId: r.id, shiftId: r.shiftId },
    });
    const [dto] = await toDtos(db, [await loadRequest(db, id)], actor);
    if (!dto) throw notFound();
    return dto;
  });

  app.delete('/cover/:id/offer', async (req, reply) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const done = await db
      .update(coverOffers)
      .set({ status: 'withdrawn' })
      .where(
        and(
          eq(coverOffers.requestId, id),
          eq(coverOffers.userId, actor.id),
          eq(coverOffers.status, 'offered'),
        ),
      )
      .returning({ id: coverOffers.id });
    if (done.length === 0) throw notFound("You haven't offered to take this shift");
    return reply.code(204).send();
  });

  /** The vendor picks an offer: the shift moves to that person now, credited to the vendor's business. */
  app.post('/cover/:id/choose', async (req): Promise<CoverRequestDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const { offerId } = parse(chooseOfferSchema, req.body);
    const r = await loadRequest(db, id);
    if (r.requesterId !== actor.id) throw forbidden();
    if (r.option !== 'paid') throw badRequest('Only paid cover takes offers');
    if (!isOpen(r)) throw conflict('This request has already been settled');
    const [offer] = await db
      .select()
      .from(coverOffers)
      .where(and(eq(coverOffers.id, offerId), eq(coverOffers.requestId, id)));
    if (offer?.status !== 'offered') throw conflict('That offer is no longer open');
    const shift = await loadShift(db, r.shiftId);
    if (shift.row.shift.startsAt <= new Date()) throw badRequest('This shift has already started');
    const coverName = await userName(db, offer.userId);
    const amount = moneyLabel(r.offerCents ?? 0);
    let others: string[] = [];
    try {
      await db.transaction(async (tx) => {
        await handOver(tx, {
          shift,
          fromAssignmentId: r.assignmentId,
          toUserId: offer.userId,
          businessId: shift.row.assignment?.businessId ?? null,
          source: 'paid_cover',
          creditNote: `Paid cover for ${actor.name} (${amount})`,
          actorId: actor.id,
        });
        await tx.update(coverOffers).set({ status: 'chosen' }).where(eq(coverOffers.id, offer.id));
        others = (
          await tx
            .update(coverOffers)
            .set({ status: 'not_chosen' })
            .where(and(eq(coverOffers.requestId, id), eq(coverOffers.status, 'offered')))
            .returning({ userId: coverOffers.userId })
        ).map((o) => o.userId);
        await settle(tx, r, 'accepted', actor.id, `${coverName} is covering for ${amount}`);
        await logChange(tx, {
          rosterId: shift.roster.id,
          shiftId: shift.dto.id,
          actorId: actor.id,
          action: 'cover_paid',
          detail: { coverRequestId: r.id, userId: offer.userId, offerCents: r.offerCents },
        });
      });
    } catch (err) {
      if (pgCode(err) === EXCLUSION_VIOLATION)
        throw clashError(`${coverName} is now on elsewhere at that time`);
      throw err;
    }
    await notifyUsers(ctx, [offer.userId], {
      type: 'cover.accepted',
      title: `You're covering ${actor.name}'s shift`,
      body: `${shiftLabel(shift.dto)}. They'll pay you ${amount}; settle it between you.`,
      data: { coverRequestId: r.id, shiftId: r.shiftId },
    });
    if (others.length) {
      await notifyUsers(ctx, others, {
        type: 'cover.declined',
        title: `${actor.name} chose someone else`,
        body: `Thanks for offering to take ${shiftLabel(shift.dto)}.`,
        data: { coverRequestId: r.id, shiftId: r.shiftId },
      });
    }
    const [dto] = await toDtos(db, [await loadRequest(db, id)], actor);
    if (!dto) throw notFound();
    return dto;
  });

  /** An admin settles a request: puts someone on the shift, or closes it as it stands. */
  app.post('/cover/:id/resolve', async (req): Promise<CoverRequestDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(resolveCoverSchema, req.body);
    const r = await loadRequest(db, id);
    const shift = await loadShift(db, r.shiftId);
    if (!actor.can('roster.manage', shift.shopId)) throw forbidden();
    if (!isOpen(r)) throw conflict('This request has already been settled');
    const requester = await userName(db, r.requesterId);

    if (input.userId) {
      if (shift.row.shift.startsAt <= new Date()) throw badRequest('This shift has already started');
      const coverName = await userName(db, input.userId);
      if (input.userId === r.requesterId)
        throw badRequest('Choose someone else, or close the request instead');
      try {
        await db.transaction(async (tx) => {
          await handOver(tx, {
            shift,
            fromAssignmentId: r.assignmentId,
            toUserId: input.userId ?? '',
            businessId: shift.row.assignment?.businessId ?? null,
            source: 'lfc_cover',
            creditNote: `Lemon Fizz cover for ${requester}${input.note ? `: ${input.note}` : ''}`,
            actorId: actor.id,
          });
          await settle(tx, r, 'resolved', actor.id, `${coverName} covers, arranged by ${actor.name}`);
          await logChange(tx, {
            rosterId: shift.roster.id,
            shiftId: shift.dto.id,
            actorId: actor.id,
            action: 'cover_resolved',
            detail: { coverRequestId: r.id, userId: input.userId },
          });
        });
      } catch (err) {
        if (pgCode(err) === EXCLUSION_VIOLATION) throw clashError(`${coverName} is already on at that time`);
        throw err;
      }
      await notifyUsers(ctx, [r.requesterId], {
        type: 'cover.resolved',
        title: 'Your shift is covered',
        body: `${coverName} is covering your ${shiftLabel(shift.dto)}. It's off your shifts.`,
        data: { coverRequestId: r.id, shiftId: r.shiftId },
      });
      await notifyUsers(ctx, [input.userId], {
        type: 'cover.resolved',
        title: "You're covering a shift",
        body: `${shiftLabel(shift.dto)}, arranged by ${actor.name}.`,
        data: { coverRequestId: r.id, shiftId: r.shiftId },
      });
    } else {
      await settle(
        db,
        r,
        'resolved',
        actor.id,
        `Closed by ${actor.name}${input.note ? `: ${input.note}` : ''}`,
      );
      await notifyUsers(ctx, [r.requesterId, ...(r.targetUserId ? [r.targetUserId] : [])], {
        type: 'cover.resolved',
        title: 'Cover request closed',
        body: `${actor.name} closed the request for ${shiftLabel(shift.dto)}${input.note ? `: ${input.note}` : ''}. The shift stays with ${requester}.`,
        data: { coverRequestId: r.id, shiftId: r.shiftId },
      });
    }
    const [dto] = await toDtos(db, [await loadRequest(db, id)], actor);
    if (!dto) throw notFound();
    return dto;
  });
}

async function settle(
  db: DbOrTx,
  r: CoverRow,
  status: CoverRow['status'],
  actorId: string,
  resolution: string,
) {
  const now = new Date();
  const done = await db
    .update(coverRequests)
    .set({ status, resolvedBy: actorId, resolvedAt: now, resolution, updatedAt: now })
    .where(and(eq(coverRequests.id, r.id), inArray(coverRequests.status, OPEN_COVER_STATUSES)))
    .returning({ id: coverRequests.id });
  if (done.length === 0) throw conflict('This request has already been settled');
}
