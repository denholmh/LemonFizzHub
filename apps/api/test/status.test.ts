import type { AuthResponse, SystemStatusDto } from '@lemonfizz/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RequestStats, readHealth, recordError, recordWorkerBeat, watchedMailer } from '../src/admin/health';
import { api, signIn, startTestEnv, type TestEnv, waitFor } from './helpers';

let env: TestEnv;
let claire: AuthResponse;
let jane: AuthResponse;
let maya: AuthResponse;
const status = async (who: AuthResponse) =>
  api<SystemStatusDto>(env, 'GET', '/admin/status', { token: who.accessToken });
const check = (s: SystemStatusDto, key: string) => s.checks.find((c) => c.key === key);

beforeAll(async () => {
  env = await startTestEnv();
  [claire, jane, maya] = await Promise.all([
    signIn(env, 'claire@example.com'),
    signIn(env, 'jane@example.com'),
    signIn(env, 'maya@example.com'),
  ]);
});
afterAll(async () => {
  await env.close();
});

describe('system status', () => {
  it('is for the owner and admins who manage the team', async () => {
    expect((await status(maya)).status).toBe(403);
    expect((await status(jane)).status).toBe(403);
    expect((await status(claire)).status).toBe(200);
  });

  it('checks each part, saying what is off and what is down', async () => {
    const s = (await status(claire)).body;
    expect(s.version).toBe('dev');
    expect(check(s, 'database')?.state).toBe('ok');
    expect(check(s, 'redis')?.state).toBe('ok');
    // Nothing listens where the test engine would be.
    expect(check(s, 'engine')?.state).toBe('down');
    expect(check(s, 'worker')).toMatchObject({ state: 'down' });
    expect(check(s, 'email')).toMatchObject({ state: 'off' });
    expect(check(s, 'ai')).toMatchObject({ state: 'off' });
    expect(check(s, 'files')?.state).toMatch(/ok|warning/);
    expect(s.hours).toHaveLength(24);
  });

  it('shows the worker once it has run, and a problem when its last run had one', async () => {
    recordWorkerBeat(env.ctx.redis, true);
    await waitFor(async () => check((await status(claire)).body, 'worker')?.state === 'ok');
    recordWorkerBeat(env.ctx.redis, false, 'database went away');
    await waitFor(async () => {
      const worker = check((await status(claire)).body, 'worker');
      return worker?.state === 'warning' && worker.detail.includes('database went away');
    });
  });

  it('keeps recent errors, newest first, and a note of failed email', async () => {
    recordError(env.ctx.redis, { source: 'api', where: 'GET /rosters/:id', status: 500, message: 'first' });
    recordError(env.ctx.redis, {
      source: 'worker',
      where: 'scheduled checks',
      status: null,
      message: 'second',
    });
    const failing = watchedMailer(
      {
        async send() {
          throw new Error('SMTP said no');
        },
      },
      env.ctx.redis,
    );
    await expect(failing.send({ to: 'a@example.com', subject: 's', text: 't', html: 'h' })).rejects.toThrow();
    await waitFor(async () => (await readHealth(env.ctx.redis)).mailFailure?.message === 'SMTP said no');
    const s = (await status(claire)).body;
    expect(s.errors.slice(0, 3).map((e) => [e.source, e.message])).toEqual([
      ['email', 'SMTP said no'],
      ['worker', 'second'],
      ['api', 'first'],
    ]);
  });

  it('adds up requests and response times by the hour', async () => {
    const stats = new RequestStats(env.ctx.redis);
    const now = new Date();
    stats.record(100, 200, now);
    stats.record(1500, 200, now);
    stats.record(40, 500, now);
    await stats.flush();
    const before = (await readHealth(env.ctx.redis, now)).stats.at(-1);
    await stats.flush();
    const hour = (await readHealth(env.ctx.redis, now)).stats.at(-1);
    expect(hour).toEqual(before);
    expect(hour?.requests).toBeGreaterThanOrEqual(3);
    expect(hour?.slow).toBeGreaterThanOrEqual(1);
    expect(hour?.errors).toBeGreaterThanOrEqual(1);
  });
});
