import {
  type AuditAction,
  type AuditEventDto,
  type AuditPageDto,
  auditActionLabel,
  auditQuerySchema,
} from '@lemonfizz/shared';
import { and, desc, eq, lt } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Actor } from '../access/actor';
import { requirePermission } from '../auth/plugin';
import type { AppContext } from '../context';
import type { DbOrTx } from '../db/client';
import { auditEvents } from '../db/schema';
import { parse } from '../lib/errors';
import { newId } from '../lib/ids';

/** Kept this long, then removed by the worker. */
const KEEP_MS = 2 * 365 * 24 * 60 * 60 * 1000;

export interface AuditEntry {
  action: AuditAction;
  summary: string;
  target?: { type: string; id: string | null; name: string | null };
  details?: Record<string, unknown>;
}

/** Records something that needs a record. Call it in the same transaction as the change where there is one. */
export async function audit(
  db: DbOrTx,
  actor: Pick<Actor, 'id' | 'name'>,
  entry: AuditEntry,
  req?: FastifyRequest,
) {
  await db.insert(auditEvents).values({
    id: newId(),
    actorId: actor.id,
    actorName: actor.name,
    action: entry.action,
    targetType: entry.target?.type ?? null,
    targetId: entry.target?.id ?? null,
    targetName: entry.target?.name ?? null,
    summary: entry.summary,
    details: entry.details ?? null,
    ip: req?.ip ?? null,
  });
}

/** Removes events older than two years. Run by the worker once a day. */
export async function pruneAudit(db: DbOrTx, now = new Date()): Promise<number> {
  const gone = await db
    .delete(auditEvents)
    .where(lt(auditEvents.at, new Date(now.getTime() - KEEP_MS)))
    .returning({ id: auditEvents.id });
  return gone.length;
}

export function auditRoutes(app: FastifyInstance, ctx: AppContext) {
  /** The log, newest first, for people who manage admins. */
  app.get('/admin/audit', async (req): Promise<AuditPageDto> => {
    requirePermission(req, 'admins.manage');
    const q = parse(auditQuerySchema, req.query);
    const rows = await ctx.db
      .select()
      .from(auditEvents)
      .where(
        and(
          q.before ? lt(auditEvents.id, q.before) : undefined,
          q.action ? eq(auditEvents.action, q.action) : undefined,
          q.actorId ? eq(auditEvents.actorId, q.actorId) : undefined,
          q.targetId ? eq(auditEvents.targetId, q.targetId) : undefined,
        ),
      )
      .orderBy(desc(auditEvents.id))
      .limit(q.limit + 1);
    const page = rows.slice(0, q.limit);
    const events: AuditEventDto[] = page.map((r) => ({
      id: r.id,
      at: r.at.toISOString(),
      actor: { id: r.actorId, name: r.actorName },
      action: r.action,
      actionLabel: auditActionLabel(r.action),
      target: r.targetType ? { type: r.targetType, id: r.targetId, name: r.targetName } : null,
      summary: r.summary,
    }));
    return {
      events,
      nextBefore: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
    };
  });
}
