import {
  type AgreementDto,
  type AgreementTypeDto,
  type AuthResponse,
  addDays,
  type MyRenewalDto,
  type NotificationDto,
  type RenewalsDto,
  type ShopSummary,
  todayIn,
  zonedToUtc,
} from '@lemonfizz/shared';
import { and, eq, gte, lte } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { remindRenewals } from '../src/agreements/renewals';
import { blocks, businesses } from '../src/db/schema';
import { api, signIn, startTestEnv, type TestEnv, waitFor } from './helpers';

const TZ = 'Australia/Adelaide';
const today = todayIn(TZ);
let env: TestEnv;
let claire: AuthResponse;
let jane: AuthResponse;
let maya: AuthResponse;
let lucy: AuthResponse;
let blockId: string;
let blockEnd: string;
let mayas: AgreementDto;
let lucys: AgreementDto;
const as = (who: AuthResponse) => ({ token: who.accessToken });
const answer = (who: AuthResponse, agreementId: string, body: Record<string, unknown>) =>
  api<{ message?: string }>(env, 'PUT', `/agreements/${agreementId}/renewal`, {
    ...as(who),
    body: { blockId, ...body },
  });
const notes = async (who: AuthResponse) =>
  (await api<NotificationDto[]>(env, 'GET', '/notifications', as(who))).body;

beforeAll(async () => {
  env = await startTestEnv();
  [claire, jane, maya, lucy] = await Promise.all([
    signIn(env, 'claire@example.com'),
    signIn(env, 'jane@example.com'),
    signIn(env, 'maya@example.com'),
    signIn(env, 'lucy@example.com'),
  ]);
  const shops = (await api<ShopSummary[]>(env, 'GET', '/shops', as(claire))).body;
  const blackwood = shops.find((s) => s.name === 'Blackwood')?.id ?? '';
  const [block] = await env.ctx.db
    .select()
    .from(blocks)
    .where(and(eq(blocks.shopId, blackwood), lte(blocks.startsOn, today), gte(blocks.endsOn, today)));
  if (!block) throw new Error('no current Blackwood block');
  blockId = block.id;
  blockEnd = block.endsOn;
  await env.ctx.db
    .update(blocks)
    .set({ renewalDeadline: addDays(today, 5) })
    .where(eq(blocks.id, block.id));
  const type = (
    await api<AgreementTypeDto>(env, 'POST', '/agreement-types', {
      ...as(claire),
      body: { name: 'Shelf', priceCents: 4500, minutesPerWeek: 240 },
    })
  ).body;
  const businessOf = async (name: string) =>
    (await env.ctx.db.select().from(businesses).where(eq(businesses.name, name)))[0]?.id ?? '';
  const agree = async (business: string) =>
    (
      await api<AgreementDto>(env, 'POST', `/businesses/${await businessOf(business)}/agreements`, {
        ...as(claire),
        body: { shopId: blackwood, typeId: type.id, startsOn: addDays(today, -30) },
      })
    ).body;
  mayas = await agree('Wattle & Clay');
  lucys = await agree('Copper Kettle Tea');
});
afterAll(async () => {
  await env.close();
});

describe('renewals', () => {
  it('asks a vendor about each agreement that would roll over', async () => {
    const mine = (await api<MyRenewalDto[]>(env, 'GET', '/me/renewals', as(maya))).body;
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      shop: { name: 'Blackwood' },
      deadline: addDays(today, 5),
      agreements: [{ id: mayas.id, type: 'Shelf', answer: null }],
    });
  });

  it('takes their answer, and tells the admins when they leave or want a change', async () => {
    expect((await answer(maya, mayas.id, { decision: 'change' })).status).toBe(400);
    expect((await answer(lucy, mayas.id, { decision: 'stay' })).status).toBe(403);
    const changed = await answer(maya, mayas.id, { decision: 'change', note: 'A bigger shelf, please' });
    expect(changed.status).toBe(200);
    await waitFor(async () =>
      (await notes(claire)).find(
        (n) => n.type === 'renewal.answered' && n.title === 'Wattle & Clay wants a change at Blackwood',
      ),
    );
    const mine = (await api<MyRenewalDto[]>(env, 'GET', '/me/renewals', as(maya))).body;
    expect(mine[0]?.agreements[0]?.answer).toMatchObject({
      decision: 'change',
      note: 'A bigger shelf, please',
    });

    const view = await api<RenewalsDto>(env, 'GET', `/blocks/${blockId}/renewals`, as(claire));
    expect(view.body.rows.find((r) => r.agreementId === mayas.id)?.answer?.decision).toBe('change');
    expect(view.body.rows.find((r) => r.agreementId === lucys.id)?.answer).toBeNull();
    expect((await api(env, 'GET', `/blocks/${blockId}/renewals`, as(jane))).status).toBe(403);
  });

  it("ends the leavers' agreements on the block's last day", async () => {
    expect((await answer(maya, mayas.id, { decision: 'leave' })).status).toBe(200);
    const res = await api<RenewalsDto & { ended: number }>(
      env,
      'POST',
      `/blocks/${blockId}/renewals/end-leavers`,
      as(claire),
    );
    expect(res.body.ended).toBe(1);
    const after = (
      await api<AgreementDto[]>(env, 'GET', `/businesses/${mayas.business.id}/agreements`, as(claire))
    ).body;
    expect(after.find((a) => a.id === mayas.id)?.endsOn).toBe(blockEnd);
    // It no longer rolls over, so there's nothing to ask.
    expect((await api<MyRenewalDto[]>(env, 'GET', '/me/renewals', as(maya))).body).toEqual([]);
  });

  it('reminds those who have not answered, a week before the deadline, once', async () => {
    const remind = (date: string) =>
      remindRenewals({ db: env.ctx.db, notifyQueue: env.ctx.notifyQueue }, zonedToUtc(date, '10:00', TZ));
    expect(await remind(addDays(today, -10))).toBe(0);
    expect(await remind(addDays(today, 1))).toBeGreaterThan(0);
    const reminder = await waitFor(async () =>
      (await notes(lucy)).find((n) => n.type === 'renewal.requested'),
    );
    expect(reminder.title).toBe('Staying at Blackwood next block?');
    expect(await remind(addDays(today, 2))).toBe(0);
  });

  it('closes to vendors after the deadline; admins can still record an answer', async () => {
    await env.ctx.db
      .update(blocks)
      .set({ renewalDeadline: addDays(today, -1) })
      .where(eq(blocks.id, blockId));
    const late = await answer(lucy, lucys.id, { decision: 'stay' });
    expect(late.status).toBe(409);
    expect((await answer(claire, lucys.id, { decision: 'stay' })).status).toBe(200);
  });
});
