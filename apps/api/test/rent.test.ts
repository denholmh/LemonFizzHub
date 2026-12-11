import {
  type AgreementTypeDto,
  type AuditPageDto,
  type AuthResponse,
  type BusinessDetailDto,
  type DashboardDto,
  type MyBusinessDto,
  type RentDto,
  rentDue,
  rentStatus,
  type ShopSummary,
  todayIn,
  upliftOn,
} from '@lemonfizz/shared';
import { and, eq, gte, lte } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blocks } from '../src/db/schema';
import { api, signIn, startTestEnv, type TestEnv } from './helpers';

const TZ = 'Australia/Adelaide';
const today = todayIn(TZ);
let env: TestEnv;
let claire: AuthResponse;
let jane: AuthResponse;
let maya: AuthResponse;
let vendor: AuthResponse;
let block: typeof blocks.$inferSelect;
let business: BusinessDetailDto;
const as = (who: AuthResponse) => ({ token: who.accessToken });
const rent = async (who = claire) =>
  api<RentDto & { message?: string }>(env, 'GET', `/blocks/${block.id}/rent`, as(who));
const record = (who: AuthResponse, body: Record<string, unknown>) =>
  api<RentDto & { message?: string }>(env, 'PUT', `/blocks/${block.id}/rent/${business.id}`, {
    ...as(who),
    body,
  });
const ours = (r: RentDto) => r.rows.find((row) => row.business.id === business.id);
const weekly = () =>
  rentDue(
    { startsOn: block.startsOn, endsOn: null, status: 'active', frequency: 'week', priceCents: 10000 },
    block.startsOn,
    block.endsOn,
  );

beforeAll(async () => {
  env = await startTestEnv();
  [claire, jane, maya] = await Promise.all([
    signIn(env, 'claire@example.com'),
    signIn(env, 'jane@example.com'),
    signIn(env, 'maya@example.com'),
  ]);
  const shops = (await api<ShopSummary[]>(env, 'GET', '/shops', as(claire))).body;
  const blackwood = shops.find((s) => s.name === 'Blackwood')?.id ?? '';
  const [found] = await env.ctx.db
    .select()
    .from(blocks)
    .where(and(eq(blocks.shopId, blackwood), lte(blocks.startsOn, today), gte(blocks.endsOn, today)));
  if (!found) throw new Error('no current Blackwood block');
  block = found;
  const type = async (body: Record<string, unknown>) =>
    (await api<AgreementTypeDto>(env, 'POST', '/agreement-types', { ...as(claire), body })).body;
  const [stall, fee] = [
    await type({ name: 'Stall', priceCents: 10000, frequency: 'week' }),
    await type({ name: 'Joining fee', priceCents: 5000, frequency: 'once' }),
  ];
  business = (
    await api<BusinessDetailDto>(env, 'POST', '/businesses', { ...as(claire), body: { name: 'Bramble Co' } })
  ).body;
  await api(env, 'POST', `/businesses/${business.id}/people`, {
    ...as(claire),
    body: { email: 'bramble@example.com', name: 'Bree Bramble' },
  });
  vendor = await signIn(env, 'bramble@example.com');
  for (const typeId of [stall.id, fee.id]) {
    await api(env, 'POST', `/businesses/${business.id}/agreements`, {
      ...as(claire),
      body: { shopId: blackwood, typeId, startsOn: block.startsOn },
    });
  }
});
afterAll(async () => {
  await env.close();
});

describe('rent for a block', () => {
  it('starts from what the agreements charge, unpaid', async () => {
    const row = ours((await rent()).body);
    expect(row).toMatchObject({
      calculatedCents: weekly() + 5000,
      dueCents: weekly() + 5000,
      paidCents: 0,
      outstandingCents: weekly() + 5000,
      status: 'unpaid',
    });
    expect(rentStatus(0, 0)).toBe('nothing');
    expect((await rent(jane)).status).toBe(403);
  });

  it('adds the block uplift to weekly rent but not one-off charges', async () => {
    const body = { percent: 20 };
    expect((await api(env, 'PUT', `/blocks/${block.id}/rent/uplift`, { ...as(jane), body })).status).toBe(
      403,
    );
    expect(
      (await api(env, 'PUT', `/blocks/${block.id}/rent/uplift`, { ...as(claire), body: { percent: 300 } }))
        .status,
    ).toBe(400);
    const set = await api<RentDto>(env, 'PUT', `/blocks/${block.id}/rent/uplift`, { ...as(claire), body });
    expect(set.body.upliftPercent).toBe(20);
    const row = ours(set.body);
    const extra = upliftOn(weekly(), 'week', 20);
    expect(extra).toBe(Math.round(weekly() * 0.2));
    expect(row?.agreements.map((a) => [a.type, a.upliftCents])).toEqual(
      expect.arrayContaining([
        ['Stall', extra],
        ['Joining fee', 0],
      ]),
    );
    expect(row?.calculatedCents).toBe(weekly() + extra + 5000);
    const events = (
      await api<AuditPageDto>(env, 'GET', '/admin/audit?action=rent.uplift_changed', as(claire))
    ).body.events;
    expect(events[0]?.summary).toBe(`Set the rent uplift for Blackwood, ${block.name} to 20%`);
  });

  it('takes changes by hand, with why, and payments, with when', async () => {
    expect((await record(claire, { adjustmentCents: -2000 })).status).toBe(400);
    expect((await record(claire, { paidCents: 1000 })).status).toBe(400);
    expect((await record(maya, { paidCents: 1000, paidOn: today })).status).toBe(403);
    expect((await record(jane, { paidCents: 1000, paidOn: today })).status).toBe(403);

    const before = ours((await rent()).body);
    const saved = await record(claire, {
      adjustmentCents: -2000,
      adjustmentNote: 'Closed for a day',
      paidCents: 5000,
      paidOn: today,
      paymentNote: 'Bank transfer',
    });
    expect(saved.status).toBe(200);
    const row = ours(saved.body);
    const due = (before?.calculatedCents ?? 0) - 2000;
    expect(row).toMatchObject({
      adjustmentCents: -2000,
      adjustmentNote: 'Closed for a day',
      dueCents: due,
      paidCents: 5000,
      paidOn: today,
      outstandingCents: due - 5000,
      status: 'part',
    });
    expect(saved.body.outstandingCents).toBe(saved.body.totalCents - saved.body.paidCents);
    const events = (await api<AuditPageDto>(env, 'GET', '/admin/audit?action=rent.changed', as(claire))).body
      .events;
    expect(events[0]?.summary).toContain('Bramble Co at Blackwood');
    expect(events[0]?.summary).toContain('rent changed by −$20, $50 paid');
  });

  it('shows the business its rent and what is still to pay', async () => {
    const [mine] = (await api<MyBusinessDto[]>(env, 'GET', '/me/businesses', as(vendor))).body;
    const row = ours((await rent()).body);
    expect(mine?.rent).toEqual([
      expect.objectContaining({
        shop: expect.objectContaining({ name: 'Blackwood' }),
        upliftPercent: 20,
        dueCents: row?.dueCents,
        paidCents: 5000,
        outstandingCents: row?.outstandingCents,
        status: 'part',
      }),
    ]);
    // Nothing about anyone else's.
    expect((await rent(vendor)).status).toBe(403);
  });

  it('puts rent still to pay on the dashboard, for admins who see money', async () => {
    const dash = async (who: AuthResponse) =>
      (await api<DashboardDto>(env, 'GET', '/dashboard', as(who))).body;
    const owed = ours((await rent()).body)?.outstandingCents ?? 0;
    const before = (await dash(claire)).rent?.find((r) => r.block.id === block.id);
    expect(before?.outstandingCents).toBeGreaterThanOrEqual(owed);
    expect((await dash(jane)).rent).toBeNull();

    const row = ours((await rent()).body);
    const paid = await record(claire, {
      adjustmentCents: -2000,
      adjustmentNote: 'Closed for a day',
      paidCents: row?.dueCents,
      paidOn: today,
    });
    expect(ours(paid.body)?.status).toBe('paid');
    const after = (await dash(claire)).rent?.find((r) => r.block.id === block.id);
    expect((before?.outstandingCents ?? 0) - (after?.outstandingCents ?? 0)).toBe(owed);

    const csv = (await api<{ csv: string }>(env, 'GET', `/blocks/${block.id}/rent/export`, as(claire))).body
      .csv;
    expect(csv).toContain('From agreements ($), with 20% uplift');
    expect(csv).toContain('Bramble Co,');
    expect(csv).toContain('Closed for a day');
    expect(csv).toMatch(/Bramble Co,.*,Paid\r?\n/);
  });
});
