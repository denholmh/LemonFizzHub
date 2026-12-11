import {
  ASSIGNMENT_SOURCE_LABELS,
  acknowledgeSchema,
  addDays,
  assignSchema,
  type CoworkerDto,
  createShiftSchema,
  type DraftProgressDto,
  type DraftStatusDto,
  dateRange,
  dateRangeQuerySchema,
  draftParts,
  type FillResultDto,
  fillSchema,
  generateBlockSchema,
  generateSchema,
  type OpenShiftDto,
  type PublishResultDto,
  publishSchema,
  type RosterRunDto,
  type ShiftDto,
  todayIn,
  updateShiftSchema,
  weekdayOf,
} from '@lemonfizz/shared';
import { and, eq, gt, gte, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit/log';
import { requireActor } from '../auth/plugin';
import type { AppContext, RealtimeApi } from '../context';
import { blocks, openingHourOverrides, openingHours, shiftAssignments, shifts, shops } from '../db/schema';
import { toCsv } from '../lib/csv';
import { badRequest, forbidden, notFound, parse } from '../lib/errors';
import { newId } from '../lib/ids';
import { canViewRoster, vendorRosterAccess } from './access';
import { availabilityRoutes, fitFor, loadAvailability } from './availability';
import { availabilityRequestRoutes } from './availabilityRequests';
import { calendarRoutes } from './calendar';
import { logChange, notifyUsers, openingOn, rangeBounds, shiftInstants, tzOr } from './common';
import { coverRoutes } from './cover';
import { currentDraft, draftStatus, startDraft, stopDraft, stopRunningDrafts } from './drafting';
import { listRuns } from './generate';
import { hoursLookup, hoursRoutes } from './hours';
import { locationRoutes } from './locations';
import { ruleRoutes } from './rules';
import { loadRoster, settingsRoutes } from './settings';
import {
  breachesFor,
  chooseBusiness,
  findClashes,
  listShifts,
  loadShift,
  ShiftService,
  shiftLabel,
  withWarnings,
} from './shifts';

const idParams = z.object({ id: z.uuid() });
const runParams = z.object({ id: z.uuid(), runId: z.uuid() });
const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const unassignQuery = z.object({ reopen: z.enum(['true', 'false']).default('false') });
const adminShiftsQuery = z.object({
  from: z.string(),
  to: z.string(),
  shopId: z.uuid().optional(),
});
const myShiftsQuery = z.object({ from: z.string().optional(), to: z.string().optional() });

async function shopTimezone(ctx: AppContext, shopId: string | null): Promise<string> {
  if (!shopId) return tzOr(null);
  const [shop] = await ctx.db
    .select({ timezone: shops.timezone })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  if (!shop) throw badRequest('Unknown shop');
  return shop.timezone;
}

export function rosteringRoutes(app: FastifyInstance, ctx: AppContext, realtime: RealtimeApi) {
  const service = new ShiftService(ctx);
  settingsRoutes(app, ctx, realtime);
  locationRoutes(app, ctx, realtime);
  availabilityRoutes(app, ctx);
  availabilityRequestRoutes(app, ctx);
  hoursRoutes(app, ctx);
  calendarRoutes(app, ctx);
  ruleRoutes(app, ctx);
  coverRoutes(app, ctx);
  // Shutting down: drafts in progress stop and save the best they have.
  app.addHook('onClose', () => stopRunningDrafts(ctx));

  // ─── Roster builder (admins) ──────────────────────────────────────────────

  /** A roster's shifts for a date range, with availability warnings. */
  app.get('/rosters/:id/shifts', async (req): Promise<ShiftDto[]> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const range = parse(dateRangeQuerySchema, req.query);
    const roster = await loadRoster(ctx.db, id);
    if (!canViewRoster(actor, roster)) throw forbidden();
    const bounds = rangeBounds(range.from, range.to, await shopTimezone(ctx, roster.shopId));
    const list = await listShifts(
      ctx.db,
      and(
        eq(shifts.rosterId, id),
        ne(shifts.status, 'cancelled'),
        gte(shifts.startsAt, bounds.from),
        lt(shifts.startsAt, bounds.to),
      ),
    );
    return withWarnings(ctx.db, list);
  });

  /** Every roster's shifts in a range, for admins' cross-roster view ("who's on"). */
  app.get('/shifts', async (req): Promise<ShiftDto[]> => {
    const actor = requireActor(req);
    const q = parse(adminShiftsQuery, req.query);
    const range = parse(dateRangeQuerySchema, { from: q.from, to: q.to });
    const scope = actor.scopeOf('roster.view');
    const manage = actor.scopeOf('roster.manage');
    const shopsAllowed =
      scope === 'all' || manage === 'all'
        ? 'all'
        : [...new Set([...(scope === 'none' ? [] : scope), ...(manage === 'none' ? [] : manage)])];
    if (shopsAllowed !== 'all' && shopsAllowed.length === 0) throw forbidden();
    if (q.shopId && shopsAllowed !== 'all' && !shopsAllowed.includes(q.shopId)) throw forbidden();
    const bounds = rangeBounds(range.from, range.to, await shopTimezone(ctx, q.shopId ?? null));
    const shopFilter = q.shopId
      ? eq(shifts.shopId, q.shopId)
      : shopsAllowed === 'all'
        ? undefined
        : inArray(shifts.shopId, shopsAllowed);
    const list = await listShifts(
      ctx.db,
      and(
        ne(shifts.status, 'cancelled'),
        gte(shifts.startsAt, bounds.from),
        lt(shifts.startsAt, bounds.to),
        shopFilter,
      ),
    );
    return withWarnings(ctx.db, list);
  });

  app.post('/rosters/:id/shifts', async (req, reply) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(createShiftSchema, req.body);
    const roster = await loadRoster(ctx.db, id);
    const shopId =
      roster.kind === 'shop' ? roster.shopId : input.shopId === undefined ? roster.shopId : input.shopId;
    if (!actor.can('roster.manage', shopId)) throw forbidden();
    const tz = await shopTimezone(ctx, shopId);
    const { startsAt, endsAt } = shiftInstants(input.date, input.start, input.end, tz);

    const shiftId = newId();
    await ctx.db.transaction(async (tx) => {
      await tx.insert(shifts).values({
        id: shiftId,
        rosterId: id,
        shopId,
        startsAt,
        endsAt,
        notes: input.notes,
        open: input.assignee ? false : input.open,
        createdBy: actor.id,
      });
      await logChange(tx, { rosterId: id, shiftId, actorId: actor.id, action: 'created' });
    });

    if (input.assignee) {
      try {
        await service.assign(actor, await loadShift(ctx.db, shiftId), input.assignee);
      } catch (err) {
        await ctx.db.delete(shifts).where(eq(shifts.id, shiftId));
        throw err;
      }
    }
    const [dto] = await withWarnings(ctx.db, [(await loadShift(ctx.db, shiftId)).dto]);
    return reply.code(201).send(dto);
  });

  app.patch('/shifts/:id', async (req) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(updateShiftSchema, req.body);
    const target = await loadShift(ctx.db, id);
    if (!actor.can('roster.manage', target.shopId)) throw forbidden();
    if (target.row.shift.status === 'cancelled') throw badRequest('This shift has been cancelled');

    const nextShop =
      target.roster.kind === 'shop' || input.shopId === undefined ? target.row.shift.shopId : input.shopId;
    if (nextShop !== target.row.shift.shopId && !actor.can('roster.manage', nextShop)) throw forbidden();
    const date = input.date ?? target.dto.date;
    const start = input.start ?? target.dto.start;
    const end = input.end ?? target.dto.end;
    if (end <= start) throw badRequest('A shift must end after it starts, on the same day');
    const { startsAt, endsAt } = shiftInstants(date, start, end, await shopTimezone(ctx, nextShop));

    await service.retime(actor, target, {
      startsAt,
      endsAt,
      shopId: nextShop,
      notes: input.notes === undefined ? target.row.shift.notes : input.notes,
      open: input.open ?? target.row.shift.open,
      locked: input.locked ?? target.row.shift.locked,
    });
    const [dto] = await withWarnings(ctx.db, [(await loadShift(ctx.db, id)).dto]);
    return dto;
  });

  app.delete('/shifts/:id', async (req, reply) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const target = await loadShift(ctx.db, id);
    if (!actor.can('roster.manage', target.shopId)) throw forbidden();
    await service.remove(actor, target);
    return reply.code(204).send();
  });

  app.put('/shifts/:id/assignment', async (req) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(assignSchema, req.body);
    const target = await loadShift(ctx.db, id);
    if (!actor.can('roster.manage', target.shopId)) throw forbidden();
    await service.assign(actor, target, input);
    const [dto] = await withWarnings(ctx.db, [(await loadShift(ctx.db, id)).dto]);
    return dto;
  });

  /**
   * Takes the person off a shift. Not available to vendors (they ask for cover instead); on a
   * published shift it needs Override allocations.
   */
  app.delete('/shifts/:id/assignment', async (req) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const { reopen } = parse(unassignQuery, req.query);
    const target = await loadShift(ctx.db, id);
    if (!actor.can('roster.manage', target.shopId)) throw forbidden();
    await service.unassign(actor, target, reopen === 'true');
    const [dto] = await withWarnings(ctx.db, [(await loadShift(ctx.db, id)).dto]);
    return dto;
  });

  app.get('/shifts/:id/candidates', async (req) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const target = await loadShift(ctx.db, id);
    if (!actor.can('roster.manage', target.shopId)) throw forbidden();
    return service.candidates(target, hoursLookup(ctx.db));
  });

  /** Publishes the roster's drafts in a date range and tells each person about their shifts. */
  app.post('/rosters/:id/publish', async (req): Promise<PublishResultDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const range = parse(publishSchema, req.body);
    const roster = await loadRoster(ctx.db, id);
    if (!actor.can('roster.manage', roster.shopId)) throw forbidden();
    const bounds = rangeBounds(range.from, range.to, await shopTimezone(ctx, roster.shopId));

    const published = await ctx.db.transaction(async (tx) => {
      const rows = await tx
        .update(shifts)
        .set({ status: 'published', publishedAt: new Date(), updatedAt: new Date() })
        .where(
          and(
            eq(shifts.rosterId, id),
            eq(shifts.status, 'draft'),
            gte(shifts.startsAt, bounds.from),
            lt(shifts.startsAt, bounds.to),
          ),
        )
        .returning({ id: shifts.id });
      if (rows.length) {
        await logChange(tx, {
          rosterId: id,
          actorId: actor.id,
          action: 'published',
          detail: { from: range.from, to: range.to, count: rows.length },
        });
      }
      return rows.map((r) => r.id);
    });
    if (published.length === 0) return { published: 0, notified: 0 };

    const dtos = await listShifts(ctx.db, inArray(shifts.id, published));
    const byPerson = new Map<string, ShiftDto[]>();
    for (const d of dtos) {
      if (!d.assignee) continue;
      const list = byPerson.get(d.assignee.user.id) ?? [];
      list.push(d);
      byPerson.set(d.assignee.user.id, list);
    }
    for (const [userId, mine] of byPerson) {
      const first = mine.slice(0, 3).map(shiftLabel).join('; ');
      const more = mine.length > 3 ? ` and ${mine.length - 3} more` : '';
      await notifyUsers(ctx, [userId], {
        type: 'shift.published',
        title: mine.length === 1 ? 'New shift published' : `${mine.length} new shifts published`,
        body: `${first}${more}. Please acknowledge them in My shifts.`,
        data: { shiftIds: mine.map((d) => d.id), rosterId: id },
      });
    }
    return { published: published.length, notified: byPerson.size };
  });

  /**
   * Starts drafting the roster for a date range with the rostering engine, in the background.
   * Replaces unlocked drafts, keeps published and locked shifts, publishes nothing. One draft
   * per roster at a time. Answers once the engine starts, with where it's got to; follow it at
   * /rosters/:id/runs/:runId/status.
   */
  app.post(
    '/rosters/:id/generate',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply): Promise<DraftProgressDto> => {
      const actor = requireActor(req);
      const { id } = parse(idParams, req.params);
      const input = parse(generateSchema, req.body);
      const roster = await loadRoster(ctx.db, id);
      if (!actor.can('roster.manage', roster.shopId)) throw forbidden();
      return reply.code(202).send(await startDraft(ctx, actor, roster, input));
    },
  );
  /**
   * Drafts the rest of a block: from today (or the block's start) to its last day, in parts of up
   * to four weeks, one after another in the background. Follow it like any other draft.
   */
  app.post(
    '/rosters/:id/generate-block',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req, reply): Promise<DraftProgressDto> => {
      const actor = requireActor(req);
      const { id } = parse(idParams, req.params);
      const input = parse(generateBlockSchema, req.body);
      const roster = await loadRoster(ctx.db, id);
      if (!actor.can('roster.manage', roster.shopId)) throw forbidden();
      const [block] = await ctx.db.select().from(blocks).where(eq(blocks.id, input.blockId)).limit(1);
      if (!block || block.shopId !== roster.shopId) throw notFound('Block not found');
      const [shop] = await ctx.db
        .select({ timezone: shops.timezone })
        .from(shops)
        .where(eq(shops.id, block.shopId));
      const today = todayIn(tzOr(shop?.timezone ?? null));
      // Dates as text sort in date order: the later of today and the block's start.
      const from = [today, block.startsOn].sort()[1] ?? today;
      const parts = draftParts(from, block.endsOn);
      const first = parts[0];
      const last = parts[parts.length - 1];
      if (!first || !last) throw badRequest('This block has finished');
      const draft = {
        from: first.from,
        to: last.to,
        minShiftMinutes: input.minShiftMinutes,
        maxShiftMinutes: input.maxShiftMinutes,
      };
      return reply.code(202).send(await startDraft(ctx, actor, roster, draft, parts));
    },
  );

  /** The draft being made for this roster now, if any: so a page opened later can follow it. */
  app.get('/rosters/:id/drafting', async (req): Promise<{ progress: DraftProgressDto | null }> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const roster = await loadRoster(ctx.db, id);
    if (!actor.can('roster.manage', roster.shopId)) throw forbidden();
    return { progress: await currentDraft(ctx, roster.id) };
  });

  /** How a background draft is going, or how it ended. Pages check once a second while it runs. */
  app.get('/rosters/:id/runs/:runId/status', async (req): Promise<DraftStatusDto> => {
    const actor = requireActor(req);
    const { id, runId } = parse(runParams, req.params);
    const roster = await loadRoster(ctx.db, id);
    if (!actor.can('roster.manage', roster.shopId)) throw forbidden();
    return draftStatus(ctx, roster.id, runId);
  });

  /** Stops a draft early: it keeps the best draft found so far, or changes nothing if none yet. */
  app.post('/rosters/:id/runs/:runId/stop', async (req): Promise<DraftStatusDto> => {
    const actor = requireActor(req);
    const { id, runId } = parse(runParams, req.params);
    const roster = await loadRoster(ctx.db, id);
    if (!actor.can('roster.manage', roster.shopId)) throw forbidden();
    return stopDraft(ctx, roster.id, runId);
  });

  /**
   * A roster's shifts for a date range as a spreadsheet (CSV): when, where, who, for which
   * business, draft or published, confirmed or not. For admins who can see the roster; recorded.
   */
  app.get('/rosters/:id/export', async (req) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const range = parse(dateRangeQuerySchema, req.query);
    const roster = await loadRoster(ctx.db, id);
    if (!canViewRoster(actor, roster)) throw forbidden();
    const tz = await shopTimezone(ctx, roster.shopId);
    const bounds = rangeBounds(range.from, range.to, tz);
    const list = await listShifts(
      ctx.db,
      and(
        eq(shifts.rosterId, roster.id),
        ne(shifts.status, 'cancelled'),
        gte(shifts.startsAt, bounds.from),
        lt(shifts.startsAt, bounds.to),
      ),
    );
    const rows: (string | number)[][] = [
      [
        'Date',
        'Day',
        'Start',
        'End',
        'Hours',
        'Roster',
        'Shop',
        'Person',
        'Business',
        'Status',
        'Confirmed',
        'Hours count at',
        'How',
        'Notes',
      ],
      ...list.map((s) => {
        const a = s.assignee;
        return [
          s.date,
          WEEKDAY_NAMES[weekdayOf(s.date) - 1] ?? '',
          s.start,
          s.end,
          Math.round((s.minutes / 60) * 100) / 100,
          s.roster.name,
          s.shop?.name ?? '',
          a?.user.name ?? '',
          a?.business?.name ?? '',
          s.status === 'published' ? 'Published' : 'Draft',
          a && s.status === 'published' ? (a.acknowledgedAt ? 'Yes' : 'No') : '',
          a?.creditedShop?.name ?? '',
          a ? ASSIGNMENT_SOURCE_LABELS[a.source] : 'Nobody on it',
          s.notes ?? '',
        ];
      }),
    ];
    await audit(
      ctx.db,
      actor,
      {
        action: 'export.roster',
        summary: `Exported ${roster.name} for ${range.from} to ${range.to}`,
        target: { type: 'roster', id: roster.id, name: roster.name },
      },
      req,
    );
    const slug = roster.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    return { fileName: `roster-${slug}-${range.from}-to-${range.to}.csv`, csv: toCsv(rows) };
  });

  /** Recent automatic drafts for a roster, newest first. */
  app.get('/rosters/:id/runs', async (req): Promise<RosterRunDto[]> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const roster = await loadRoster(ctx.db, id);
    if (!actor.can('roster.manage', roster.shopId)) throw forbidden();
    return listRuns(ctx, roster.id);
  });

  /**
   * Creates empty draft shifts from the shop's opening hours (one per staff member) for each
   * date in the range that has no shifts yet. A quick start for a manual roster.
   */
  app.post('/rosters/:id/fill', async (req): Promise<FillResultDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const range = parse(fillSchema, req.body);
    const roster = await loadRoster(ctx.db, id);
    if (!roster.shopId) throw badRequest('Only rosters linked to a shop can be filled from opening hours');
    if (!actor.can('roster.manage', roster.shopId)) throw forbidden();
    const tz = await shopTimezone(ctx, roster.shopId);

    const weekly = await ctx.db.select().from(openingHours).where(eq(openingHours.shopId, roster.shopId));
    const overrides = await ctx.db
      .select()
      .from(openingHourOverrides)
      .where(
        and(
          eq(openingHourOverrides.shopId, roster.shopId),
          gte(openingHourOverrides.date, range.from),
          sql`${openingHourOverrides.date} <= ${range.to}`,
        ),
      );
    const bounds = rangeBounds(range.from, range.to, tz);
    const existing = await listShifts(
      ctx.db,
      and(
        eq(shifts.rosterId, id),
        ne(shifts.status, 'cancelled'),
        gte(shifts.startsAt, bounds.from),
        lt(shifts.startsAt, bounds.to),
      ),
    );
    const datesWithShifts = new Set(existing.map((s) => s.date));

    const rows: (typeof shifts.$inferInsert)[] = [];
    const skippedDates: string[] = [];
    for (const date of dateRange(range.from, range.to)) {
      if (datesWithShifts.has(date)) {
        skippedDates.push(date);
        continue;
      }
      const day = openingOn(weekly, overrides, date);
      if (!day) continue;
      const { startsAt, endsAt } = shiftInstants(date, day.opensAt, day.closesAt, tz);
      for (let i = 0; i < day.staff; i++) {
        rows.push({
          id: newId(),
          rosterId: id,
          shopId: roster.shopId,
          startsAt,
          endsAt,
          createdBy: actor.id,
        });
      }
    }
    if (rows.length) {
      await ctx.db.transaction(async (tx) => {
        await tx.insert(shifts).values(rows);
        await logChange(tx, {
          rosterId: id,
          actorId: actor.id,
          action: 'filled',
          detail: { from: range.from, to: range.to, count: rows.length },
        });
      });
    }
    return { created: rows.length, skippedDates };
  });

  // ─── Vendors ──────────────────────────────────────────────────────────────

  /**
   * All of the person's published shifts across every roster, oldest first. Defaults to the
   * last fortnight and the next eleven weeks (the longest range the schema allows).
   */
  app.get('/me/shifts', async (req): Promise<ShiftDto[]> => {
    const actor = requireActor(req);
    const q = parse(myShiftsQuery, req.query);
    const today = todayIn(tzOr(null));
    const range = parse(dateRangeQuerySchema, {
      from: q.from ?? addDays(today, -14),
      to: q.to ?? addDays(today, 76),
    });
    const bounds = rangeBounds(range.from, range.to, tzOr(null));
    const mine = await listShifts(
      ctx.db,
      and(
        eq(shiftAssignments.userId, actor.id),
        eq(shifts.status, 'published'),
        gte(shifts.startsAt, bounds.from),
        lt(shifts.startsAt, bounds.to),
      ),
    );
    if (mine.length === 0) return mine;
    // Who else is on each roster those days, for handovers.
    const others = await listShifts(
      ctx.db,
      and(
        inArray(shifts.rosterId, [...new Set(mine.map((s) => s.roster.id))]),
        eq(shifts.status, 'published'),
        ne(shiftAssignments.userId, actor.id),
        gte(shifts.startsAt, bounds.from),
        lt(shifts.startsAt, bounds.to),
      ),
    );
    const byDay = new Map<string, CoworkerDto[]>();
    for (const o of others) {
      if (!o.assignee) continue;
      const key = `${o.roster.id} ${o.date}`;
      byDay.set(key, [...(byDay.get(key) ?? []), { user: o.assignee.user, start: o.start, end: o.end }]);
    }
    return mine.map((s) => ({ ...s, coworkers: byDay.get(`${s.roster.id} ${s.date}`) ?? [] }));
  });

  app.post('/me/shifts/acknowledge', async (req, reply) => {
    const actor = requireActor(req);
    const { shiftIds } = parse(acknowledgeSchema, req.body);
    await ctx.db
      .update(shiftAssignments)
      .set({ acknowledgedAt: new Date() })
      .where(
        and(
          eq(shiftAssignments.userId, actor.id),
          eq(shiftAssignments.status, 'active'),
          isNull(shiftAssignments.acknowledgedAt),
          inArray(shiftAssignments.shiftId, shiftIds),
          inArray(
            shiftAssignments.shiftId,
            ctx.db.select({ id: shifts.id }).from(shifts).where(eq(shifts.status, 'published')),
          ),
        ),
      );
    return reply.code(204).send();
  });

  /** Open shifts on rosters the person can claim from, with how each fits their availability. */
  app.get('/me/open-shifts', async (req): Promise<OpenShiftDto[]> => {
    const actor = requireActor(req);
    const { claimable } = await vendorRosterAccess(ctx.db, actor);
    if (claimable.size === 0) return [];
    const list = await listShifts(
      ctx.db,
      and(
        inArray(shifts.rosterId, [...claimable]),
        eq(shifts.status, 'published'),
        eq(shifts.open, true),
        isNull(shiftAssignments.id),
        gt(shifts.startsAt, new Date()),
      ),
    );
    const lookup = await loadAvailability(
      ctx.db,
      [actor.id],
      list.map((s) => s.date),
    );
    // The business each would count for, as claiming would choose it.
    const businessAt = new Map<string | null, string | null>();
    for (const shopId of new Set(list.map((s) => s.shop?.id ?? null))) {
      businessAt.set(shopId, await chooseBusiness(ctx.db, actor.id, null, shopId));
    }
    const broken = await breachesFor(
      ctx.db,
      list.map((s) => ({
        shift: s,
        userId: actor.id,
        businessId: businessAt.get(s.shop?.id ?? null) ?? null,
      })),
    );
    const out: OpenShiftDto[] = [];
    for (const [i, s] of list.entries()) {
      const { fit, note } = fitFor(lookup.on(actor.id, s.date), s.date, s.start, s.end);
      const clash = await findClashes(ctx.db, [actor.id], new Date(s.startsAt), new Date(s.endsAt), s.id);
      out.push({ ...s, fit, fitNote: note, clash: clash.size > 0, rules: broken[i]?.rules ?? [] });
    }
    return out;
  });

  app.post('/shifts/:id/claim', async (req) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const target = await loadShift(ctx.db, id);
    const { claimable } = await vendorRosterAccess(ctx.db, actor);
    if (!claimable.has(target.roster.id)) throw forbidden("You can't claim shifts on this roster");
    await service.claim(actor, target);
    return (await loadShift(ctx.db, id)).dto;
  });
}
