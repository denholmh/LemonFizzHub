import {
  answerFormSchema,
  answerText,
  checkAnswers,
  DEFAULT_TIMEZONE,
  type FormAssignmentDto,
  type FormDto,
  type FormResponsesDto,
  formSchema,
  type MyFormDto,
  sendFormSchema,
} from '@lemonfizz/shared';
import { and, desc, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Actor } from '../access/actor';
import { recipientsOf } from '../announcements/routes';
import { audit } from '../audit/log';
import { requireActor, requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import type { DbOrTx } from '../db/client';
import {
  businesses,
  formAssignments,
  formAssignmentTargets,
  formResponses,
  forms,
  users,
} from '../db/schema';
import { audienceNames, businessesOf, expandTargets, membersOf, type Target } from '../lib/audience';
import { toCsv } from '../lib/csv';
import { badRequest, conflict, HttpError, notFound, parse } from '../lib/errors';
import { newId } from '../lib/ids';
import type { NotifyQueue } from '../notifications/queue';
import { notifyUsers } from '../rostering/common';

const MANAGE = 'forms.manage' as const;
const idParams = z.object({ id: z.uuid() });
/** Closed forms stay on people's lists this long, so they can see what they sent. */
const KEEP_CLOSED_MS = 14 * 24 * 60 * 60 * 1000;
const REMIND_BEFORE_MS = 24 * 60 * 60 * 1000;

type AssignmentRow = typeof formAssignments.$inferSelect;
type Deps = { db: DbOrTx; notifyQueue: NotifyQueue };

const iso = (d: Date | null) => (d ? d.toISOString() : null);
const isOpen = (a: Pick<AssignmentRow, 'sentAt' | 'closesAt'>, now = new Date()) =>
  a.sentAt !== null && (a.closesAt === null || a.closesAt > now);

const whenWords = (d: Date) =>
  new Intl.DateTimeFormat('en-AU', {
    timeZone: DEFAULT_TIMEZONE,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  }).format(d);

/** Who's asked to answer: response rows, and the people to tell (for a business, its logins). */
async function responders(db: DbOrTx, a: AssignmentRow) {
  const audience: Target[] = (
    await db
      .select({
        kind: formAssignmentTargets.kind,
        id: formAssignmentTargets.targetId,
        shopId: formAssignmentTargets.shopId,
      })
      .from(formAssignmentTargets)
      .where(eq(formAssignmentTargets.assignmentId, a.id))
  ).map((t) => ({ kind: t.kind, id: t.id, shopId: t.shopId }));
  if (a.responder === 'person') {
    const people = [...(await recipientsOf(db, await expandTargets(db, audience)))];
    return { rows: people.map((userId) => ({ userId, businessId: null })), tell: people };
  }
  const ids = [...(await businessesOf(db, audience))];
  const members = await membersOf(db, ids);
  return {
    rows: ids.map((businessId) => ({ userId: null, businessId })),
    tell: [...new Set([...members.values()].flat())],
  };
}

/**
 * Sends a form: one response row per person or business asked, and a notification each.
 * Safe to call twice; only the first call sends.
 */
export async function deliverAssignment(deps: Deps, id: string, now = new Date()): Promise<boolean> {
  const [claimed] = await deps.db
    .update(formAssignments)
    .set({ sentAt: now })
    .where(and(eq(formAssignments.id, id), isNull(formAssignments.sentAt)))
    .returning();
  if (!claimed) return false;
  const { rows, tell } = await responders(deps.db, claimed);
  if (rows.length) {
    await deps.db
      .insert(formResponses)
      .values(rows.map((r) => ({ id: newId(), assignmentId: id, ...r })))
      .onConflictDoNothing();
  }
  await notifyUsers(deps, tell, {
    type: 'form.assigned',
    title: `Form: ${claimed.title}`,
    body: claimed.closesAt ? `Please fill it in by ${whenWords(claimed.closesAt)}.` : 'Please fill it in.',
    data: { formAssignmentId: id },
  });
  return true;
}

/** Sends scheduled forms whose time has come. Run by the worker every minute. */
export async function sendDueForms(deps: Deps, now = new Date()): Promise<number> {
  const due = await deps.db
    .select({ id: formAssignments.id })
    .from(formAssignments)
    .where(and(isNull(formAssignments.sentAt), lte(formAssignments.opensAt, now)));
  let sent = 0;
  for (const { id } of due) if (await deliverAssignment(deps, id, now)) sent++;
  return sent;
}

/** A day before a form closes, reminds whoever hasn't answered. Run by the worker. */
export async function remindDueForms(deps: Deps, now = new Date()): Promise<number> {
  const closing = await deps.db
    .update(formAssignments)
    .set({ remindedAt: now })
    .where(
      and(
        isNotNull(formAssignments.sentAt),
        isNull(formAssignments.remindedAt),
        gt(formAssignments.closesAt, now),
        lte(formAssignments.closesAt, new Date(now.getTime() + REMIND_BEFORE_MS)),
      ),
    )
    .returning();
  for (const a of closing) {
    const waiting = await deps.db
      .select({ userId: formResponses.userId, businessId: formResponses.businessId })
      .from(formResponses)
      .where(and(eq(formResponses.assignmentId, a.id), isNull(formResponses.submittedAt)));
    const members = await membersOf(
      deps.db,
      waiting.flatMap((w) => (w.businessId ? [w.businessId] : [])),
    );
    const people = [...waiting.flatMap((w) => (w.userId ? [w.userId] : [])), ...[...members.values()].flat()];
    await notifyUsers(deps, people, {
      type: 'form.reminder',
      title: `Reminder: ${a.title}`,
      body: `This form closes ${a.closesAt ? whenWords(a.closesAt) : 'soon'}.`,
      data: { formAssignmentId: a.id },
    });
  }
  return closing.length;
}

export function formRoutes(app: FastifyInstance, ctx: AppContext) {
  const db = ctx.db;

  async function assignmentDtos(rows: AssignmentRow[]): Promise<FormAssignmentDto[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const targets = await db
      .select({
        ownerId: formAssignmentTargets.assignmentId,
        kind: formAssignmentTargets.kind,
        targetId: formAssignmentTargets.targetId,
        shopId: formAssignmentTargets.shopId,
      })
      .from(formAssignmentTargets)
      .where(inArray(formAssignmentTargets.assignmentId, ids));
    const audience = await audienceNames(db, targets);
    const counts = await db
      .select({
        id: formResponses.assignmentId,
        expected: sql<number>`count(*)::int`,
        answered: sql<number>`count(${formResponses.submittedAt})::int`,
      })
      .from(formResponses)
      .where(inArray(formResponses.assignmentId, ids))
      .groupBy(formResponses.assignmentId);
    const senders = await namesOf(rows.flatMap((r) => (r.createdBy ? [r.createdBy] : [])));
    const now = new Date();
    return rows.map((r) => {
      const c = counts.find((x) => x.id === r.id);
      return {
        id: r.id,
        formId: r.formId,
        title: r.title,
        responder: r.responder,
        audience: audience.get(r.id) ?? [],
        state: r.sentAt === null ? 'scheduled' : isOpen(r, now) ? 'open' : 'closed',
        opensAt: r.opensAt.toISOString(),
        closesAt: iso(r.closesAt),
        sentBy: r.createdBy ? { id: r.createdBy, name: senders.get(r.createdBy) ?? '' } : null,
        expected: c?.expected ?? 0,
        answered: c?.answered ?? 0,
      };
    });
  }

  async function namesOf(ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const rows = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, unique));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  async function formDtos(rows: (typeof forms.$inferSelect)[]): Promise<FormDto[]> {
    if (rows.length === 0) return [];
    const sends = await db
      .select({ id: formAssignments.formId, n: sql<number>`count(*)::int` })
      .from(formAssignments)
      .where(
        inArray(
          formAssignments.formId,
          rows.map((r) => r.id),
        ),
      )
      .groupBy(formAssignments.formId);
    const editors = await namesOf(rows.flatMap((r) => (r.updatedBy ? [r.updatedBy] : [])));
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      description: r.description,
      questions: r.questions,
      updatedAt: r.updatedAt.toISOString(),
      updatedBy: r.updatedBy ? { id: r.updatedBy, name: editors.get(r.updatedBy) ?? '' } : null,
      sends: sends.find((s) => s.id === r.id)?.n ?? 0,
    }));
  }

  async function liveForm(id: string) {
    const [form] = await db
      .select()
      .from(forms)
      .where(and(eq(forms.id, id), isNull(forms.archivedAt)))
      .limit(1);
    if (!form) throw notFound('Form not found');
    return form;
  }

  // ── Building forms ─────────────────────────────────────────────────────────

  app.get('/forms', async (req) => {
    requirePermission(req, MANAGE);
    const rows = await db.select().from(forms).where(isNull(forms.archivedAt)).orderBy(desc(forms.updatedAt));
    return formDtos(rows);
  });

  app.post('/forms', async (req, reply) => {
    const actor = requirePermission(req, MANAGE);
    const input = parse(formSchema, req.body);
    const [row] = await db
      .insert(forms)
      .values({ id: newId(), ...input, createdBy: actor.id, updatedBy: actor.id })
      .returning();
    if (!row) throw new Error('form insert returned nothing');
    const [dto] = await formDtos([row]);
    return reply.code(201).send(dto);
  });

  app.put('/forms/:id', async (req) => {
    const actor = requirePermission(req, MANAGE);
    const { id } = parse(idParams, req.params);
    await liveForm(id);
    const input = parse(formSchema, req.body);
    const [row] = await db
      .update(forms)
      .set({ ...input, updatedBy: actor.id, updatedAt: new Date() })
      .where(eq(forms.id, id))
      .returning();
    if (!row) throw notFound('Form not found');
    const [dto] = await formDtos([row]);
    return dto;
  });

  // Forms are put away rather than deleted: anything already sent keeps its own copy.
  app.delete('/forms/:id', async (req, reply) => {
    requirePermission(req, MANAGE);
    const { id } = parse(idParams, req.params);
    await liveForm(id);
    await db.update(forms).set({ archivedAt: new Date() }).where(eq(forms.id, id));
    return reply.code(204).send();
  });

  // ── Sending ────────────────────────────────────────────────────────────────

  app.post('/forms/:id/send', async (req, reply) => {
    const actor = requirePermission(req, MANAGE);
    const { id } = parse(idParams, req.params);
    const form = await liveForm(id);
    const input = parse(sendFormSchema, req.body);
    const now = new Date();
    const opensAt = input.opensAt ? new Date(input.opensAt) : now;
    const closesAt = input.closesAt ? new Date(input.closesAt) : null;
    if (closesAt && closesAt <= now) throw badRequest('Choose a closing time in the future');

    const assignmentId = newId();
    await db.transaction(async (tx) => {
      await tx.insert(formAssignments).values({
        id: assignmentId,
        formId: form.id,
        title: form.title,
        description: form.description,
        questions: form.questions,
        responder: input.responder,
        opensAt,
        closesAt,
        createdBy: actor.id,
      });
      await tx.insert(formAssignmentTargets).values(
        input.audience.map((t) => ({
          id: newId(),
          assignmentId,
          kind: t.kind,
          targetId: t.id,
          shopId: t.shopId,
        })),
      );
    });
    if (opensAt <= now) await deliverAssignment({ db, notifyQueue: ctx.notifyQueue }, assignmentId, now);

    const [row] = await db.select().from(formAssignments).where(eq(formAssignments.id, assignmentId));
    if (!row) throw new Error('assignment vanished');
    const [dto] = await assignmentDtos([row]);
    return reply.code(201).send(dto);
  });

  app.get('/forms/assignments', async (req) => {
    requirePermission(req, MANAGE);
    const rows = await db.select().from(formAssignments).orderBy(desc(formAssignments.opensAt)).limit(200);
    return assignmentDtos(rows);
  });

  async function assignment(id: string) {
    const [row] = await db.select().from(formAssignments).where(eq(formAssignments.id, id)).limit(1);
    if (!row) throw notFound('Form not found');
    return row;
  }

  async function responsesOf(a: AssignmentRow): Promise<FormResponsesDto> {
    const rows = await db
      .select({
        userId: formResponses.userId,
        userName: users.name,
        businessId: formResponses.businessId,
        businessName: businesses.name,
        answers: formResponses.answers,
        submittedBy: formResponses.submittedBy,
        submittedAt: formResponses.submittedAt,
      })
      .from(formResponses)
      .leftJoin(users, eq(users.id, formResponses.userId))
      .leftJoin(businesses, eq(businesses.id, formResponses.businessId))
      .where(eq(formResponses.assignmentId, a.id));
    const submitters = await namesOf(rows.flatMap((r) => (r.submittedBy ? [r.submittedBy] : [])));
    const [dto] = await assignmentDtos([a]);
    if (!dto) throw new Error('assignment vanished');
    return {
      assignment: dto,
      questions: a.questions,
      description: a.description,
      responses: rows
        .map((r) => ({
          responder: r.userId
            ? { id: r.userId, name: r.userName ?? '' }
            : { id: r.businessId ?? '', name: r.businessName ?? '' },
          answers: r.answers,
          submittedBy: r.submittedBy
            ? { id: r.submittedBy, name: submitters.get(r.submittedBy) ?? '' }
            : null,
          submittedAt: iso(r.submittedAt),
        }))
        // Answers first, newest first; then those still to answer, by name.
        .sort((x, y) =>
          x.submittedAt && y.submittedAt
            ? y.submittedAt.localeCompare(x.submittedAt)
            : x.submittedAt
              ? -1
              : y.submittedAt
                ? 1
                : x.responder.name.localeCompare(y.responder.name),
        ),
    };
  }

  app.get('/forms/assignments/:id/responses', async (req) => {
    requirePermission(req, MANAGE);
    return responsesOf(await assignment(parse(idParams, req.params).id));
  });

  app.get('/forms/assignments/:id/export', async (req) => {
    const actor = requirePermission(req, MANAGE);
    const a = await assignment(parse(idParams, req.params).id);
    const data = await responsesOf(a);
    const header = [
      a.responder === 'business' ? 'Business' : 'Person',
      'Answered by',
      'Answered at',
      ...a.questions.map((q) => q.label),
    ];
    const local = (at: string) =>
      new Intl.DateTimeFormat('en-AU', {
        timeZone: DEFAULT_TIMEZONE,
        dateStyle: 'short',
        timeStyle: 'short',
      }).format(new Date(at));
    const body = data.responses.map((r) => [
      r.responder.name,
      r.submittedBy?.name ?? '',
      r.submittedAt ? local(r.submittedAt) : 'Not answered',
      ...a.questions.map((q) => {
        const v = r.answers?.[q.id];
        return typeof v === 'number' ? v : answerText(q, v);
      }),
    ]);
    await audit(
      db,
      actor,
      {
        action: 'export.form_responses',
        summary: `Exported the answers to ${a.title} (${data.responses.filter((r) => r.submittedAt).length} answered)`,
        target: { type: 'form', id: a.id, name: a.title },
      },
      req,
    );
    const slug =
      a.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'form';
    return { fileName: `${slug}-responses.csv`, csv: toCsv([header, ...body]) };
  });

  app.post('/forms/assignments/:id/close', async (req) => {
    requirePermission(req, MANAGE);
    const a = await assignment(parse(idParams, req.params).id);
    if (!isOpen(a)) throw conflict('This form is not open');
    const [row] = await db
      .update(formAssignments)
      .set({ closesAt: new Date() })
      .where(eq(formAssignments.id, a.id))
      .returning();
    if (!row) throw notFound('Form not found');
    const [dto] = await assignmentDtos([row]);
    return dto;
  });

  // Only one that hasn't gone out yet can be called off; after that, close it instead.
  app.delete('/forms/assignments/:id', async (req, reply) => {
    requirePermission(req, MANAGE);
    const { id } = parse(idParams, req.params);
    const removed = await db
      .delete(formAssignments)
      .where(and(eq(formAssignments.id, id), isNull(formAssignments.sentAt)))
      .returning({ id: formAssignments.id });
    if (removed.length === 0) throw conflict('It has already gone out. Close it instead.');
    return reply.code(204).send();
  });

  // ── Answering ──────────────────────────────────────────────────────────────

  const mine = (actor: Actor) =>
    or(
      eq(formResponses.userId, actor.id),
      actor.businessIds.length ? inArray(formResponses.businessId, actor.businessIds) : sql`false`,
    );

  async function myForms(actor: Actor, onlyId?: string): Promise<MyFormDto[]> {
    const now = new Date();
    const rows = await db
      .select({ r: formResponses, a: formAssignments, businessName: businesses.name })
      .from(formResponses)
      .innerJoin(formAssignments, eq(formAssignments.id, formResponses.assignmentId))
      .leftJoin(businesses, eq(businesses.id, formResponses.businessId))
      .where(
        and(
          mine(actor),
          isNotNull(formAssignments.sentAt),
          onlyId
            ? eq(formResponses.id, onlyId)
            : or(
                isNull(formAssignments.closesAt),
                gt(formAssignments.closesAt, new Date(now.getTime() - KEEP_CLOSED_MS)),
              ),
        ),
      );
    const submitters = await namesOf(rows.flatMap(({ r }) => (r.submittedBy ? [r.submittedBy] : [])));
    const list = rows.map(({ r, a, businessName }) => ({
      id: r.id,
      assignmentId: a.id,
      title: a.title,
      description: a.description,
      questions: a.questions,
      business: r.businessId ? { id: r.businessId, name: businessName ?? '' } : null,
      opensAt: a.opensAt.toISOString(),
      closesAt: iso(a.closesAt),
      open: isOpen(a, now),
      answers: r.answers,
      submittedBy: r.submittedBy ? { id: r.submittedBy, name: submitters.get(r.submittedBy) ?? '' } : null,
      submittedAt: iso(r.submittedAt),
    }));
    // To do first (closing soonest first), then answered, then closed.
    const rank = (f: MyFormDto) => (f.open ? (f.submittedAt ? 1 : 0) : 2);
    return list.sort(
      (x, y) =>
        rank(x) - rank(y) ||
        (x.closesAt ?? '9999').localeCompare(y.closesAt ?? '9999') ||
        y.opensAt.localeCompare(x.opensAt),
    );
  }

  app.get('/forms/mine', async (req) => myForms(requireActor(req)));

  app.get('/forms/responses/:id', async (req) => {
    const actor = requireActor(req);
    const [form] = await myForms(actor, parse(idParams, req.params).id);
    if (!form) throw notFound('Form not found');
    return form;
  });

  app.put(
    '/forms/responses/:id',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req) => {
      const actor = requireActor(req);
      const { id } = parse(idParams, req.params);
      const [form] = await myForms(actor, id);
      if (!form) throw notFound('Form not found');
      if (!form.open) throw conflict('This form has closed');
      const { answers } = parse(answerFormSchema, req.body);
      const checked = checkAnswers(form.questions, answers);
      if (!checked.ok) {
        throw new HttpError(400, 'bad_request', 'Some answers need another look', checked.problems);
      }
      await db
        .update(formResponses)
        .set({ answers: checked.answers, submittedBy: actor.id, submittedAt: new Date() })
        .where(eq(formResponses.id, id));
      const [saved] = await myForms(actor, id);
      return saved;
    },
  );
}
