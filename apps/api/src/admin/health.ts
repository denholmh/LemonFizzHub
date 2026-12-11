import type { Redis } from 'ioredis';
import type { Mailer } from '../mail/mailer';

/**
 * What the System status page reads that a single request can't check: the worker's heartbeat,
 * how busy and how fast the API has been, and recent server errors. Kept in Redis so every API
 * container and the worker add to the same picture; nothing here holds request bodies or
 * personal details, only where something happened and the error's own message.
 */

const WORKER_KEY = 'lf-health:worker';
const ERRORS_KEY = 'lf-health:errors';
const MAIL_KEY = 'lf-health:mail';
const statsKey = (hour: string) => `lf-stats:${hour}`;
const KEEP_ERRORS = 50;
const KEEP_DAYS = 7 * 24 * 60 * 60;
/** A request slower than this counts as slow. */
export const SLOW_MS = 1000;

export type ErrorSource = 'api' | 'worker' | 'notifications' | 'email';
export interface RecordedError {
  at: string;
  source: ErrorSource;
  /** "GET /rosters/:id/shifts", "scheduled checks", "notify job". */
  where: string;
  status: number | null;
  message: string;
}
export interface WorkerBeat {
  at: string;
  ok: boolean;
  error: string | null;
}
export interface HourStats {
  hour: string;
  requests: number;
  totalMs: number;
  slow: number;
  errors: number;
}

/** "2026-12-11T09" in UTC: one bucket an hour. */
export const hourOf = (d: Date) => d.toISOString().slice(0, 13);

/** Never lets a health write break what it's watching. */
const quietly = (p: Promise<unknown>) => {
  void p.catch(() => undefined);
};

export function recordError(redis: Redis, e: Omit<RecordedError, 'at'>, now = new Date()) {
  const entry: RecordedError = { ...e, at: now.toISOString(), message: e.message.slice(0, 300) };
  quietly(
    redis
      .multi()
      .lpush(ERRORS_KEY, JSON.stringify(entry))
      .ltrim(ERRORS_KEY, 0, KEEP_ERRORS - 1)
      .expire(ERRORS_KEY, KEEP_DAYS)
      .exec(),
  );
}

export function recordWorkerBeat(redis: Redis, ok: boolean, error: string | null = null, now = new Date()) {
  const beat: WorkerBeat = { at: now.toISOString(), ok, error: error?.slice(0, 300) ?? null };
  quietly(redis.set(WORKER_KEY, JSON.stringify(beat), 'EX', KEEP_DAYS));
}

/** Passes mail on, noting the last failure (and the error list) before letting it through. */
export function watchedMailer(mailer: Mailer, redis: Redis): Mailer {
  return {
    async send(message) {
      try {
        await mailer.send(message);
      } catch (err) {
        const text = err instanceof Error ? err.message : String(err);
        quietly(
          redis.set(
            MAIL_KEY,
            JSON.stringify({ at: new Date().toISOString(), message: text.slice(0, 300) }),
            'EX',
            KEEP_DAYS,
          ),
        );
        recordError(redis, { source: 'email', where: 'sending email', status: null, message: text });
        throw err;
      }
    },
  };
}

/**
 * Request counts and times, added up in memory and saved every few seconds, so watching the API
 * costs one Redis write per container every 15 seconds, not one per request.
 */
export class RequestStats {
  private pending = new Map<string, { requests: number; totalMs: number; slow: number; errors: number }>();
  private timer: NodeJS.Timeout | undefined;
  constructor(private redis: Redis) {}

  record(ms: number, status: number, now = new Date()) {
    const hour = hourOf(now);
    const s = this.pending.get(hour) ?? { requests: 0, totalMs: 0, slow: 0, errors: 0 };
    s.requests++;
    s.totalMs += Math.round(ms);
    if (ms >= SLOW_MS) s.slow++;
    if (status >= 500) s.errors++;
    this.pending.set(hour, s);
  }

  async flush() {
    if (this.pending.size === 0) return;
    const batch = this.pending;
    this.pending = new Map();
    const tx = this.redis.multi();
    for (const [hour, s] of batch) {
      const key = statsKey(hour);
      tx.hincrby(key, 'requests', s.requests)
        .hincrby(key, 'totalMs', s.totalMs)
        .hincrby(key, 'slow', s.slow)
        .hincrby(key, 'errors', s.errors)
        .expire(key, 2 * 24 * 60 * 60);
    }
    await tx.exec().catch(() => undefined);
  }

  start(everyMs = 15_000) {
    this.timer = setInterval(() => void this.flush(), everyMs);
    this.timer.unref();
  }

  async stop() {
    clearInterval(this.timer);
    await this.flush();
  }
}

export async function readHealth(redis: Redis, now = new Date()) {
  const hours = Array.from({ length: 24 }, (_, i) => hourOf(new Date(now.getTime() - (23 - i) * 3_600_000)));
  const tx = redis
    .multi()
    .get(WORKER_KEY)
    .lrange(ERRORS_KEY, 0, KEEP_ERRORS - 1)
    .get(MAIL_KEY);
  for (const h of hours) tx.hgetall(statsKey(h));
  const res = (await tx.exec()) ?? [];
  const value = (i: number) => res[i]?.[1];
  const parse = <T>(raw: unknown): T | null => (typeof raw === 'string' ? (JSON.parse(raw) as T) : null);
  const stats: HourStats[] = hours.map((hour, i) => {
    const h = (value(3 + i) ?? {}) as Record<string, string>;
    return {
      hour,
      requests: Number(h.requests ?? 0),
      totalMs: Number(h.totalMs ?? 0),
      slow: Number(h.slow ?? 0),
      errors: Number(h.errors ?? 0),
    };
  });
  return {
    worker: parse<WorkerBeat>(value(0)),
    errors: ((value(1) as string[] | undefined) ?? []).map((raw) => JSON.parse(raw) as RecordedError),
    mailFailure: parse<{ at: string; message: string }>(value(2)),
    stats,
  };
}
