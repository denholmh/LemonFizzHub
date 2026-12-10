import { type AuthResponse, addDays, type DashboardDto, type RosterDto, todayIn } from '@lemonfizz/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, signIn, startTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
let claire: AuthResponse; // owner
let jane: AuthResponse; // rosters at Blackwood, communications everywhere; no forms
let maya: AuthResponse; // vendor

beforeAll(async () => {
  env = await startTestEnv();
  claire = await signIn(env, 'claire@example.com');
  jane = await signIn(env, 'jane@example.com');
  maya = await signIn(env, 'maya@example.com');
});
afterAll(async () => {
  await env.close();
});

const dashboard = async (auth: AuthResponse) =>
  api<DashboardDto>(env, 'GET', '/dashboard', { token: auth.accessToken });

describe('admin dashboard', () => {
  it('is for admins', async () => {
    expect((await dashboard(maya)).status).toBe(403);
  });

  it('shows the owner every section', async () => {
    const d = (await dashboard(claire)).body;
    for (const section of ['cover', 'unfilled', 'unconfirmed', 'hoursShort', 'forms', 'tasks'] as const) {
      expect(d[section]).not.toBeNull();
    }
  });

  it('counts a shift with nobody on it, at shops the admin can see only', async () => {
    const before = (await dashboard(claire)).body.unfilled?.count ?? 0;
    const janeBefore = (await dashboard(jane)).body.unfilled?.count ?? 0;
    const rosters = (await api<RosterDto[]>(env, 'GET', '/rosters', { token: claire.accessToken })).body;
    const christies = rosters.find((r) => r.kind === 'shop' && r.shop?.name === 'Christies Beach');
    if (!christies) throw new Error('no Christies Beach roster');
    const date = addDays(todayIn('Australia/Adelaide'), 3);
    const made = await api(env, 'POST', `/rosters/${christies.id}/shifts`, {
      token: claire.accessToken,
      body: { date, start: '10:00', end: '14:00' },
    });
    expect(made.status).toBe(201);

    const after = (await dashboard(claire)).body.unfilled;
    expect(after?.count).toBe(before + 1);
    expect(
      after?.shifts.some((s) => s.shop?.name === 'Christies Beach' && s.date === date && s.start === '10:00'),
    ).toBe(true);
    // Jane runs rosters at Blackwood only.
    expect((await dashboard(jane)).body.unfilled?.count).toBe(janeBefore);
  });

  it("leaves out what the admin can't act on", async () => {
    const d = (await dashboard(jane)).body;
    expect(d.forms).toBeNull();
    expect(d.tasks).toBeNull();
    expect(d.unfilled).not.toBeNull();
  });
});
