import {
  type AuthResponse,
  addDays,
  type MyBusinessDto,
  type RosterDto,
  type ShiftDto,
  todayIn,
} from '@lemonfizz/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, signIn, startTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
let claire: AuthResponse;
let maya: AuthResponse;
let lucy: AuthResponse;
const as = (who: AuthResponse) => ({ token: who.accessToken });
const mine = async (who: AuthResponse) => api<MyBusinessDto[]>(env, 'GET', '/me/businesses', as(who));

beforeAll(async () => {
  env = await startTestEnv();
  [claire, maya, lucy] = await Promise.all([
    signIn(env, 'claire@example.com'),
    signIn(env, 'maya@example.com'),
    signIn(env, 'lucy@example.com'),
  ]);
});
afterAll(async () => {
  await env.close();
});

describe('my business', () => {
  it("shows a vendor their business's people, shops and hours, without contractual details", async () => {
    const res = await mine(maya);
    expect(res.status).toBe(200);
    expect(res.body.map((b) => b.name)).toEqual(['Wattle & Clay']);
    const b = res.body[0] as MyBusinessDto;
    expect(b.shops.map((s) => s.name).sort()).toEqual(['Blackwood', 'Mount Barker']);
    expect(b.people.some((p) => p.id === maya.user.id && p.email === 'maya@example.com')).toBe(true);
    expect(b.hours.length).toBeGreaterThan(0);
    expect(b.hours.every((h) => h.business.id === b.id)).toBe(true);
    expect(typeof b.conversationId).toBe('string');
    const text = JSON.stringify(res.body);
    expect(text).not.toContain('planTier');
    expect(text).not.toContain('privateNotes');
    // Nobody else's business, and nothing for someone without one.
    expect((await mine(claire)).body).toEqual([]);
  });

  it('lists who in the business is on which shift in the next fortnight', async () => {
    const rosters = (await api<RosterDto[]>(env, 'GET', '/rosters', as(claire))).body;
    const blackwood = rosters.find((r) => r.name === 'Blackwood')?.id;
    const date = addDays(todayIn('Australia/Adelaide'), 3);
    const shift = async (userId: string, start: string, end: string) => {
      const made = await api<ShiftDto>(env, 'POST', `/rosters/${blackwood}/shifts`, {
        ...as(claire),
        body: { date, start, end, assignee: { userId, override: true } },
      });
      expect(made.status).toBe(201);
      return made.body;
    };
    const hers = await shift(maya.user.id, '06:00', '07:00');
    const theirs = await shift(lucy.user.id, '07:00', '08:00');
    // Drafts don't show until they're published.
    expect((await mine(maya)).body[0]?.upcoming.some((s) => s.id === hers.id)).toBe(false);
    await api(env, 'POST', `/rosters/${blackwood}/publish`, {
      ...as(claire),
      body: { from: date, to: date },
    });

    const upcoming = (await mine(maya)).body[0]?.upcoming ?? [];
    const found = upcoming.find((s) => s.id === hers.id);
    expect(found).toMatchObject({
      date,
      start: '06:00',
      end: '07:00',
      person: { id: maya.user.id },
      acknowledged: false,
    });
    expect(upcoming.some((s) => s.id === theirs.id)).toBe(false);
  });

  it("shows who else is on the roster the same day, on a vendor's own shifts", async () => {
    const rosters = (await api<RosterDto[]>(env, 'GET', '/rosters', as(claire))).body;
    const blackwood = rosters.find((r) => r.name === 'Blackwood')?.id;
    const date = addDays(todayIn('Australia/Adelaide'), 9);
    for (const [userId, start, end] of [
      [maya.user.id, '06:00', '08:00'],
      [lucy.user.id, '08:00', '09:00'],
    ] as const) {
      const made = await api(env, 'POST', `/rosters/${blackwood}/shifts`, {
        ...as(claire),
        body: { date, start, end, assignee: { userId, override: true } },
      });
      expect(made.status).toBe(201);
    }
    await api(env, 'POST', `/rosters/${blackwood}/publish`, {
      ...as(claire),
      body: { from: date, to: date },
    });
    const mine = (await api<ShiftDto[]>(env, 'GET', `/me/shifts?from=${date}&to=${date}`, as(maya))).body;
    const early = mine.find((s) => s.start === '06:00');
    expect(early?.coworkers?.find((c) => c.user.id === lucy.user.id)).toEqual({
      user: { id: lucy.user.id, name: 'Lucy Hartmann' },
      start: '08:00',
      end: '09:00',
    });
    expect(early?.coworkers?.some((c) => c.user.id === maya.user.id)).toBe(false);
  });
});
