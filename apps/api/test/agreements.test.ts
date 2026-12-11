import {
  type AgreementDto,
  type AgreementHoursDto,
  type AgreementTypeDto,
  type AuthResponse,
  addDays,
  type BusinessDetailDto,
  daysInForce,
  type MyBusinessDto,
  minutesOwed,
  type RentDto,
  rentDue,
  type ShopSummary,
  type SpaceDto,
  todayIn,
} from '@lemonfizz/shared';
import { and, eq, gte, lte } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blocks, hourCommitments } from '../src/db/schema';
import { api, signIn, startTestEnv, type TestEnv } from './helpers';

const TZ = 'Australia/Adelaide';
let env: TestEnv;
let claire: AuthResponse;
let jane: AuthResponse;
let shops: ShopSummary[];
const as = (who: AuthResponse) => ({ token: who.accessToken });
const shopId = (name: string) => shops.find((s) => s.name === name)?.id ?? '';
const today = todayIn(TZ);

beforeAll(async () => {
  env = await startTestEnv();
  [claire, jane] = await Promise.all([signIn(env, 'claire@example.com'), signIn(env, 'jane@example.com')]);
  shops = (await api<ShopSummary[]>(env, 'GET', '/shops', as(claire))).body;
});
afterAll(async () => {
  await env.close();
});

describe('working out hours and rent', () => {
  const a = { startsOn: '2027-01-04', endsOn: null, status: 'active' as const };
  it('counts only the days an active agreement is in force', () => {
    expect(daysInForce(a, '2027-01-01', '2027-01-31')).toBe(28);
    expect(daysInForce({ ...a, endsOn: '2027-01-10' }, '2027-01-01', '2027-01-31')).toBe(7);
    expect(daysInForce({ ...a, status: 'draft' }, '2027-01-01', '2027-01-31')).toBe(0);
    expect(daysInForce(a, '2026-12-01', '2026-12-31')).toBe(0);
  });
  it('owes hours a week over those days, to the half hour', () => {
    // Four weeks at 4 hours a week.
    expect(minutesOwed({ ...a, minutesPerWeek: 240 }, '2027-01-04', '2027-01-31')).toBe(16 * 60);
    // Three days of a 4-hour week: 1h43m, to the half hour.
    expect(minutesOwed({ ...a, endsOn: '2027-01-06', minutesPerWeek: 240 }, '2027-01-04', '2027-01-31')).toBe(
      90,
    );
  });
  it('charges rent by the week, month, block or once', () => {
    const range = ['2027-01-04', '2027-01-31'] as const;
    expect(rentDue({ ...a, frequency: 'week', priceCents: 4500 }, ...range)).toBe(4 * 4500);
    expect(rentDue({ ...a, frequency: 'month', priceCents: 36500 }, ...range)).toBe(
      Math.round((36500 * 28 * 12) / 365),
    );
    expect(rentDue({ ...a, frequency: 'block', priceCents: 30000 }, ...range)).toBe(30000);
    expect(rentDue({ ...a, startsOn: '2027-01-18', frequency: 'block', priceCents: 30000 }, ...range)).toBe(
      15000,
    );
    expect(rentDue({ ...a, frequency: 'once', priceCents: 5000 }, ...range)).toBe(5000);
    expect(rentDue({ ...a, frequency: 'once', priceCents: 5000 }, '2027-02-01', '2027-02-28')).toBe(0);
  });
});

describe('agreements', () => {
  let shelf: AgreementTypeDto;
  let space: SpaceDto;
  let fern: BusinessDetailDto;
  let agreement: AgreementDto;

  it('has agreement types, set by admins who manage settings', async () => {
    const body = { name: 'Shelf', priceCents: 4500, frequency: 'week', minutesPerWeek: 240 };
    expect((await api(env, 'POST', '/agreement-types', { ...as(jane), body })).status).toBe(403);
    const made = await api<AgreementTypeDto>(env, 'POST', '/agreement-types', { ...as(claire), body });
    expect(made.status).toBe(201);
    shelf = made.body;
    expect(shelf).toMatchObject({
      name: 'Shelf',
      priceCents: 4500,
      frequency: 'week',
      minutesPerWeek: 240,
      agreements: 0,
    });
    const twin = await api(env, 'POST', '/agreement-types', {
      ...as(claire),
      body: { ...body, name: 'shelf' },
    });
    expect(twin.status).toBe(409);
  });

  it('has spaces in each shop', async () => {
    const made = await api<SpaceDto>(env, 'POST', `/shops/${shopId('Blackwood')}/spaces`, {
      ...as(claire),
      body: { label: 'Shelf A3', kind: 'Shelf', size: '60 cm' },
    });
    expect(made.status).toBe(201);
    space = made.body;
    expect(space.heldBy).toBeNull();
    const twin = await api(env, 'POST', `/shops/${shopId('Blackwood')}/spaces`, {
      ...as(claire),
      body: { label: 'shelf a3' },
    });
    expect(twin.status).toBe(409);
    // A different shop can use the same name.
    expect(
      (
        await api(env, 'POST', `/shops/${shopId('Mount Barker')}/spaces`, {
          ...as(claire),
          body: { label: 'Shelf A3' },
        })
      ).status,
    ).toBe(201);
    expect((await api(env, 'GET', `/shops/${shopId('Blackwood')}/spaces`, as(jane))).status).toBe(403);
  });

  it('records an agreement, which links the business to the shop and holds the space', async () => {
    fern = (
      await api<BusinessDetailDto>(env, 'POST', '/businesses', {
        ...as(claire),
        body: { name: 'Fern & Fig' },
      })
    ).body;
    expect(fern.shops).toEqual([]);
    const made = await api<AgreementDto>(env, 'POST', `/businesses/${fern.id}/agreements`, {
      ...as(claire),
      body: {
        shopId: shopId('Blackwood'),
        spaceId: space.id,
        typeId: shelf.id,
        startsOn: addDays(today, -7),
        discountPercent: 10,
        signedOn: addDays(today, -10),
      },
    });
    expect(made.status).toBe(201);
    agreement = made.body;
    expect(agreement).toMatchObject({
      status: 'active',
      frequency: 'week',
      minutesPerWeek: 240,
      priceCents: 4050,
      space: { id: space.id, name: 'Shelf A3' },
      type: { name: 'Shelf' },
    });
    const detail = (await api<BusinessDetailDto>(env, 'GET', `/businesses/${fern.id}`, as(claire))).body;
    expect(detail.shops.map((s) => s.name)).toEqual(['Blackwood']);
    const spaces = (await api<SpaceDto[]>(env, 'GET', `/shops/${shopId('Blackwood')}/spaces`, as(claire)))
      .body;
    expect(spaces.find((s) => s.id === space.id)?.heldBy?.name).toBe('Fern & Fig');

    // Nobody else can hold it at the same time; a draft can wait.
    const other = (
      await api<BusinessDetailDto>(env, 'POST', '/businesses', { ...as(claire), body: { name: 'Gum Leaf' } })
    ).body;
    const clash = await api<{ message: string }>(env, 'POST', `/businesses/${other.id}/agreements`, {
      ...as(claire),
      body: { shopId: shopId('Blackwood'), spaceId: space.id, typeId: shelf.id, startsOn: today },
    });
    expect(clash.status).toBe(409);
    expect(clash.body.message).toContain('Fern & Fig');
    const draft = await api<AgreementDto>(env, 'POST', `/businesses/${other.id}/agreements`, {
      ...as(claire),
      body: {
        shopId: shopId('Blackwood'),
        spaceId: space.id,
        typeId: shelf.id,
        startsOn: today,
        status: 'draft',
      },
    });
    expect(draft.status).toBe(201);
    expect((await api(env, 'DELETE', `/agreements/${draft.body.id}`, as(claire))).status).toBe(204);
    expect((await api(env, 'DELETE', `/agreements/${agreement.id}`, as(claire))).status).toBe(409);

    // Confidential: Jane can't see them; the type can't go while it's used.
    expect((await api(env, 'GET', `/businesses/${fern.id}/agreements`, as(jane))).status).toBe(403);
    expect((await api(env, 'DELETE', `/agreement-types/${shelf.id}`, as(claire))).status).toBe(409);
    expect((await api(env, 'DELETE', `/spaces/${space.id}`, as(claire))).status).toBe(409);
  });

  it("works out a block's required hours and rent from its agreements", async () => {
    const [block] = await env.ctx.db
      .select()
      .from(blocks)
      .where(
        and(eq(blocks.shopId, shopId('Blackwood')), lte(blocks.startsOn, today), gte(blocks.endsOn, today)),
      );
    if (!block) throw new Error('no current Blackwood block');
    const terms = { startsOn: addDays(today, -7), endsOn: null, status: 'active' as const };
    const expected = minutesOwed({ ...terms, minutesPerWeek: 240 }, block.startsOn, block.endsOn);

    expect((await api(env, 'GET', `/blocks/${block.id}/agreement-hours`, as(jane))).status).toBe(403);
    const preview = (
      await api<AgreementHoursDto>(env, 'GET', `/blocks/${block.id}/agreement-hours`, as(claire))
    ).body;
    const row = preview.rows.find((r) => r.business.id === fern.id);
    expect(row).toMatchObject({ currentMinutes: null, calculatedMinutes: expected, agreements: 1 });
    // Businesses with hours set by hand but no agreements are listed, and left alone.
    const manual = preview.rows.find((r) => r.agreements === 0 && r.currentMinutes !== null);
    expect(manual).toBeDefined();

    const applied = await api<AgreementHoursDto>(env, 'POST', `/blocks/${block.id}/agreement-hours`, {
      ...as(claire),
      body: {},
    });
    expect(applied.body.rows.find((r) => r.business.id === fern.id)?.currentMinutes).toBe(expected);
    expect(applied.body.rows.find((r) => r.business.id === manual?.business.id)?.currentMinutes).toBe(
      manual?.currentMinutes,
    );
    const [saved] = await env.ctx.db
      .select()
      .from(hourCommitments)
      .where(and(eq(hourCommitments.blockId, block.id), eq(hourCommitments.businessId, fern.id)));
    expect(saved?.note).toBe('From agreements');

    const rent = (await api<RentDto>(env, 'GET', `/blocks/${block.id}/rent`, as(claire))).body;
    const due = rentDue({ ...terms, frequency: 'week', priceCents: 4050 }, block.startsOn, block.endsOn);
    expect(rent.rows.find((r) => r.business.id === fern.id)?.dueCents).toBe(due);
    expect(rent.totalCents).toBeGreaterThanOrEqual(due);
    expect((await api(env, 'GET', `/blocks/${block.id}/rent`, as(jane))).status).toBe(403);
    const csv = (await api<{ csv: string }>(env, 'GET', `/blocks/${block.id}/rent/export`, as(claire))).body
      .csv;
    expect(csv).toContain('Business,Agreement,Space,Charged,Due this block ($)');
    expect(csv).toContain(`Fern & Fig,Shelf,Shelf A3,week,${(due / 100).toFixed(2)}`);
  });

  it('shows a vendor their own agreements, with prices, but not drafts', async () => {
    await api(env, 'POST', `/businesses/${fern.id}/people`, {
      ...as(claire),
      body: { email: 'fern@example.com', name: 'Fern Lee' },
    });
    await api(env, 'POST', `/businesses/${fern.id}/agreements`, {
      ...as(claire),
      body: { shopId: shopId('Blackwood'), typeId: shelf.id, startsOn: today, status: 'draft' },
    });
    const vendor = await signIn(env, 'fern@example.com');
    const mine = (await api<MyBusinessDto[]>(env, 'GET', '/me/businesses', as(vendor))).body;
    expect(mine[0]?.agreements.map((a) => [a.type.name, a.status, a.priceCents])).toEqual([
      ['Shelf', 'active', 4050],
    ]);
    // Not anyone else's.
    expect((await api(env, 'GET', `/businesses/${fern.id}/agreements`, as(vendor))).status).toBe(403);
  });
});
