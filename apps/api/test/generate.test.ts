import {
  type AuthResponse,
  addDays,
  type DraftProgressDto,
  type DraftStatusDto,
  daysBetween,
  draftParts,
  minutesOf,
  type RosterDto,
  type RosterRunDto,
  type ShiftDto,
  startOfWeek,
  todayIn,
} from '@lemonfizz/shared';
import { and, eq, gte, lte, ne } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blocks, businesses, businessMembers, businessShops, shops, users } from '../src/db/schema';
import { type EngineResult, httpEngine, type RosterEngine } from '../src/rostering/engine';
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

  type Started = DraftProgressDto & { error?: string; message?: string };
  const start = (who: AuthResponse, body: Record<string, unknown>, roster = mountBarker()) =>
    api<Started>(env, 'POST', `/rosters/${roster}/generate`, { ...as(who), body });
  const status = async (runId: string, roster = mountBarker()) =>
    (await api<DraftStatusDto>(env, 'GET', `/rosters/${roster}/runs/${runId}/status`, as(claire))).body;
  /** Polls a draft until `done` says so (by default, until it ends). */
  async function until(
    runId: string,
    done: (s: DraftStatusDto) => boolean = (s) => s.state !== 'running',
    roster = mountBarker(),
  ) {
    for (let i = 0; i < 240; i++) {
      const now = await status(runId, roster);
      if (done(now)) return now;
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error('The draft never got there');
  }
  /** Starts a draft and waits for it: 201 with the run when it's saved, else how it ended. */
  async function generate(who: AuthResponse, body: Record<string, unknown>, roster = mountBarker()) {
    const started = await start(who, body, roster);
    if (started.status !== 202) return started as unknown as { status: number; body: RosterRunDto & Started };
    const end = await until(started.body.id, undefined, roster);
    if (end.state === 'done') return { status: 201, body: end.run as RosterRunDto & Started };
    return { status: end.state === 'failed' ? 503 : 409, body: end as unknown as RosterRunDto & Started };
  }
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
    // The first draft of these dates has nothing to stay close to.
    expect(run.sameAsBefore).toBeUndefined();
  });

  it('keeps the last draft where nothing needs to change', async () => {
    const before = (await weekShifts()).filter((s) => s.status === 'draft' && !s.locked && s.assignee);
    const res = await generate(claire, { from: WEEK, to: WEEK_END });
    expect(res.status).toBe(201);
    const same = res.body.sameAsBefore;
    expect(same?.of).toBe(before.length);
    // Nothing changed, so (nearly) everyone stays on the same day.
    expect(same?.shifts ?? 0).toBeGreaterThanOrEqual(Math.floor(before.length * 0.9));
    const after = (await weekShifts()).filter((s) => s.assignee);
    const key = (s: ShiftDto) => `${s.assignee?.user.id} ${s.date}`;
    const kept = before.filter((b) => after.some((a) => key(a) === key(b))).length;
    expect(kept).toBe(same?.shifts);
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

  /**
   * An engine that drafts for real, says how it's going, then waits to be stopped: the result
   * is the real draft (kept), or nothing when stopped before it "found" one.
   */
  function heldEngine(real: RosterEngine, { findsOne = true } = {}) {
    const waiting = new Map<string, () => void>();
    // Like the real engine, a stop that comes before the wait still counts.
    const stopped = new Set<string>();
    const engine: RosterEngine = {
      async solve(problem, options = {}) {
        options.onProgress?.({ seconds: 1, solutions: 0, unfilledMinutes: null });
        const draft = await real.solve(problem);
        if (findsOne) options.onProgress?.({ seconds: 2, solutions: 3, unfilledMinutes: 120 });
        const id = options.runId ?? '';
        await new Promise<void>((resolve) => (stopped.has(id) ? resolve() : waiting.set(id, resolve)));
        const empty: EngineResult = { ...draft, status: 'failed', assignments: [], gaps: [] };
        return { ...(findsOne ? { ...draft, status: 'feasible' } : empty), stopped: true };
      },
      async stop(runId) {
        stopped.add(runId);
        waiting.get(runId)?.();
      },
    };
    return engine;
  }

  it('drafts in the background, says how it is going, and stops keeping the best so far', async () => {
    const real = env.ctx.engine;
    env.ctx.engine = heldEngine(real);
    try {
      const started = await start(claire, { from: WEEK, to: WEEK_END });
      expect(started.status).toBe(202);
      const draft = started.body;
      expect(draft).toMatchObject({ phase: 'drafting', from: WEEK, to: WEEK_END, stopping: false });
      expect(draft.neededMinutes).toBe((5 * 8 + 16 + 6) * 60);
      expect(draft.limitSeconds).toBeGreaterThan(0);
      expect(draft.startedBy.id).toBe(claire.user.id);

      // One at a time, and anyone managing the roster can see it.
      expect((await start(claire, { from: WEEK, to: WEEK_END })).status).toBe(409);
      const current = await api<{ progress: DraftProgressDto | null }>(
        env,
        'GET',
        `/rosters/${mountBarker()}/drafting`,
        as(claire),
      );
      expect(current.body.progress?.id).toBe(draft.id);
      expect((await api(env, 'GET', `/rosters/${mountBarker()}/drafting`, as(jane))).status).toBe(403);

      const going = await until(draft.id, (s) => s.state === 'running' && s.progress.unfilledMinutes === 120);
      expect(going.state === 'running' && going.progress.seconds).toBe(2);

      const stop = await api<DraftStatusDto>(
        env,
        'POST',
        `/rosters/${mountBarker()}/runs/${draft.id}/stop`,
        as(claire),
      );
      expect(stop.body).toMatchObject({ state: 'running', progress: { stopping: true } });
      const end = await until(draft.id);
      if (end.state !== 'done') throw new Error(`Expected the draft to be saved, got ${end.state}`);
      expect(end.run.id).toBe(draft.id);
      expect(end.run.stoppedEarly).toBe(true);
      expect(end.run.filled).toBeGreaterThan(0);
      expect((await weekShifts()).filter((s) => s.status === 'draft').length).toBeGreaterThan(0);

      const after = await api<{ progress: DraftProgressDto | null }>(
        env,
        'GET',
        `/rosters/${mountBarker()}/drafting`,
        as(claire),
      );
      expect(after.body.progress).toBeNull();
    } finally {
      env.ctx.engine = real;
    }
  });

  it('changes nothing when stopped before a draft is found', async () => {
    const before = await weekShifts();
    const real = env.ctx.engine;
    env.ctx.engine = heldEngine(real, { findsOne: false });
    try {
      const started = await start(claire, { from: WEEK, to: WEEK_END });
      expect(started.status).toBe(202);
      await until(started.body.id, (s) => s.state === 'running' && s.progress.seconds === 1);
      await api(env, 'POST', `/rosters/${mountBarker()}/runs/${started.body.id}/stop`, as(claire));
      expect(await until(started.body.id)).toEqual({ state: 'cancelled' });
    } finally {
      env.ctx.engine = real;
    }
    expect((await weekShifts()).map((s) => s.id).sort()).toEqual(before.map((s) => s.id).sort());
    // The roster is free again.
    const again = await generate(claire, { from: WEEK, to: WEEK_END });
    expect(again.status).toBe(201);
  });

  /** The real engine with a short time limit, so a block's parts draft quickly. */
  const quick = (real: RosterEngine): RosterEngine => ({
    solve: (problem, options) => real.solve({ ...problem, timeLimitSeconds: 2 }, options),
    stop: (runId) => real.stop?.(runId) ?? Promise.resolve(),
  });
  async function currentBlock() {
    const [shop] = await env.ctx.db.select().from(shops).where(eq(shops.slug, 'mount-barker'));
    const today = todayIn('Australia/Adelaide');
    const [block] = await env.ctx.db
      .select()
      .from(blocks)
      .where(and(eq(blocks.shopId, shop?.id ?? ''), lte(blocks.startsOn, today), gte(blocks.endsOn, today)));
    if (!block) throw new Error('no current Mount Barker block');
    return { block, today };
  }
  const startBlock = (who: AuthResponse, body: Record<string, unknown>) =>
    api<Started>(env, 'POST', `/rosters/${mountBarker()}/generate-block`, { ...as(who), body });

  it('drafts the rest of a block in parts, one after another', { timeout: 90_000 }, async () => {
    const { block, today } = await currentBlock();
    const parts = draftParts(today, block.endsOn);
    expect(parts.length).toBeGreaterThan(1);
    expect((await startBlock(jane, { blockId: block.id })).status).toBe(403);
    const [elsewhere] = await env.ctx.db
      .select()
      .from(blocks)
      .where(ne(blocks.shopId, block.shopId))
      .limit(1);
    expect((await startBlock(claire, { blockId: elsewhere?.id })).status).toBe(404);

    const real = env.ctx.engine;
    env.ctx.engine = quick(real);
    try {
      const started = await startBlock(claire, { blockId: block.id });
      expect(started.status).toBe(202);
      expect(started.body).toMatchObject({
        from: today,
        to: block.endsOn,
        part: 1,
        parts: parts.length,
        partFrom: parts[0]?.from,
        partTo: parts[0]?.to,
      });
      // It moves on to the next part by itself.
      const second = await until(started.body.id, (s) => s.state !== 'running' || s.progress.part === 2);
      expect(second.state === 'running' ? second.progress.partFrom : parts[1]?.from).toBe(parts[1]?.from);
      const end = await until(started.body.id);
      if (end.state !== 'done')
        throw new Error(`Expected the block to be drafted, got ${JSON.stringify(end)}`);
      expect(end.note).toBeUndefined();
      expect(end.runs?.map((r) => [r.from, r.to])).toEqual(parts.map((p) => [p.from, p.to]));
      expect(end.run.id).toBe(end.runs?.[parts.length - 1]?.id);
      // Each part is an ordinary run, shown for the weeks it covers.
      const runs = (await api<RosterRunDto[]>(env, 'GET', `/rosters/${mountBarker()}/runs`, as(claire))).body;
      for (const r of end.runs ?? []) expect(runs.some((x) => x.id === r.id)).toBe(true);
    } finally {
      env.ctx.engine = real;
    }
  });

  it('stops after the part in hand when asked, keeping it', { timeout: 60_000 }, async () => {
    const { block } = await currentBlock();
    const real = env.ctx.engine;
    env.ctx.engine = heldEngine(quick(real));
    try {
      const started = await startBlock(claire, { blockId: block.id });
      expect(started.status).toBe(202);
      await until(started.body.id, (s) => s.state === 'running' && s.progress.unfilledMinutes === 120);
      await api(env, 'POST', `/rosters/${mountBarker()}/runs/${started.body.id}/stop`, as(claire));
      const end = await until(started.body.id);
      if (end.state !== 'done') throw new Error(`Expected the first part to be kept, got ${end.state}`);
      expect(end.runs).toHaveLength(1);
      expect(end.run.stoppedEarly).toBe(true);
      expect(end.note).toMatch(/^Stopped: drafts from .+ weren't made\.$/);
    } finally {
      env.ctx.engine = real;
    }
  });
});

function gapMinutes(g: { start: string; end: string; missing: number }) {
  return (minutesOf(g.end) - minutesOf(g.start)) * g.missing;
}
