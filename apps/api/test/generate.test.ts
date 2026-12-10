import {
  type AuthResponse,
  addDays,
  daysBetween,
  minutesOf,
  type RosterDto,
  type RosterRunDto,
  type ShiftDto,
  startOfWeek,
  todayIn,
} from '@lemonfizz/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { businesses, businessMembers, businessShops, shops, users } from '../src/db/schema';
import { httpEngine } from '../src/rostering/engine';
import { splitGap } from '../src/rostering/generate';
import { api, signIn, startEngine, startTestEnv, type TestEnv } from './helpers';

// A week near the end of the seeded eight-week block, clear of the seeded shifts.
const WEEK = addDays(startOfWeek(todayIn('Australia/Adelaide')), 42);
const WEEK_END = addDays(WEEK, 6);
const engine = await startEngine();

describe('splitting gaps into empty shifts', () => {
  it('keeps shifts within the longest length, on half hours', () => {
    expect(splitGap(540, 1020, 270)).toEqual([
      [540, 780],
      [780, 1020],
    ]);
    expect(splitGap(600, 630, 270)).toEqual([[600, 630]]);
    expect(splitGap(540, 1080, 240)).toEqual([
      [540, 720],
      [720, 900],
      [900, 1080],
    ]);
  });
});

describe.skipIf(!engine)('automatic drafts', () => {
  let env: TestEnv;
  let claire: AuthResponse;
  let jane: AuthResponse;
  let rosters: RosterDto[];
  const as = (who: AuthResponse) => ({ token: who.accessToken });
  const rosterId = (name: string) => rosters.find((r) => r.name === name)?.id ?? '';
  const mountBarker = () => rosterId('Mount Barker');

  const generate = (who: AuthResponse, body: Record<string, unknown>, roster = mountBarker()) =>
    api<RosterRunDto & { error?: string; message?: string }>(env, 'POST', `/rosters/${roster}/generate`, {
      ...as(who),
      body,
    });
  const weekShifts = async () =>
    (
      await api<ShiftDto[]>(
        env,
        'GET',
        `/rosters/${mountBarker()}/shifts?from=${WEEK}&to=${WEEK_END}`,
        as(claire),
      )
    ).body;

  /** People who trade at Mount Barker, with their business. */
  async function mountBarkerVendors() {
    const [shop] = await env.ctx.db.select().from(shops).where(eq(shops.slug, 'mount-barker'));
    return env.ctx.db
      .select({ userId: users.id, email: users.email, businessId: businesses.id })
      .from(businessShops)
      .innerJoin(businesses, eq(businesses.id, businessShops.businessId))
      .innerJoin(businessMembers, eq(businessMembers.businessId, businesses.id))
      .innerJoin(users, eq(users.id, businessMembers.userId))
      .where(and(eq(businessShops.shopId, shop?.id ?? '')));
  }

  beforeAll(async () => {
    env = await startTestEnv({ engineUrl: engine?.url });
    [claire, jane] = await Promise.all([signIn(env, 'claire@example.com'), signIn(env, 'jane@example.com')]);
    rosters = (await api<RosterDto[]>(env, 'GET', '/rosters', as(claire))).body;
  });
  afterAll(async () => {
    await env.close();
    await engine?.stop();
  });

  it('is only for admins who manage the shop, on shop rosters, from today on', async () => {
    const lucy = await signIn(env, 'lucy@example.com');
    expect((await generate(lucy, { from: WEEK, to: WEEK_END })).status).toBe(403);
    // Jane coordinates Blackwood only.
    expect((await generate(jane, { from: WEEK, to: WEEK_END })).status).toBe(403);
    const custom = await generate(claire, { from: WEEK, to: WEEK_END }, rosterId('Workshops & events'));
    expect(custom.status).toBe(400);
    const past = addDays(todayIn('Australia/Adelaide'), -1);
    expect((await generate(claire, { from: past, to: past })).status).toBe(400);
    expect((await generate(claire, { from: WEEK, to: addDays(WEEK, 30) })).status).toBe(400);
    expect(
      (await generate(claire, { from: WEEK, to: WEEK_END, minShiftMinutes: 300, maxShiftMinutes: 240 }))
        .status,
    ).toBe(400);
  });

  it('drafts a week inside opening hours, within the rules', async () => {
    const res = await generate(claire, { from: WEEK, to: WEEK_END });
    expect(res.status).toBe(201);
    const run = res.body;
    expect(['optimal', 'feasible']).toContain(run.status);
    expect(run.filled).toBeGreaterThan(0);
    // Mount Barker: 8 hours Monday to Saturday (two on Saturday), 6 on Sunday.
    expect(run.neededMinutes).toBe((5 * 8 + 16 + 6) * 60);
    expect(run.coveredMinutes).toBe(run.neededMinutes - run.gaps.reduce((s, g) => s + gapMinutes(g), 0));

    const list = await weekShifts();
    expect(list).toHaveLength(run.filled + run.empty);
    const vendors = new Set((await mountBarkerVendors()).map((v) => v.userId));
    const perPersonDay = new Set<string>();
    for (const s of list) {
      expect(s.status).toBe('draft');
      expect(s.locked).toBe(false);
      const sunday = s.date === WEEK_END;
      expect(minutesOf(s.start)).toBeGreaterThanOrEqual(sunday ? 600 : 540);
      expect(minutesOf(s.end)).toBeLessThanOrEqual(sunday ? 960 : 1020);
      if (!s.assignee) continue;
      expect(s.minutes).toBeGreaterThanOrEqual(180);
      expect(s.minutes).toBeLessThanOrEqual(270);
      expect(vendors.has(s.assignee.user.id)).toBe(true);
      const key = `${s.assignee.user.id}:${s.date}`;
      expect(perPersonDay.has(key)).toBe(false);
      perPersonDay.add(key);
    }

    // Shares add up to what the week needs, and hours to what was drafted.
    const shares = run.businesses.reduce((sum, b) => sum + b.targetMinutes, 0);
    expect(Math.abs(shares - run.neededMinutes)).toBeLessThanOrEqual(run.businesses.length);
    const assigned = run.businesses.reduce((sum, b) => sum + b.assignedMinutes, 0);
    expect(assigned).toBe(list.filter((s) => s.assignee).reduce((sum, s) => sum + s.minutes, 0));
    for (const b of run.businesses) {
      expect(b.requiredMinutes).toBeGreaterThan(0);
      expect(b.targetMinutes).toBeGreaterThanOrEqual(0);
      if (b.assignedMinutes < b.targetMinutes - Math.max(90, b.targetMinutes * 0.1)) {
        expect(b.flags.length).toBeGreaterThan(0);
      }
    }

    const runs = await api<RosterRunDto[]>(env, 'GET', `/rosters/${mountBarker()}/runs`, as(claire));
    expect(runs.body[0]?.id).toBe(run.id);
    expect(runs.body[0]?.createdBy?.name).toBe('Claire');
  });

  it('keeps locked and published shifts and replaces the other drafts', async () => {
    const before = await weekShifts();
    const keep = before.find((s) => s.assignee);
    expect(keep).toBeTruthy();
    const locked = await api<ShiftDto>(env, 'PATCH', `/shifts/${keep?.id}`, {
      ...as(claire),
      body: { locked: true },
    });
    expect(locked.status).toBe(200);

    const res = await generate(claire, { from: WEEK, to: WEEK_END });
    expect(res.status).toBe(201);
    expect(res.body.kept).toBe(1);
    expect(res.body.replaced).toBe(before.length - 1);

    const after = await weekShifts();
    const still = after.find((s) => s.id === keep?.id);
    expect(still?.locked).toBe(true);
    expect(still?.assignee?.user.id).toBe(keep?.assignee?.user.id);
    expect(after.filter((s) => before.some((b) => b.id === s.id && b.id !== keep?.id))).toHaveLength(0);
    // Nobody else is on at the same time as the locked shift beyond the staffing level.
    const sameDay = after.filter((s) => s.date === keep?.date && s.id !== keep?.id);
    for (const s of sameDay) {
      const overlaps = s.startsAt < (keep?.endsAt ?? '') && (keep?.startsAt ?? '') < s.endsAt;
      if (keep?.date !== addDays(WEEK, 5)) expect(overlaps).toBe(false);
    }
  });

  it("leaves people off when they can't work", async () => {
    const vendor = (await mountBarkerVendors())[0];
    expect(vendor).toBeTruthy();
    const them = await signIn(env, vendor?.email ?? '');
    const off = await api(env, 'PUT', '/me/availability', {
      ...as(them),
      body: { weekly: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, mode: 'none' })), exceptions: [] },
    });
    expect(off.status).toBe(200);
    const res = await generate(claire, { from: WEEK, to: WEEK_END });
    expect(res.status).toBe(201);
    const list = await weekShifts();
    // Locked shifts stay as the admin left them; new ones skip this person.
    expect(list.filter((s) => !s.locked && s.assignee?.user.id === vendor?.userId)).toHaveLength(0);
    const mine = res.body.businesses.find((b) => b.business.id === vendor?.businessId);
    if (mine && mine.targetMinutes > 30) expect(mine.flags).toContain('limited_availability');
  });

  it('follows personal rules', async () => {
    const [, once, short, rested, late] = await mountBarkerVendors();
    const shop = (await env.ctx.db.select().from(shops).where(eq(shops.slug, 'mount-barker')))[0]?.id;
    const rule = (body: Record<string, unknown>) =>
      api(env, 'POST', '/rules', { ...as(claire), body: { shopId: shop, ...body } });
    expect((await rule({ kind: 'max_shifts_per_week', value: 1, userId: once?.userId })).status).toBe(201);
    expect((await rule({ kind: 'max_shift', value: 120, userId: short?.userId })).status).toBe(201);
    expect((await rule({ kind: 'rest_days', value: 1, userId: rested?.userId, shopId: null })).status).toBe(
      201,
    );
    expect((await rule({ kind: 'earliest_start', value: 12 * 60, userId: late?.userId })).status).toBe(201);

    const res = await generate(claire, { from: WEEK, to: WEEK_END });
    expect(res.status).toBe(201);
    const list = await weekShifts();
    const of = (userId: string | undefined) => list.filter((s) => s.assignee?.user.id === userId);
    expect(of(once?.userId).length).toBeLessThanOrEqual(1);
    for (const s of of(short?.userId).filter((x) => !x.locked)) expect(s.minutes).toBeLessThanOrEqual(120);
    for (const s of of(late?.userId).filter((x) => !x.locked))
      expect(minutesOf(s.start)).toBeGreaterThanOrEqual(720);
    const days = of(rested?.userId)
      .map((s) => s.date)
      .sort();
    for (let i = 1; i < days.length; i++) {
      expect(daysBetween(days[i - 1] ?? '', days[i] ?? '')).toBeGreaterThanOrEqual(2);
    }
  });

  it('keeps preferences where it can, and says where it could not', async () => {
    const [first] = await mountBarkerVendors();
    const shop = (await env.ctx.db.select().from(shops).where(eq(shops.slug, 'mount-barker')))[0]?.id;
    // Every day of the week: any shift they get in this draft goes against a preference.
    for (let day = 1; day <= 7; day++) {
      const made = await api(env, 'POST', '/rules', {
        ...as(claire),
        body: { shopId: shop, kind: 'avoid_day', value: day, userId: first?.userId },
      });
      expect(made.status).toBe(201);
    }
    const res = await generate(claire, { from: WEEK, to: WEEK_END });
    expect(res.status).toBe(201);
    const theirs = (await weekShifts()).filter((s) => s.assignee?.user.id === first?.userId && !s.locked);
    const missed = (res.body.preferencesMissed ?? []).filter((m) => m.person.id === first?.userId);
    expect(missed.map((m) => m.date).sort()).toEqual(theirs.map((s) => s.date).sort());
    for (const m of missed) expect(m.preference).toMatch(/^Would rather not work on \w+days$/);

    // A shift put on by hand on such a day carries a gentle warning, not a broken rule.
    const date = [0, 1, 2, 3, 4, 5, 6]
      .map((i) => addDays(WEEK, i))
      .find((d) => !theirs.some((t) => t.date === d));
    if (!date) throw new Error('no free day this week');
    const byHand = await api<ShiftDto>(env, 'POST', `/rosters/${mountBarker()}/shifts`, {
      ...as(claire),
      body: { date, start: '10:00', end: '12:00', assignee: { userId: first?.userId, override: true } },
    });
    expect(byHand.status).toBe(201);
    const seen = (await weekShifts()).find((s) => s.id === byHand.body.id);
    const preference = seen?.warnings?.find((w) => w.kind === 'preference');
    expect(preference?.message).toMatch(/would rather not work on \w+days/);
    expect(seen?.warnings?.some((w) => w.kind === 'rule' && /rather/.test(w.message))).toBe(false);
  });

  it("says so when the engine isn't there, and changes nothing", async () => {
    const before = await weekShifts();
    const real = env.ctx.engine;
    env.ctx.engine = httpEngine('http://127.0.0.1:9');
    try {
      const res = await generate(claire, { from: WEEK, to: WEEK_END });
      expect(res.status).toBe(503);
      expect(res.body.error).toBe('engine_unavailable');
    } finally {
      env.ctx.engine = real;
    }
    expect((await weekShifts()).map((s) => s.id).sort()).toEqual(before.map((s) => s.id).sort());
  });
});

function gapMinutes(g: { start: string; end: string; missing: number }) {
  return (minutesOf(g.end) - minutesOf(g.start)) * g.missing;
}
