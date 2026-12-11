import { type DashboardDto, OPEN_COVER_STATUSES, todayIn, utcToZoned } from '@lemonfizz/shared';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Actor } from '../access/actor';
import { rentForBlock } from '../agreements/routes';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import {
  coverRequests,
  formAssignments,
  formResponses,
  rosters,
  shiftAssignments,
  shifts,
  shops,
  taskAssignments,
  tasks,
} from '../db/schema';
import { forbidden, parse } from '../lib/errors';
import { tzOr } from '../rostering/common';
import { blockOn, hoursReport } from '../rostering/hours';

const DAY_MS = 24 * 60 * 60 * 1000;
const dashboardQuery = z.object({ shopId: z.uuid().optional() });

const seesRoster = (actor: Actor, shopId: string | null) =>
  actor.can('roster.view', shopId) || actor.can('roster.manage', shopId);
const seesHours = (actor: Actor, shopId: string | null) =>
  actor.can('hours.manage', shopId) || seesRoster(actor, shopId);
const seesMoney = (actor: Actor, shopId: string) =>
  actor.can('agreements.manage', shopId) || actor.can('finance.view', shopId);

export function dashboardRoutes(app: FastifyInstance, ctx: AppContext) {
  const db = ctx.db;

  /**
   * What needs attention across the admin's shops: the Today page for admins. `shopId` narrows
   * the roster, cover and hours panels to one shop.
   */
  app.get('/dashboard', async (req): Promise<DashboardDto> => {
    const actor = requireActor(req);
    if (!actor.isAdmin) throw forbidden();
    const { shopId: focus } = parse(dashboardQuery, req.query);
    const now = new Date();
    const allShops = await db.select().from(shops).where(eq(shops.active, true)).orderBy(asc(shops.name));
    const mine = allShops.filter(
      (s) => seesHours(actor, s.id) || actor.can('roster.manage', s.id) || seesMoney(actor, s.id),
    );
    if (focus && !mine.some((s) => s.id === focus)) throw forbidden("You don't look after that shop");
    const inFocus = (shopId: string | null) => !focus || shopId === focus;
    const rosterShops = allShops.filter((s) => seesRoster(actor, s.id));
    const anyRosters = rosterShops.length > 0 || seesRoster(actor, null);

    // ── Shifts with nobody on them, next fortnight ──
    let unfilled: DashboardDto['unfilled'] = null;
    if (anyRosters) {
      const rows = await db
        .select({
          id: shifts.id,
          startsAt: shifts.startsAt,
          endsAt: shifts.endsAt,
          shopId: sql<string | null>`coalesce(${shifts.shopId}, ${rosters.shopId})`,
          rosterId: rosters.id,
          rosterName: rosters.name,
        })
        .from(shifts)
        .innerJoin(rosters, eq(rosters.id, shifts.rosterId))
        .where(
          and(
            ne(shifts.status, 'cancelled'),
            gte(shifts.startsAt, now),
            lt(shifts.startsAt, new Date(now.getTime() + 14 * DAY_MS)),
            sql`not exists (select 1 from ${shiftAssignments} where ${shiftAssignments.shiftId} = ${shifts.id} and ${shiftAssignments.status} = 'active')`,
          ),
        )
        .orderBy(asc(shifts.startsAt));
      const visible = rows.filter((r) => seesRoster(actor, r.shopId) && inFocus(r.shopId));
      unfilled = {
        count: visible.length,
        shifts: visible.slice(0, 6).map((r) => {
          const shop = allShops.find((s) => s.id === r.shopId);
          const tz = tzOr(shop?.timezone);
          const start = utcToZoned(r.startsAt, tz);
          return {
            id: r.id,
            roster: { id: r.rosterId, name: r.rosterName },
            shop: shop ? { id: shop.id, name: shop.name } : null,
            date: start.date,
            start: start.time,
            end: utcToZoned(r.endsAt, tz).time,
          };
        }),
      };
    }

    // ── Published shifts in the next week not yet confirmed ──
    let unconfirmed: DashboardDto['unconfirmed'] = null;
    if (anyRosters) {
      const rows = await db
        .select({
          userId: shiftAssignments.userId,
          shopId: sql<string | null>`coalesce(${shifts.shopId}, ${rosters.shopId})`,
        })
        .from(shiftAssignments)
        .innerJoin(shifts, eq(shifts.id, shiftAssignments.shiftId))
        .innerJoin(rosters, eq(rosters.id, shifts.rosterId))
        .where(
          and(
            eq(shiftAssignments.status, 'active'),
            isNull(shiftAssignments.acknowledgedAt),
            eq(shifts.status, 'published'),
            gte(shifts.startsAt, now),
            lt(shifts.startsAt, new Date(now.getTime() + 7 * DAY_MS)),
          ),
        );
      const visible = rows.filter((r) => seesRoster(actor, r.shopId) && inFocus(r.shopId));
      unconfirmed = { shifts: visible.length, people: new Set(visible.map((r) => r.userId)).size };
    }

    // ── Cover waiting on someone ──
    let cover: DashboardDto['cover'] = null;
    if (allShops.some((s) => actor.can('roster.manage', s.id)) || actor.can('roster.manage', null)) {
      const rows = await db
        .select({
          deadline: coverRequests.deadline,
          shopId: sql<string | null>`coalesce(${shifts.shopId}, ${rosters.shopId})`,
        })
        .from(coverRequests)
        .innerJoin(shifts, eq(shifts.id, coverRequests.shiftId))
        .innerJoin(rosters, eq(rosters.id, shifts.rosterId))
        .where(inArray(coverRequests.status, OPEN_COVER_STATUSES));
      const visible = rows.filter((r) => actor.can('roster.manage', r.shopId) && inFocus(r.shopId));
      cover = { open: visible.length, overdue: visible.filter((r) => r.deadline < now).length };
    }

    // ── Hours short in each shop's current block ──
    let hoursShort: DashboardDto['hoursShort'] = null;
    const hourShops = allShops.filter((s) => seesHours(actor, s.id) && inFocus(s.id));
    if (hourShops.length) {
      hoursShort = [];
      for (const shop of hourShops) {
        const block = await blockOn(db, shop.id, todayIn(tzOr(shop.timezone)));
        if (!block) continue;
        const report = await hoursReport(db, block);
        for (const r of report.rows) {
          if (r.requiredMinutes === null) continue;
          const booked = r.completedMinutes + r.allocatedMinutes + r.draftMinutes;
          if (booked >= r.requiredMinutes) continue;
          hoursShort.push({
            business: r.business,
            shop: { id: shop.id, name: shop.name },
            block: { id: block.id, name: block.name },
            requiredMinutes: r.requiredMinutes,
            bookedMinutes: booked,
            shortMinutes: r.requiredMinutes - booked,
          });
        }
      }
      hoursShort.sort((a, b) => b.shortMinutes - a.shortMinutes);
      hoursShort = hoursShort.slice(0, 8);
    }

    // ── Rent still to pay in each shop's current block ──
    let rent: DashboardDto['rent'] = null;
    const moneyShops = allShops.filter((s) => seesMoney(actor, s.id) && inFocus(s.id));
    if (moneyShops.length) {
      rent = [];
      for (const shop of moneyShops) {
        const block = await blockOn(db, shop.id, todayIn(tzOr(shop.timezone)));
        if (!block) continue;
        const r = await rentForBlock(db, block.id);
        if (r.outstandingCents === 0) continue;
        rent.push({
          shop: { id: shop.id, name: shop.name },
          block: { id: block.id, name: block.name },
          outstandingCents: r.outstandingCents,
          businesses: r.rows.filter((row) => row.outstandingCents > 0).length,
        });
      }
    }

    // ── Forms and tasks ──
    let forms: DashboardDto['forms'] = null;
    let taskList: DashboardDto['tasks'] = null;
    if (actor.can('forms.manage')) {
      const open = await db
        .select({
          id: formAssignments.id,
          title: formAssignments.title,
          closesAt: formAssignments.closesAt,
          expected: sql<number>`count(${formResponses.id})::int`,
          answered: sql<number>`count(${formResponses.submittedAt})::int`,
        })
        .from(formAssignments)
        .leftJoin(formResponses, eq(formResponses.assignmentId, formAssignments.id))
        .where(
          and(
            isNotNull(formAssignments.sentAt),
            or(isNull(formAssignments.closesAt), gte(formAssignments.closesAt, now)),
          ),
        )
        .groupBy(formAssignments.id)
        .orderBy(desc(formAssignments.opensAt))
        .limit(50);
      forms = open
        .filter((f) => f.expected > 0)
        .map((f) => ({ ...f, closesAt: f.closesAt?.toISOString() ?? null }))
        .sort((a, b) => a.answered / a.expected - b.answered / b.expected)
        .slice(0, 5);

      const outstanding = await db
        .select({
          id: tasks.id,
          title: tasks.title,
          dueAt: tasks.dueAt,
          assigned: sql<number>`count(${taskAssignments.id})::int`,
          completed: sql<number>`count(${taskAssignments.completedAt})::int`,
        })
        .from(tasks)
        .leftJoin(taskAssignments, eq(taskAssignments.taskId, tasks.id))
        .where(gte(tasks.createdAt, new Date(now.getTime() - 60 * DAY_MS)))
        .groupBy(tasks.id)
        .orderBy(desc(tasks.createdAt))
        .limit(50);
      taskList = outstanding
        .filter((t) => t.completed < t.assigned)
        .map((t) => ({
          ...t,
          dueAt: t.dueAt?.toISOString() ?? null,
          overdue: t.dueAt !== null && t.dueAt < now,
        }))
        .sort(
          (a, b) =>
            Number(b.overdue) - Number(a.overdue) || (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999'),
        )
        .slice(0, 5);
    }

    return {
      shops: mine.map((s) => ({ id: s.id, name: s.name })),
      cover,
      unfilled,
      unconfirmed,
      hoursShort,
      rent,
      forms,
      tasks: taskList,
    };
  });
}
