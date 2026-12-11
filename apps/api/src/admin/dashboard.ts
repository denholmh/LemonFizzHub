import {
  addDays,
  type DashboardDto,
  DEFAULT_TIMEZONE,
  DOCUMENT_WARNING_DAYS,
  documentName,
  documentStatus,
  OPEN_COVER_STATUSES,
  todayIn,
  utcToZoned,
} from '@lemonfizz/shared';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Actor } from '../access/actor';
import { renewalCounts } from '../agreements/renewals';
import { rentForBlock } from '../agreements/routes';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import {
  agreements,
  agreementTypes,
  announcementReceipts,
  announcements,
  applications,
  businessDocuments,
  businesses,
  businessShops,
  coverRequests,
  formAssignments,
  formResponses,
  rosters,
  shiftAssignments,
  shifts,
  shops,
  spaces,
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
/** Agreements, renewals, spaces and documents: confidential vendor records. */
const seesRecords = (actor: Actor, shopId: string) =>
  actor.can('agreements.manage', shopId) || actor.can('people.view_confidential', shopId);
/** A business booked this far past its required hours counts as more than its share. */
const OVER_MINUTES = 120;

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
      (s) =>
        seesHours(actor, s.id) ||
        actor.can('roster.manage', s.id) ||
        seesMoney(actor, s.id) ||
        seesRecords(actor, s.id),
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
    let hoursOver: DashboardDto['hoursOver'] = null;
    const hourShops = allShops.filter((s) => seesHours(actor, s.id) && inFocus(s.id));
    if (hourShops.length) {
      hoursShort = [];
      hoursOver = [];
      for (const shop of hourShops) {
        const block = await blockOn(db, shop.id, todayIn(tzOr(shop.timezone)));
        if (!block) continue;
        const report = await hoursReport(db, block);
        const booked = (r: (typeof report.rows)[number]) =>
          r.completedMinutes + r.allocatedMinutes + r.draftMinutes;
        // Uneven shares: only worth showing where someone else at the shop is short.
        const anyShort = report.rows.some((r) => r.requiredMinutes !== null && booked(r) < r.requiredMinutes);
        for (const r of report.rows) {
          if (r.requiredMinutes === null || !anyShort) continue;
          if (booked(r) - r.requiredMinutes < OVER_MINUTES) continue;
          hoursOver.push({
            business: r.business,
            shop: { id: shop.id, name: shop.name },
            block: { id: block.id, name: block.name },
            requiredMinutes: r.requiredMinutes,
            bookedMinutes: booked(r),
            overMinutes: booked(r) - r.requiredMinutes,
          });
        }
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
      hoursOver.sort((a, b) => b.overMinutes - a.overMinutes);
      hoursOver = hoursOver.slice(0, 8);
    }

    // ── Agreements: unsigned, renewals coming up, empty spaces, documents running out ──
    let unsigned: DashboardDto['unsigned'] = null;
    let renewals: DashboardDto['renewals'] = null;
    let vacancies: DashboardDto['vacancies'] = null;
    let documents: DashboardDto['documents'] = null;
    const recordShops = allShops.filter((s) => seesRecords(actor, s.id) && inFocus(s.id));
    if (recordShops.length) {
      const ids = recordShops.map((s) => s.id);
      const today = todayIn(DEFAULT_TIMEZONE);
      const manageShops = ids.filter((id) => actor.can('agreements.manage', id));
      if (manageShops.length) {
        const waiting = await db
          .select({
            id: agreements.id,
            businessId: agreements.businessId,
            businessName: businesses.name,
            type: agreementTypes.name,
            shopId: agreements.shopId,
            shopName: shops.name,
            requestedAt: agreements.signatureRequestedAt,
          })
          .from(agreements)
          .innerJoin(businesses, eq(businesses.id, agreements.businessId))
          .innerJoin(agreementTypes, eq(agreementTypes.id, agreements.typeId))
          .innerJoin(shops, eq(shops.id, agreements.shopId))
          .where(
            and(
              inArray(agreements.shopId, manageShops),
              isNotNull(agreements.signatureRequestedAt),
              isNull(agreements.signedAt),
              ne(agreements.status, 'ended'),
            ),
          )
          .orderBy(asc(agreements.signatureRequestedAt))
          .limit(8);
        unsigned = waiting.map((w) => ({
          id: w.id,
          business: { id: w.businessId, name: w.businessName },
          type: w.type,
          shop: { id: w.shopId, name: w.shopName },
          requestedAt: w.requestedAt?.toISOString() ?? '',
        }));
      }
      renewals = await renewalCounts(db, ids);

      const free = await db
        .select({ shopId: spaces.shopId, label: spaces.label })
        .from(spaces)
        .where(
          and(
            inArray(spaces.shopId, ids),
            eq(spaces.outOfUse, false),
            sql`not exists (select 1 from ${agreements} where ${agreements.spaceId} = ${spaces.id}
              and ${agreements.status} = 'active' and ${agreements.startsOn} <= ${today}
              and (${agreements.endsOn} is null or ${agreements.endsOn} >= ${today}))`,
          ),
        )
        .orderBy(asc(spaces.label));
      vacancies = recordShops
        .map((s) => ({
          shop: { id: s.id, name: s.name },
          spaces: free.filter((f) => f.shopId === s.id).map((f) => f.label),
        }))
        .filter((v) => v.spaces.length > 0);

      const docShops = ids.filter(
        (id) => actor.can('people.view_confidential', id) || actor.can('agreements.manage', id),
      );
      const holders = await db
        .selectDistinct({ id: businessShops.businessId })
        .from(businessShops)
        .where(inArray(businessShops.shopId, docShops));
      const due = holders.length
        ? await db
            .select({ d: businessDocuments, businessName: businesses.name })
            .from(businessDocuments)
            .innerJoin(businesses, eq(businesses.id, businessDocuments.businessId))
            .where(
              and(
                inArray(
                  businessDocuments.businessId,
                  holders.map((h) => h.id),
                ),
                ne(businesses.status, 'former'),
                isNotNull(businessDocuments.expiresOn),
                lte(businessDocuments.expiresOn, addDays(today, DOCUMENT_WARNING_DAYS)),
              ),
            )
            .orderBy(asc(businessDocuments.expiresOn))
            .limit(8)
        : [];
      documents = due.map(({ d, businessName }) => ({
        id: d.id,
        business: { id: d.businessId, name: businessName },
        name: documentName(d),
        expiresOn: d.expiresOn ?? today,
        status: documentStatus(d.expiresOn, today) === 'expired' ? 'expired' : 'expiring',
      }));
    }

    // ── Applications waiting for a decision ──
    let waitingApplications: DashboardDto['applications'] = null;
    const peopleScope = actor.scopeOf('people.manage');
    if (peopleScope !== 'none') {
      const rows = await db
        .select({ shopIds: applications.shopIds })
        .from(applications)
        .where(eq(applications.status, 'new'));
      waitingApplications = rows.filter(
        (r) =>
          peopleScope === 'all' ||
          r.shopIds.length === 0 ||
          r.shopIds.some((s) => peopleScope.includes(s) && inFocus(s)),
      ).length;
    }

    // ── Announcements waiting to be acknowledged, last month ──
    let unacknowledged: DashboardDto['unacknowledged'] = null;
    if (actor.scopeOf('announcements.publish') !== 'none') {
      const since = new Date(now.getTime() - 30 * DAY_MS);
      const rows = await db
        .select({
          id: announcements.id,
          title: announcements.title,
          recipients: sql<number>`count(${announcementReceipts.userId})::int`,
          acknowledged: sql<number>`count(${announcementReceipts.acknowledgedAt})::int`,
        })
        .from(announcements)
        .innerJoin(announcementReceipts, eq(announcementReceipts.announcementId, announcements.id))
        .where(
          and(
            eq(announcements.requiresAck, true),
            gte(announcements.sentAt, since),
            or(isNull(announcements.expiresAt), gte(announcements.expiresAt, now)),
          ),
        )
        .groupBy(announcements.id, announcements.title, announcements.sentAt)
        .orderBy(desc(announcements.sentAt));
      unacknowledged = rows.filter((r) => r.acknowledged < r.recipients).slice(0, 5);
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
      hoursOver,
      unsigned,
      renewals,
      vacancies,
      documents,
      unacknowledged,
      applications: waitingApplications,
      rent,
      forms,
      tasks: taskList,
    };
  });
}
