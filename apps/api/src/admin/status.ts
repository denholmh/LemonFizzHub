import { statfs } from 'node:fs/promises';
import type { StatusCheckDto, SystemStatusDto } from '@lemonfizz/shared';
import { count, sum } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import { attachments, devices } from '../db/schema';
import { forbidden } from '../lib/errors';
import { readHealth } from './health';

const startedAt = new Date();

const ago = (iso: string, now: Date) => {
  const s = Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 1000));
  if (s < 90) return `${s} seconds ago`;
  if (s < 90 * 60) return `${Math.round(s / 60)} minutes ago`;
  if (s < 36 * 3600) return `${Math.round(s / 3600)} hours ago`;
  return `${Math.round(s / 86_400)} days ago`;
};
const bytes = (n: number) =>
  n >= 1e9
    ? `${(n / 1e9).toFixed(1)} GB`
    : n >= 1e6
      ? `${Math.round(n / 1e6)} MB`
      : `${Math.round(n / 1e3)} KB`;

/** Times a check, and turns a throw into "down" with its message. */
async function timed<T>(
  run: () => Promise<T>,
): Promise<{ ok: true; ms: number; value: T } | { ok: false; error: string }> {
  const t = performance.now();
  try {
    const value = await run();
    return { ok: true, ms: Math.round(performance.now() - t), value };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * System status, for the owner and admins who manage the team: each part the Hub relies on,
 * checked now, with the last day's traffic and recent server errors.
 */
export function statusRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get(
    '/admin/status',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (req): Promise<SystemStatusDto> => {
      const actor = requireActor(req);
      if (!actor.isOwner && !actor.can('admins.manage', null)) throw forbidden();
      const now = new Date();
      const { config } = ctx;

      const [db, redis, engine, health, queue, disk, stored, phones] = await Promise.all([
        timed(async () => {
          const [row] = await ctx.sql<
            { size: string }[]
          >`select pg_database_size(current_database())::text as size`;
          return Number(row?.size ?? 0);
        }),
        timed(async () => {
          await ctx.redis.ping();
          const info = await ctx.redis.info('memory');
          // "2.38M" → "2.38 MB".
          return (/used_memory_human:(\S+)/.exec(info)?.[1] ?? '').replace(/([\d.]+)([KMG])$/, '$1 $2B');
        }),
        timed(async () => {
          const res = await fetch(new URL('/healthz', config.ENGINE_URL), {
            signal: AbortSignal.timeout(3000),
          });
          if (!res.ok) throw new Error(`answered ${res.status}`);
        }),
        readHealth(ctx.redis, now),
        timed(() => ctx.notifyQueue.getJobCounts('waiting', 'active', 'delayed', 'failed')),
        timed(() => statfs(config.FILES_DIR)),
        timed(() => ctx.db.select({ n: count(), size: sum(attachments.sizeBytes) }).from(attachments)),
        timed(() => ctx.db.select({ n: count() }).from(devices)),
      ]);

      const checks: StatusCheckDto[] = [];
      checks.push(
        db.ok
          ? {
              key: 'database',
              label: 'Database',
              state: db.ms > 500 ? 'warning' : 'ok',
              detail: `Answering in ${db.ms} ms · ${bytes(db.value)}`,
            }
          : { key: 'database', label: 'Database', state: 'down', detail: db.error },
      );
      checks.push(
        redis.ok
          ? {
              key: 'redis',
              label: 'Redis (live updates, limits, drafts)',
              state: redis.ms > 200 ? 'warning' : 'ok',
              detail: `Answering in ${redis.ms} ms · ${redis.value} used`,
            }
          : {
              key: 'redis',
              label: 'Redis (live updates, limits, drafts)',
              state: 'down',
              detail: redis.error,
            },
      );
      checks.push(
        engine.ok
          ? { key: 'engine', label: 'Roster engine', state: 'ok', detail: `Answering in ${engine.ms} ms` }
          : {
              key: 'engine',
              label: 'Roster engine',
              state: 'down',
              detail: `Automatic drafts won't work: ${engine.error}`,
            },
      );
      const beat = health.worker;
      const beatAge = beat ? (now.getTime() - Date.parse(beat.at)) / 1000 : Number.POSITIVE_INFINITY;
      checks.push({
        key: 'worker',
        label: 'Background worker (reminders, scheduled sends)',
        state: !beat || beatAge > 600 ? 'down' : beatAge > 180 || !beat.ok ? 'warning' : 'ok',
        detail: !beat
          ? 'Not seen: reminders and scheduled announcements won’t go out'
          : `Last ran ${ago(beat.at, now)}${beat.ok ? '' : `, with a problem: ${beat.error}`}`,
      });
      if (queue.ok) {
        const q = queue.value;
        checks.push({
          key: 'notifications',
          label: 'Notifications waiting to go',
          state: (q.waiting ?? 0) > 200 ? 'warning' : (q.failed ?? 0) > 0 ? 'warning' : 'ok',
          detail: `${q.waiting ?? 0} waiting, ${q.active ?? 0} sending, ${q.delayed ?? 0} for later, ${q.failed ?? 0} failed`,
        });
      } else {
        checks.push({
          key: 'notifications',
          label: 'Notifications waiting to go',
          state: 'down',
          detail: queue.error,
        });
      }
      const mailFailedRecently =
        health.mailFailure && now.getTime() - Date.parse(health.mailFailure.at) < 86_400_000;
      checks.push(
        config.MAIL_TRANSPORT !== 'smtp'
          ? {
              key: 'email',
              label: 'Email',
              state: 'off',
              detail: 'Emails are written to the log, not sent (no SMTP set up)',
            }
          : mailFailedRecently && health.mailFailure
            ? {
                key: 'email',
                label: 'Email',
                state: 'warning',
                detail: `An email failed ${ago(health.mailFailure.at, now)}: ${health.mailFailure.message}`,
              }
            : {
                key: 'email',
                label: 'Email',
                state: 'ok',
                detail: 'Sending through SMTP; no failures in the last day',
              },
      );
      if (disk.ok) {
        const free = disk.value.bavail * disk.value.bsize;
        const total = disk.value.blocks * disk.value.bsize;
        const files = stored.ok ? stored.value[0] : undefined;
        checks.push({
          key: 'files',
          label: 'File storage',
          state: free < 1e9 || free / total < 0.1 ? 'warning' : 'ok',
          detail: `${bytes(free)} free of ${bytes(total)}${files ? ` · ${files.n} files, ${bytes(Number(files.size ?? 0))}` : ''}`,
        });
      } else {
        checks.push({ key: 'files', label: 'File storage', state: 'down', detail: disk.error });
      }
      checks.push(
        config.ANTHROPIC_API_KEY
          ? {
              key: 'ai',
              label: 'AI (Fizz, rules, draft explanations)',
              state: 'ok',
              detail: 'Claude API key set',
            }
          : {
              key: 'ai',
              label: 'AI (Fizz, rules, draft explanations)',
              state: 'off',
              detail: 'No Claude API key: AI features are hidden',
            },
      );
      checks.push({
        key: 'push',
        label: 'Phone notifications',
        state: 'ok',
        detail: phones.ok ? `${phones.value[0]?.n ?? 0} phones registered` : 'Could not count phones',
      });

      const mem = process.memoryUsage();
      return {
        checkedAt: now.toISOString(),
        version: config.APP_VERSION,
        api: {
          startedAt: startedAt.toISOString(),
          memoryMb: Math.round(mem.rss / 1e6),
          node: process.version,
        },
        checks,
        hours: health.stats.map((h) => ({
          hour: `${h.hour}:00:00.000Z`,
          requests: h.requests,
          averageMs: h.requests ? Math.round(h.totalMs / h.requests) : null,
          slow: h.slow,
          errors: h.errors,
        })),
        errors: health.errors,
      };
    },
  );
}
