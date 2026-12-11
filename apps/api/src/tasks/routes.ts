import {
  checkTaskSchema,
  DEFAULT_TIMEZONE,
  type MyTaskDto,
  type TaskDto,
  type TaskProgressDto,
  taskSchema,
  updateTaskSchema,
} from '@lemonfizz/shared';
import { and, desc, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Actor } from '../access/actor';
import { recipientsOf } from '../announcements/routes';
import { requireActor, requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import type { DbOrTx } from '../db/client';
import { businesses, taskAssignments, tasks, taskTargets, users } from '../db/schema';
import { audienceNames, businessesOf, expandTargets, membersOf, type Target } from '../lib/audience';
import { notFound, parse } from '../lib/errors';
import { newId } from '../lib/ids';
import type { NotifyQueue } from '../notifications/queue';
import { notifyUsers } from '../rostering/common';

const MANAGE = 'forms.manage' as const;
const idParams = z.object({ id: z.uuid() });
/** Finished tasks stay on people's lists this long. */
const KEEP_DONE_MS = 14 * 24 * 60 * 60 * 1000;
const REMIND_BEFORE_MS = 24 * 60 * 60 * 1000;

type TaskRow = typeof tasks.$inferSelect;
type Deps = { db: DbOrTx; notifyQueue: NotifyQueue };

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const whenWords = (d: Date) =>
  new Intl.DateTimeFormat('en-AU', {
    timeZone: DEFAULT_TIMEZONE,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(d);

/** Finished when every step is ticked; a task without steps is finished when it's ticked itself. */
const isComplete = (items: { id: string }[], done: string[]) =>
  items.length > 0 && items.every((i) => done.includes(i.id));

/** The people to tell about these assignments: the person, or a business's logins. */
async function peopleFor(db: DbOrTx, rows: { userId: string | null; businessId: string | null }[]) {
  const members = await membersOf(
    db,
    rows.flatMap((r) => (r.businessId ? [r.businessId] : [])),
  );
  return [...rows.flatMap((r) => (r.userId ? [r.userId] : [])), ...[...members.values()].flat()];
}

/** A day before a task is due, reminds whoever hasn't finished it. Run by the worker. */
export async function remindDueTasks(deps: Deps, now = new Date()): Promise<number> {
  const due = await deps.db
    .update(tasks)
    .set({ remindedAt: now })
    .where(
      and(
        isNull(tasks.remindedAt),
        gt(tasks.dueAt, now),
        lte(tasks.dueAt, new Date(now.getTime() + REMIND_BEFORE_MS)),
      ),
    )
    .returning();
  for (const t of due) {
    const waiting = await deps.db
      .select({ userId: taskAssignments.userId, businessId: taskAssignments.businessId })
      .from(taskAssignments)
      .where(and(eq(taskAssignments.taskId, t.id), isNull(taskAssignments.completedAt)));
    await notifyUsers(deps, await peopleFor(deps.db, waiting), {
      type: 'task.reminder',
      title: `Reminder: ${t.title}`,
      body: t.dueAt ? `Due ${whenWords(t.dueAt)}.` : 'Due soon.',
      data: { taskId: t.id },
    });
  }
  return due.length;
}

/**
 * Tasks that also go to people who join later (onboarding): anyone (or any business) now in the
 * audience who hasn't got it, and wasn't left out on purpose, gets it and is told. Runs every few
 * minutes in the worker, so nobody has to remember to send it.
 */
export async function addLateJoiners(
  deps: Deps,
  options: { onlyAgreementTypes?: boolean } = {},
): Promise<number> {
  const open = await deps.db.select().from(tasks).where(eq(tasks.autoAdd, true));
  let added = 0;
  for (const t of open) {
    const targets = await deps.db
      .select({ kind: taskTargets.kind, id: taskTargets.targetId, shopId: taskTargets.shopId })
      .from(taskTargets)
      .where(eq(taskTargets.taskId, t.id));
    // Straight after an agreement changes, only onboarding that follows agreements needs a look.
    if (options.onlyAgreementTypes && !targets.some((x) => x.kind === 'agreement_type')) continue;
    const audience: Target[] = targets.map((x) => ({ kind: x.kind, id: x.id, shopId: x.shopId }));
    const have = await deps.db
      .select({ userId: taskAssignments.userId, businessId: taskAssignments.businessId })
      .from(taskAssignments)
      .where(eq(taskAssignments.taskId, t.id));
    const skip = new Set([...t.autoSkip, ...have.map((a) => a.userId ?? a.businessId ?? '')]);
    const fresh =
      t.responder === 'person'
        ? [...(await recipientsOf(deps.db, await expandTargets(deps.db, audience)))]
            .filter((id) => !skip.has(id))
            .map((userId) => ({ userId, businessId: null }))
        : [...(await businessesOf(deps.db, audience))]
            .filter((id) => !skip.has(id))
            .map((businessId) => ({ userId: null, businessId }));
    if (fresh.length === 0) continue;
    const inserted = await deps.db
      .insert(taskAssignments)
      .values(fresh.map((a) => ({ id: newId(), taskId: t.id, ...a })))
      .onConflictDoNothing()
      .returning({ userId: taskAssignments.userId, businessId: taskAssignments.businessId });
    if (inserted.length === 0) continue;
    added += inserted.length;
    await notifyUsers(deps, await peopleFor(deps.db, inserted), {
      type: 'task.assigned',
      title: `Task: ${t.title}`,
      body: t.dueAt && t.dueAt > new Date() ? `Due ${whenWords(t.dueAt)}.` : 'Have a look when you can.',
      data: { taskId: t.id },
    });
  }
  return added;
}

export function taskRoutes(app: FastifyInstance, ctx: AppContext) {
  const db = ctx.db;

  async function namesOf(ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const rows = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, unique));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  async function taskDtos(rows: TaskRow[]): Promise<TaskDto[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const targets = await db
      .select({
        ownerId: taskTargets.taskId,
        kind: taskTargets.kind,
        targetId: taskTargets.targetId,
        shopId: taskTargets.shopId,
      })
      .from(taskTargets)
      .where(inArray(taskTargets.taskId, ids));
    const audience = await audienceNames(db, targets);
    const counts = await db
      .select({
        id: taskAssignments.taskId,
        assigned: sql<number>`count(*)::int`,
        completed: sql<number>`count(${taskAssignments.completedAt})::int`,
      })
      .from(taskAssignments)
      .where(inArray(taskAssignments.taskId, ids))
      .groupBy(taskAssignments.taskId);
    const creators = await namesOf(rows.flatMap((r) => (r.createdBy ? [r.createdBy] : [])));
    return rows.map((r) => {
      const c = counts.find((x) => x.id === r.id);
      return {
        id: r.id,
        title: r.title,
        description: r.description,
        items: r.items,
        dueAt: iso(r.dueAt),
        responder: r.responder,
        audience: audience.get(r.id) ?? [],
        createdBy: r.createdBy ? { id: r.createdBy, name: creators.get(r.createdBy) ?? '' } : null,
        createdAt: r.createdAt.toISOString(),
        assigned: c?.assigned ?? 0,
        completed: c?.completed ?? 0,
        autoAdd: r.autoAdd,
      };
    });
  }

  async function task(id: string) {
    const [row] = await db.select().from(tasks).where(eq(tasks.id, id)).limit(1);
    if (!row) throw notFound('Task not found');
    return row;
  }

  // ── Sending ────────────────────────────────────────────────────────────────

  app.post('/tasks', async (req, reply) => {
    const actor = requirePermission(req, MANAGE);
    const input = parse(taskSchema, req.body);
    const id = newId();
    const audience: Target[] = input.audience.map((t) => ({ kind: t.kind, id: t.id, shopId: t.shopId }));

    const reached =
      input.responder === 'person'
        ? [...(await recipientsOf(db, await expandTargets(db, audience)))].map((userId) => ({
            userId,
            businessId: null,
          }))
        : [...(await businessesOf(db, audience))].map((businessId) => ({ userId: null, businessId }));
    // Newcomers only: those already in the audience are left out, now and later.
    const newcomersOnly = input.autoAdd && input.newcomersOnly;
    const assignees = newcomersOnly ? [] : reached;

    await db.transaction(async (tx) => {
      await tx.insert(tasks).values({
        id,
        title: input.title,
        description: input.description,
        items: input.items,
        dueAt: input.dueAt ? new Date(input.dueAt) : null,
        responder: input.responder,
        createdBy: actor.id,
        autoAdd: input.autoAdd,
        autoSkip: newcomersOnly ? reached.map((a) => a.userId ?? a.businessId ?? '') : [],
      });
      await tx.insert(taskTargets).values(
        audience.map((t) => ({
          id: newId(),
          taskId: id,
          kind: t.kind,
          targetId: t.id,
          shopId: t.shopId ?? null,
        })),
      );
      if (assignees.length) {
        await tx.insert(taskAssignments).values(assignees.map((a) => ({ id: newId(), taskId: id, ...a })));
      }
    });

    await notifyUsers(ctx, await peopleFor(db, assignees), {
      type: 'task.assigned',
      title: `Task: ${input.title}`,
      body: input.dueAt ? `Due ${whenWords(new Date(input.dueAt))}.` : 'Have a look when you can.',
      data: { taskId: id },
    });
    const [dto] = await taskDtos([await task(id)]);
    return reply.code(201).send(dto);
  });

  app.get('/tasks', async (req) => {
    requirePermission(req, MANAGE);
    return taskDtos(await db.select().from(tasks).orderBy(desc(tasks.createdAt)).limit(200));
  });

  app.put('/tasks/:id', async (req) => {
    requirePermission(req, MANAGE);
    const { id } = parse(idParams, req.params);
    const before = await task(id);
    const input = parse(updateTaskSchema, req.body);
    const dueAt = input.dueAt ? new Date(input.dueAt) : null;
    const [row] = await db
      .update(tasks)
      .set({
        title: input.title,
        description: input.description,
        items: input.items,
        dueAt,
        ...(input.autoAdd !== undefined && { autoAdd: input.autoAdd }),
        updatedAt: new Date(),
        // A new due date earns a new reminder.
        remindedAt: dueAt?.getTime() === before.dueAt?.getTime() ? before.remindedAt : null,
      })
      .where(eq(tasks.id, id))
      .returning();
    if (!row) throw notFound('Task not found');

    // Steps may have been added or removed: ticks for removed steps go, and finished-ness is re-worked.
    const assignments = await db.select().from(taskAssignments).where(eq(taskAssignments.taskId, id));
    const ids = new Set(input.items.map((i) => i.id));
    for (const a of assignments) {
      const done = a.done.filter((d) => ids.has(d));
      const complete = input.items.length ? isComplete(input.items, done) : a.completedAt !== null;
      if (done.length === a.done.length && complete === (a.completedAt !== null)) continue;
      await db
        .update(taskAssignments)
        .set({
          done,
          completedAt: complete ? (a.completedAt ?? new Date()) : null,
          completedBy: complete ? a.completedBy : null,
          updatedAt: new Date(),
        })
        .where(eq(taskAssignments.id, a.id));
    }
    const [dto] = await taskDtos([row]);
    return dto;
  });

  app.delete('/tasks/:id', async (req, reply) => {
    requirePermission(req, MANAGE);
    const { id } = parse(idParams, req.params);
    const removed = await db.delete(tasks).where(eq(tasks.id, id)).returning({ id: tasks.id });
    if (removed.length === 0) throw notFound('Task not found');
    return reply.code(204).send();
  });

  app.get('/tasks/:id/progress', async (req): Promise<TaskProgressDto> => {
    requirePermission(req, MANAGE);
    const t = await task(parse(idParams, req.params).id);
    const rows = await db
      .select({
        a: taskAssignments,
        userName: users.name,
        businessName: businesses.name,
      })
      .from(taskAssignments)
      .leftJoin(users, eq(users.id, taskAssignments.userId))
      .leftJoin(businesses, eq(businesses.id, taskAssignments.businessId))
      .where(eq(taskAssignments.taskId, t.id));
    const finishers = await namesOf(rows.flatMap(({ a }) => (a.completedBy ? [a.completedBy] : [])));
    const [dto] = await taskDtos([t]);
    if (!dto) throw new Error('task vanished');
    return {
      task: dto,
      rows: rows
        .map(({ a, userName, businessName }) => ({
          assignee: a.userId
            ? { id: a.userId, name: userName ?? '' }
            : { id: a.businessId ?? '', name: businessName ?? '' },
          done: a.done,
          completedAt: iso(a.completedAt),
          completedBy: a.completedBy ? { id: a.completedBy, name: finishers.get(a.completedBy) ?? '' } : null,
        }))
        // Still to do first, by name; then finished, most recent first.
        .sort((x, y) =>
          !x.completedAt && !y.completedAt
            ? x.assignee.name.localeCompare(y.assignee.name)
            : !x.completedAt
              ? -1
              : !y.completedAt
                ? 1
                : (y.completedAt ?? '').localeCompare(x.completedAt ?? ''),
        ),
    };
  });

  // ── Doing ──────────────────────────────────────────────────────────────────

  const mine = (actor: Actor) =>
    or(
      eq(taskAssignments.userId, actor.id),
      actor.businessIds.length ? inArray(taskAssignments.businessId, actor.businessIds) : sql`false`,
    );

  async function myTasks(actor: Actor, onlyId?: string): Promise<MyTaskDto[]> {
    const rows = await db
      .select({ a: taskAssignments, t: tasks, businessName: businesses.name })
      .from(taskAssignments)
      .innerJoin(tasks, eq(tasks.id, taskAssignments.taskId))
      .leftJoin(businesses, eq(businesses.id, taskAssignments.businessId))
      .where(
        and(
          mine(actor),
          onlyId
            ? eq(taskAssignments.id, onlyId)
            : or(
                isNull(taskAssignments.completedAt),
                gt(taskAssignments.completedAt, new Date(Date.now() - KEEP_DONE_MS)),
              ),
        ),
      );
    const finishers = await namesOf(rows.flatMap(({ a }) => (a.completedBy ? [a.completedBy] : [])));
    return rows
      .map(({ a, t, businessName }) => ({
        id: a.id,
        taskId: t.id,
        title: t.title,
        description: t.description,
        items: t.items,
        dueAt: iso(t.dueAt),
        business: a.businessId ? { id: a.businessId, name: businessName ?? '' } : null,
        done: a.done,
        completedAt: iso(a.completedAt),
        completedBy: a.completedBy ? { id: a.completedBy, name: finishers.get(a.completedBy) ?? '' } : null,
      }))
      .sort(
        (x, y) =>
          Number(x.completedAt !== null) - Number(y.completedAt !== null) ||
          (x.completedAt
            ? (y.completedAt ?? '').localeCompare(x.completedAt)
            : (x.dueAt ?? '9999').localeCompare(y.dueAt ?? '9999')),
      );
  }

  app.get('/tasks/mine', async (req) => myTasks(requireActor(req)));

  app.post('/tasks/assigned/:id/check', async (req) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const { itemId, done } = parse(checkTaskSchema, req.body);
    const [current] = await myTasks(actor, id);
    if (!current) throw notFound('Task not found');

    let ticked = current.done;
    let complete: boolean;
    if (itemId === null) {
      // The whole task. With steps, that means all of them (or none).
      ticked = done ? current.items.map((i) => i.id) : [];
      complete = done;
    } else {
      if (!current.items.some((i) => i.id === itemId)) throw notFound('That step is no longer on the task');
      ticked = done ? [...new Set([...ticked, itemId])] : ticked.filter((d) => d !== itemId);
      complete = isComplete(current.items, ticked);
    }
    await db
      .update(taskAssignments)
      .set({
        done: ticked,
        completedAt: complete ? (current.completedAt ? new Date(current.completedAt) : new Date()) : null,
        completedBy: complete ? (current.completedBy?.id ?? actor.id) : null,
        updatedAt: new Date(),
      })
      .where(eq(taskAssignments.id, id));
    const [saved] = await myTasks(actor, id);
    return saved;
  });
}
