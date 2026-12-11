import {
  type AuthResponse,
  type AvailabilityDto,
  type AvailabilityRequestDto,
  type AvailabilitySummaryDto,
  addDays,
  type MyAvailabilityRequestDto,
  type NotificationDto,
  type ShopSummary,
  todayIn,
  zonedToUtc,
} from '@lemonfizz/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { remindAvailabilityRequests } from '../src/rostering/availabilityRequests';
import { api, signIn, startTestEnv, type TestEnv, waitFor } from './helpers';

const TZ = 'Australia/Adelaide';
let env: TestEnv;
let claire: AuthResponse;
let jane: AuthResponse;
let maya: AuthResponse;
let lucy: AuthResponse;
let shops: ShopSummary[];
const as = (who: AuthResponse) => ({ token: who.accessToken });
const shopId = (name: string) => shops.find((s) => s.name === name)?.id ?? '';
const send = (who: AuthResponse, shop: string, body: Record<string, unknown>) =>
  api<AvailabilityRequestDto & { message?: string }>(
    env,
    'POST',
    `/shops/${shopId(shop)}/availability-requests`,
    {
      ...as(who),
      body,
    },
  );
const mine = async (who: AuthResponse) =>
  (await api<MyAvailabilityRequestDto[]>(env, 'GET', '/me/availability-requests', as(who))).body;
const notes = async (who: AuthResponse) =>
  (await api<NotificationDto[]>(env, 'GET', '/notifications', as(who))).body.filter(
    (n) => n.type === 'availability.requested',
  );

beforeAll(async () => {
  env = await startTestEnv();
  [claire, jane, maya, lucy] = await Promise.all([
    signIn(env, 'claire@example.com'),
    signIn(env, 'jane@example.com'),
    signIn(env, 'maya@example.com'),
    signIn(env, 'lucy@example.com'),
  ]);
  shops = (await api<ShopSummary[]>(env, 'GET', '/shops', as(claire))).body;
});
afterAll(async () => {
  await env.close();
});

describe('availability requests', () => {
  const due = addDays(todayIn(TZ), 5);

  it('is for admins who manage the shop, with a date from today', async () => {
    expect((await send(maya, 'Blackwood', { dueOn: due })).status).toBe(403);
    // Jane runs rosters at Blackwood only.
    expect((await send(jane, 'Mount Barker', { dueOn: due })).status).toBe(403);
    expect((await send(claire, 'Blackwood', { dueOn: addDays(todayIn(TZ), -1) })).status).toBe(400);
    expect((await send(claire, 'Blackwood', { dueOn: addDays(todayIn(TZ), 90) })).status).toBe(400);
  });

  it("asks a shop's vendors, and shows who has checked", async () => {
    const sent = await send(jane, 'Blackwood', { dueOn: due, note: 'Planning the January block.' });
    expect(sent.status).toBe(201);
    expect(sent.body.total).toBeGreaterThan(1);
    expect(sent.body.done).toBe(0);
    expect(sent.body.people.some((p) => p.user.id === maya.user.id && !p.done)).toBe(true);
    expect(sent.body.createdBy?.name).toBe('Jane');

    const told = await waitFor(async () => (await notes(maya))[0]);
    expect(told.title).toBe('Check your availability for Blackwood');
    expect(told.body).toContain('Planning the January block.');
    expect((await mine(maya)).map((r) => r.id)).toEqual([sent.body.id]);
    expect((await mine(lucy)).map((r) => r.id)).toEqual([sent.body.id]);

    // Saving her availability, unchanged, counts as checking it.
    const current = (await api<AvailabilityDto>(env, 'GET', '/me/availability', as(maya))).body;
    const saved = await api(env, 'PUT', '/me/availability', {
      ...as(maya),
      body: { weekly: current.weekly, exceptions: current.exceptions, note: current.note },
    });
    expect(saved.status).toBe(200);
    expect(await mine(maya)).toEqual([]);
    const list = (
      await api<AvailabilityRequestDto[]>(
        env,
        'GET',
        `/shops/${shopId('Blackwood')}/availability-requests`,
        as(jane),
      )
    ).body;
    expect(list[0]?.done).toBe(1);
    expect(list[0]?.people.find((p) => p.user.id === maya.user.id)?.done).toBe(true);
    // Those still to check come first.
    expect(list[0]?.people[0]?.done).toBe(false);
  });

  it('sums up, before drafting, who has never entered availability and the last request', async () => {
    const res = await api<AvailabilitySummaryDto>(
      env,
      'GET',
      `/shops/${shopId('Blackwood')}/availability-summary`,
      as(jane),
    );
    expect(res.status).toBe(200);
    expect(res.body.total).toBeGreaterThan(1);
    expect(res.body.lastRequest?.done).toBe(1);
    expect(res.body.lastRequest?.total).toBe(res.body.total);
    // Maya has saved hers; everyone listed has never saved theirs.
    expect(res.body.neverEntered.some((p) => p.user.id === maya.user.id)).toBe(false);
    expect(res.body.neverEntered.every((p) => p.updatedAt === null)).toBe(true);
    expect(
      (await api(env, 'GET', `/shops/${shopId('Mount Barker')}/availability-summary`, as(jane))).status,
    ).toBe(403);
  });

  it('reminds those who still have not checked, the day before, once', async () => {
    const before = (await notes(lucy)).length;
    const mayaBefore = (await notes(maya)).length;
    const remind = (date: string, time: string) =>
      remindAvailabilityRequests(
        { db: env.ctx.db, notifyQueue: env.ctx.notifyQueue },
        zonedToUtc(date, time, TZ),
      );
    expect(await remind(addDays(due, -1), '08:30')).toBe(0);
    expect(await remind(addDays(due, -1), '09:15')).toBeGreaterThan(0);
    const reminder = await waitFor(async () => (await notes(lucy)).length > before && (await notes(lucy))[0]);
    expect(reminder.title).toBe('Reminder: check your availability');
    expect(reminder.body).toContain('by tomorrow');
    expect((await notes(maya)).length).toBe(mayaBefore);
    expect(await remind(addDays(due, -1), '10:00')).toBe(0);
  });
});
