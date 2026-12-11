import {
  type ApiErrorBody,
  type AuthResponse,
  addDays,
  type DraftProgressDto,
  type DraftStatusDto,
  type MyLimitsDto,
  type RosterDto,
  type RosterRuleDto,
  type ShiftDto,
  type ShopSummary,
  startOfWeek,
  todayIn,
} from '@lemonfizz/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EngineProblem, RosterEngine } from '../src/rostering/engine';
import { api, signIn, startTestEnv, type TestEnv } from './helpers';

// Clear of the seeded shifts, inside the seeded block.
const WEEK = addDays(startOfWeek(todayIn('Australia/Adelaide')), 49);

describe('limits vendors set for themselves', () => {
  let env: TestEnv;
  let claire: AuthResponse;
  let maya: AuthResponse;
  let shops: ShopSummary[];
  let rosters: RosterDto[];
  const as = (who: AuthResponse) => ({ token: who.accessToken });
  const shopId = (name: string) => shops.find((s) => s.name === name)?.id ?? '';
  const rosterId = (name: string) => rosters.find((r) => r.name === name)?.id ?? '';
  const save = (who: AuthResponse, body: Record<string, unknown>) =>
    api<MyLimitsDto & ApiErrorBody>(env, 'PUT', '/me/limits', { ...as(who), body });
  const mine = async (who: AuthResponse) => (await api<MyLimitsDto>(env, 'GET', '/me/limits', as(who))).body;
  const rulesAt = async (shop: string) =>
    (await api<RosterRuleDto[]>(env, 'GET', `/rules?shopId=${shopId(shop)}`, as(claire))).body;
  const mayas = async (shop = 'Mount Barker') =>
    (await rulesAt(shop)).filter((r) => r.user?.id === maya.user.id);

  beforeAll(async () => {
    env = await startTestEnv();
    [claire, maya] = await Promise.all([signIn(env, 'claire@example.com'), signIn(env, 'maya@example.com')]);
    shops = (await api<ShopSummary[]>(env, 'GET', '/shops', as(claire))).body;
    rosters = (await api<RosterDto[]>(env, 'GET', '/rosters', as(claire))).body;
  });
  afterAll(async () => {
    await env.close();
  });

  it('starts with none', async () => {
    expect(await mine(maya)).toEqual({
      maxShiftMinutes: null,
      maxWeeklyMinutes: null,
      preferredWeeklyMinutes: null,
      fromLemonFizz: [],
    });
  });

  it('checks the values', async () => {
    const none = { maxShiftMinutes: null, maxWeeklyMinutes: null, preferredWeeklyMinutes: null };
    expect((await save(maya, { ...none, maxShiftMinutes: 45 })).status).toBe(400);
    expect((await save(maya, { ...none, maxShiftMinutes: 13 * 60 })).status).toBe(400);
    expect((await save(maya, { ...none, maxShiftMinutes: 0 })).status).toBe(400);
    const more = await save(maya, { ...none, maxWeeklyMinutes: 600, preferredWeeklyMinutes: 720 });
    expect(more.status).toBe(400);
    expect(more.body.message).toMatch(/can’t be more than your most/);
    expect((await mine(maya)).maxWeeklyMinutes).toBeNull();
  });

  it('saves them as rules every shop follows, which only they change', async () => {
    const saved = await save(maya, {
      maxShiftMinutes: 120,
      maxWeeklyMinutes: 600,
      preferredWeeklyMinutes: 360,
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      maxShiftMinutes: 120,
      maxWeeklyMinutes: 600,
      preferredWeeklyMinutes: 360,
    });
    expect(await mine(maya)).toEqual(saved.body);

    // Every shop she trades at shows them, marked as hers.
    for (const shop of ['Mount Barker', 'Blackwood']) {
      const theirs = await mayas(shop);
      expect(theirs.map((r) => [r.kind, r.value, r.self, r.shop]).sort()).toEqual([
        ['max_hours_per_week', 600, true, null],
        ['max_shift', 120, true, null],
        ['prefer_hours_per_week', 360, true, null],
      ]);
      expect(theirs[0]?.updatedBy?.id).toBe(maya.user.id);
    }

    const shift = (await mayas()).find((r) => r.kind === 'max_shift');
    const edit = await api<ApiErrorBody>(env, 'PUT', `/rules/${shift?.id}`, {
      ...as(claire),
      body: { kind: 'max_shift', value: 240, userId: maya.user.id },
    });
    expect(edit.status).toBe(409);
    expect(edit.body.message).toMatch(/only they can change it/);
    expect((await api(env, 'DELETE', `/rules/${shift?.id}`, as(claire))).status).toBe(409);

    // Admins add their own, stricter rule alongside, which she sees but can't change.
    const stricter = await api(env, 'POST', '/rules', {
      ...as(claire),
      body: { kind: 'max_hours_per_week', value: 480, userId: maya.user.id, shopId: shopId('Blackwood') },
    });
    expect(stricter.status).toBe(201);
    expect((await mine(maya)).fromLemonFizz).toEqual(['8h a week at most at Blackwood']);
  });

  it('holds for shifts put on by hand', async () => {
    const shift = (start: string, end: string) =>
      api<ShiftDto & ApiErrorBody>(env, 'POST', `/rosters/${rosterId('Mount Barker')}/shifts`, {
        ...as(claire),
        // A Wednesday: she doesn't work Mondays.
        body: { date: addDays(WEEK, 2), start, end, assignee: { userId: maya.user.id } },
      });
    const long = await shift('10:00', '13:00');
    expect(long.status).toBe(409);
    expect(long.body.message).toContain('shifts of 2h at most');
    expect(long.body.details).toMatchObject({ canOverride: true });
    // The hours she'd like are for drafts only: a short shift goes on without a word about them.
    const short = await shift('10:00', '12:00');
    expect(short.status).toBe(201);
    expect(short.body.warnings ?? []).toEqual([]);
  });

  it('gives drafts the hours she’d like each week, less what she already has', async () => {
    let problem: EngineProblem | undefined;
    const real = env.ctx.engine;
    const capture: RosterEngine = {
      async solve(p) {
        problem = p;
        return { status: 'optimal', seconds: 0, assignments: [], gaps: [], businesses: [], people: [] };
      },
    };
    env.ctx.engine = capture;
    try {
      const roster = rosterId('Mount Barker');
      // Her shift on the Wednesday stays: a draft only replaces unpublished shifts.
      const wednesday = addDays(WEEK, 2);
      await api(env, 'POST', `/rosters/${roster}/publish`, {
        ...as(claire),
        body: { from: wednesday, to: wednesday },
      });
      // A week and the first two days of the next.
      const started = await api<DraftProgressDto>(env, 'POST', `/rosters/${roster}/generate`, {
        ...as(claire),
        body: { from: WEEK, to: addDays(WEEK, 8) },
      });
      expect(started.status).toBe(202);
      for (let i = 0; i < 100; i++) {
        const s = await api<DraftStatusDto>(
          env,
          'GET',
          `/rosters/${roster}/runs/${started.body.id}/status`,
          as(claire),
        );
        if (s.body.state !== 'running') break;
        await new Promise((r) => setTimeout(r, 100));
      }
    } finally {
      env.ctx.engine = real;
    }
    const her = problem?.people.find((p) => p.id === maya.user.id);
    expect(her?.maxShiftMinutes).toBe(120);
    // 6h a week, less the 2h shift she has; two days of the next week take two sevenths of it.
    expect(her?.weeks?.map((w) => [w.preferMinutes, w.maxMinutes])).toEqual([
      [240, 480],
      [103, 600],
    ]);
  });

  it('removes a limit when it is cleared, and keeps one rule of each', async () => {
    const saved = await save(maya, {
      maxShiftMinutes: 180,
      maxWeeklyMinutes: null,
      preferredWeeklyMinutes: 360,
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      maxShiftMinutes: 180,
      maxWeeklyMinutes: null,
      preferredWeeklyMinutes: 360,
    });
    expect((await mayas()).map((r) => [r.kind, r.value]).sort()).toEqual([
      ['max_shift', 180],
      ['prefer_hours_per_week', 360],
    ]);
    // Without her own most, the hours she'd like can be anything up to the week.
    expect(
      (await save(maya, { maxShiftMinutes: null, maxWeeklyMinutes: null, preferredWeeklyMinutes: 1200 }))
        .status,
    ).toBe(200);
    expect((await mayas()).map((r) => [r.kind, r.value])).toEqual([['prefer_hours_per_week', 1200]]);
    // Someone else's limits are their own.
    const lucy = await signIn(env, 'lucy@example.com');
    expect((await mine(lucy)).preferredWeeklyMinutes).toBeNull();
  });
});
