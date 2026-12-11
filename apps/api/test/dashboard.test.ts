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

  it('narrows to one shop', async () => {
    const all = (await dashboard(claire)).body;
    const names = all.shops.map((s) => s.name);
    expect(names).toEqual(expect.arrayContaining(['Blackwood', 'Christies Beach', 'Mount Barker']));
    const at = async (who: AuthResponse, name: string) => {
      const shop = all.shops.find((s) => s.name === name);
      return api<DashboardDto>(env, 'GET', `/dashboard?shopId=${shop?.id}`, { token: who.accessToken });
    };
    const christies = (await at(claire, 'Christies Beach')).body;
    const blackwood = (await at(claire, 'Blackwood')).body;
    expect(christies.unfilled?.count).toBeGreaterThan(0);
    expect(christies.unfilled?.shifts.every((s) => s.shop?.name === 'Christies Beach')).toBe(true);
    expect(blackwood.unfilled?.shifts.some((s) => s.shop?.name === 'Christies Beach')).toBe(false);
    expect((christies.unfilled?.count ?? 0) + (blackwood.unfilled?.count ?? 0)).toBeLessThanOrEqual(
      all.unfilled?.count ?? 0,
    );
    expect(christies.hoursShort?.every((h) => h.shop.name === 'Christies Beach')).toBe(true);
    // Forms and tasks aren't tied to a shop.
    expect(christies.forms).toEqual(all.forms);
    expect(christies.shops).toEqual(all.shops);

    // Jane can't narrow to a shop she doesn't look after.
    const hers = (await dashboard(jane)).body.shops.map((s) => s.name);
    expect(hers).toContain('Blackwood');
    const elsewhere = names.find((n) => !hers.includes(n));
    if (elsewhere) expect((await at(jane, elsewhere)).status).toBe(403);
  });

  it("leaves out what the admin can't act on", async () => {
    const d = (await dashboard(jane)).body;
    expect(d.forms).toBeNull();
    expect(d.tasks).toBeNull();
    expect(d.unfilled).not.toBeNull();
  });
});

describe('dashboard: agreements, documents and updates', () => {
  const as = (who: AuthResponse) => ({ token: who.accessToken });
  const today = todayIn('Australia/Adelaide');
  let blackwood: string;
  let business: string;

  beforeAll(async () => {
    const shops = (await api<{ id: string; name: string }[]>(env, 'GET', '/shops', as(claire))).body;
    blackwood = shops.find((s) => s.name === 'Blackwood')?.id ?? '';
    business = (
      await api<{ id: string }>(env, 'POST', '/businesses', { ...as(claire), body: { name: 'Quandong Co' } })
    ).body.id;
  });

  it('lists empty spaces, and drops one once an agreement holds it', async () => {
    const make = async (label: string) =>
      (
        await api<{ id: string }>(env, 'POST', `/shops/${blackwood}/spaces`, {
          ...as(claire),
          body: { label, kind: 'Shelf' },
        })
      ).body.id;
    const [a1, a2] = [await make('Q1'), await make('Q2')];
    const free = async () =>
      (await dashboard(claire)).body.vacancies?.find((v) => v.shop.id === blackwood)?.spaces ?? [];
    expect(await free()).toEqual(expect.arrayContaining(['Q1', 'Q2']));
    const type = (
      await api<{ id: string }>(env, 'POST', '/agreement-types', {
        ...as(claire),
        body: { name: 'Quandong shelf', priceCents: 1000, frequency: 'week' },
      })
    ).body.id;
    await api(env, 'POST', `/businesses/${business}/agreements`, {
      ...as(claire),
      body: { shopId: blackwood, spaceId: a1, typeId: type, startsOn: today },
    });
    expect(await free()).not.toContain('Q1');
    expect(await free()).toContain('Q2');
    expect(a2).toBeTruthy();
    // Jane doesn't see confidential records.
    expect((await dashboard(jane)).body.vacancies).toBeNull();

    // Asked to sign and not yet signed.
    const draft = (
      await api<{ id: string }>(env, 'POST', `/businesses/${business}/agreements`, {
        ...as(claire),
        body: { shopId: blackwood, spaceId: a2, typeId: type, startsOn: today, status: 'draft' },
      })
    ).body.id;
    await api(env, 'POST', `/agreements/${draft}/request-signature`, as(claire));
    const unsigned = (await dashboard(claire)).body.unsigned ?? [];
    expect(unsigned.map((u) => [u.business.name, u.type, u.shop.name])).toContainEqual([
      'Quandong Co',
      'Quandong shelf',
      'Blackwood',
    ]);
    expect((await dashboard(jane)).body.unsigned).toBeNull();
  });

  it('lists documents running out at the shops the admin sees', async () => {
    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(Buffer.from('%PDF-1.4\n%%EOF\n'))], { type: 'application/pdf' }),
      'Insurance.pdf',
    );
    const file = (await (
      await fetch(`${env.baseUrl}/files`, {
        method: 'POST',
        headers: { authorization: `Bearer ${claire.accessToken}` },
        body: form,
      })
    ).json()) as { id: string };
    await api(env, 'POST', `/businesses/${business}/documents`, {
      ...as(claire),
      body: { kind: 'insurance', expiresOn: addDays(today, 5), attachmentIds: [file.id] },
    });
    const docs = (await dashboard(claire)).body.documents ?? [];
    expect(docs).toContainEqual(
      expect.objectContaining({
        business: expect.objectContaining({ name: 'Quandong Co' }),
        name: 'Public liability insurance',
        status: 'expiring',
      }),
    );
  });

  it('shows announcements not everyone has confirmed, to those who publish them', async () => {
    const sent = await api<{ id: string }>(env, 'POST', '/announcements', {
      ...as(claire),
      body: {
        title: 'New fire exits',
        body: 'Please read.',
        send: 'now',
        audience: [{ kind: 'everyone' }],
        requiresAck: true,
      },
    });
    expect(sent.status).toBe(201);
    const row = (await dashboard(claire)).body.unacknowledged?.find((a) => a.id === sent.body.id);
    expect(row).toMatchObject({ title: 'New fire exits', acknowledged: 0 });
    expect(row?.recipients).toBeGreaterThan(0);
    // Jane publishes announcements too.
    expect((await dashboard(jane)).body.unacknowledged?.some((a) => a.id === sent.body.id)).toBe(true);
  });

  it('shows uneven shares only where someone else is short', async () => {
    const d = (await dashboard(claire)).body;
    expect(d.hoursOver).not.toBeNull();
    for (const over of d.hoursOver ?? []) {
      expect(over.overMinutes).toBeGreaterThanOrEqual(120);
      expect(d.hoursShort?.some((s) => s.shop.id === over.shop.id) ?? false).toBe(true);
    }
  });
});
