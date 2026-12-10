import {
  type ApiErrorBody,
  type AuthResponse,
  addDays,
  type CandidateDto,
  describeRule,
  type OpenShiftDto,
  type RosterDto,
  type RosterRuleDto,
  type ShiftDto,
  type ShopSummary,
  startOfWeek,
  todayIn,
} from '@lemonfizz/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, signIn, startTestEnv, type TestEnv } from './helpers';

describe('roster rules', () => {
  let env: TestEnv;
  let claire: AuthResponse;
  let jane: AuthResponse;
  let lucy: AuthResponse;
  let shops: ShopSummary[];
  const as = (who: AuthResponse) => ({ token: who.accessToken });
  const shopId = (name: string) => shops.find((s) => s.name === name)?.id ?? '';
  const RULE_DAY = addDays(startOfWeek(todayIn('Australia/Adelaide')), 63);
  const blackwoodRoster = async () =>
    (await api<RosterDto[]>(env, 'GET', '/rosters', as(claire))).body.find((r) => r.name === 'Blackwood')?.id;
  const create = (who: AuthResponse, body: Record<string, unknown>) =>
    api<RosterRuleDto & { message?: string }>(env, 'POST', '/rules', { ...as(who), body });
  const list = (who: AuthResponse, shop: string) =>
    api<RosterRuleDto[]>(env, 'GET', `/rules?shopId=${shopId(shop)}`, as(who));

  beforeAll(async () => {
    env = await startTestEnv();
    [claire, jane, lucy] = await Promise.all([
      signIn(env, 'claire@example.com'),
      signIn(env, 'jane@example.com'),
      signIn(env, 'lucy@example.com'),
    ]);
    shops = (await api<ShopSummary[]>(env, 'GET', '/shops', as(claire))).body;
  });
  afterAll(async () => {
    await env.close();
  });

  it('is for admins who manage rosters at the shop', async () => {
    expect((await list(lucy, 'Blackwood')).status).toBe(403);
    expect((await create(lucy, { kind: 'max_shift', value: 120, userId: lucy.user.id })).status).toBe(403);
    // Jane coordinates Blackwood only: rules there, but not for every shop or elsewhere.
    expect((await list(jane, 'Blackwood')).status).toBe(200);
    expect((await list(jane, 'Mount Barker')).status).toBe(403);
    const everywhere = await create(jane, { kind: 'rest_days', value: 1, userId: lucy.user.id });
    expect(everywhere.status).toBe(403);
    expect(everywhere.body.message).toMatch(/every shop/);
    const there = await create(jane, {
      kind: 'max_shift',
      value: 120,
      userId: lucy.user.id,
      shopId: shopId('Blackwood'),
      reason: 'Back injury',
    });
    expect(there.status).toBe(201);
    expect(there.body.user?.name).toBe(lucy.user.name);
    expect(there.body.shop?.name).toBe('Blackwood');
    expect(there.body.updatedBy?.name).toBe('Jane');
  });

  it('checks the values', async () => {
    const base = { userId: lucy.user.id, shopId: shopId('Blackwood') };
    expect((await create(claire, { ...base, kind: 'max_shift', value: 25 })).status).toBe(400);
    expect((await create(claire, { ...base, kind: 'rest_days', value: 9 })).status).toBe(400);
    expect((await create(claire, { ...base, kind: 'earliest_start', value: 610 })).status).toBe(400);
    expect((await create(claire, { ...base, kind: 'nap_time', value: 60 })).status).toBe(400);
    const both = await create(claire, {
      kind: 'max_shift',
      value: 120,
      userId: lucy.user.id,
      businessId: lucy.user.id,
    });
    expect(both.status).toBe(400);
    const nobody = await create(claire, {
      kind: 'max_shift',
      value: 120,
      userId: '00000000-0000-7000-8000-000000000000',
    });
    expect(nobody.status).toBe(400);
  });

  it('lists the rules that apply at a shop', async () => {
    const all = await create(claire, { kind: 'rest_days', value: 1, userId: lucy.user.id });
    expect(all.status).toBe(201);
    const elsewhere = await create(claire, {
      kind: 'max_shifts_per_week',
      value: 2,
      shopId: shopId('Mount Barker'),
    });
    expect(elsewhere.status).toBe(201);
    const blackwood = (await list(jane, 'Blackwood')).body;
    expect(blackwood.map((r) => r.kind).sort()).toEqual(['max_shift', 'rest_days']);
    expect(blackwood.find((r) => r.kind === 'rest_days')?.shop).toBeNull();
    const mountBarker = (await list(claire, 'Mount Barker')).body;
    expect(mountBarker.map((r) => r.kind).sort()).toEqual(['max_shifts_per_week', 'rest_days']);
    expect(mountBarker.find((r) => r.kind === 'max_shifts_per_week')?.user).toBeNull();
  });

  it('changes and removes rules within the admin’s shops', async () => {
    const rules = (await list(jane, 'Blackwood')).body;
    const everyShop = rules.find((r) => r.kind === 'rest_days');
    const janes = rules.find((r) => r.kind === 'max_shift');
    const edit = (who: AuthResponse, id: string, body: Record<string, unknown>) =>
      api<RosterRuleDto>(env, 'PUT', `/rules/${id}`, { ...as(who), body });

    expect(
      (await edit(jane, everyShop?.id ?? '', { kind: 'rest_days', value: 2, userId: lucy.user.id })).status,
    ).toBe(403);
    const changed = await edit(claire, everyShop?.id ?? '', {
      kind: 'rest_days',
      value: 2,
      userId: lucy.user.id,
    });
    expect(changed.status).toBe(200);
    expect(changed.body.value).toBe(2);
    expect(changed.body.updatedBy?.name).toBe('Claire');
    // Jane can't move her rule to every shop.
    expect(
      (await edit(jane, janes?.id ?? '', { kind: 'max_shift', value: 150, userId: lucy.user.id })).status,
    ).toBe(403);

    expect((await api(env, 'DELETE', `/rules/${everyShop?.id}`, as(jane))).status).toBe(403);
    expect((await api(env, 'DELETE', `/rules/${janes?.id}`, as(jane))).status).toBe(204);
    expect((await list(jane, 'Blackwood')).body.map((r) => r.kind)).toEqual(['rest_days']);
  });

  it('takes Override allocations to break a rule by hand, and still warns', async () => {
    expect(
      (
        await create(claire, {
          kind: 'max_shift',
          value: 120,
          userId: lucy.user.id,
          shopId: shopId('Blackwood'),
        })
      ).status,
    ).toBe(201);
    const blackwood = await blackwoodRoster();
    const shift = (who: AuthResponse, date: string, start: string, end: string, override = false) =>
      api<ShiftDto & ApiErrorBody>(env, 'POST', `/rosters/${blackwood}/shifts`, {
        ...as(who),
        body: { date, start, end, assignee: { userId: lucy.user.id, override } },
      });
    const refused = await shift(claire, RULE_DAY, '10:00', '14:00');
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('availability_conflict');
    expect(refused.body.message).toBe('Lucy Hartmann: breaks their rule: shifts of 2h at most');
    expect(refused.body.details).toMatchObject({ rules: ['shifts of 2h at most'], canOverride: true });
    // Jane coordinates Blackwood, without Override allocations.
    expect((await shift(jane, RULE_DAY, '10:00', '14:00', true)).status).toBe(403);

    const long = await shift(claire, RULE_DAY, '10:00', '14:00', true);
    expect(long.status).toBe(201);
    expect(long.body.warnings?.find((w) => w.kind === 'rule')?.message).toContain('shifts of 2h at most');
    // Lucy also needs two clear days between shifts, at any shop (set earlier).
    const next = await shift(claire, addDays(RULE_DAY, 1), '10:00', '12:00');
    expect(next.status).toBe(409);
    expect(next.body.message).toContain('2 clear days');
    const fine = await shift(claire, addDays(RULE_DAY, 4), '10:00', '12:00');
    expect(fine.status).toBe(201);
    expect(fine.body.warnings?.filter((w) => w.kind === 'rule')).toEqual([]);
  });

  it("shows whose rules a shift would break, and vendors can't claim one that breaks theirs", async () => {
    const blackwood = await blackwoodRoster();
    // The day after Lucy's last shift: too soon for her.
    const date = addDays(RULE_DAY, 5);
    const empty = await api<ShiftDto>(env, 'POST', `/rosters/${blackwood}/shifts`, {
      ...as(claire),
      body: { date, start: '10:00', end: '12:00', open: true },
    });
    expect(empty.status).toBe(201);
    const candidates = (
      await api<CandidateDto[]>(env, 'GET', `/shifts/${empty.body.id}/candidates`, as(claire))
    ).body;
    const mine = candidates.findIndex((c) => c.user.id === lucy.user.id);
    expect(candidates[mine]?.rules).toEqual(['at least 2 clear days between shifts, at any shop']);
    // People who need no override come first.
    expect(candidates[0]?.rules).toEqual([]);
    expect(mine).toBeGreaterThan(0);

    await api(env, 'POST', `/rosters/${blackwood}/publish`, {
      ...as(claire),
      body: { from: date, to: date },
    });
    const open = (await api<OpenShiftDto[]>(env, 'GET', '/me/open-shifts', as(lucy))).body;
    expect(open.find((s) => s.id === empty.body.id)?.rules).toEqual([
      'at least 2 clear days between shifts, at any shop',
    ]);
    const claim = await api<ApiErrorBody>(env, 'POST', `/shifts/${empty.body.id}/claim`, as(lucy));
    expect(claim.status).toBe(409);
    expect(claim.body.message).toContain('goes against a limit set for you');
  });

  it('describes rules in plain words', () => {
    expect(describeRule('max_shift', 120)).toBe('Shifts of 2h at most');
    expect(describeRule('rest_days', 1)).toBe('At least 1 clear day between shifts, at any shop');
    expect(describeRule('earliest_start', 600)).toBe('Starts 10am or later');
    expect(describeRule('latest_finish', 24 * 60)).toBe('Finishes by midnight');
    expect(describeRule('max_shifts_per_week', 0)).toBe('No shifts');
  });
});
