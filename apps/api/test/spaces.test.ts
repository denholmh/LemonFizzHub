import {
  type ApplicationDto,
  type AuthResponse,
  addDays,
  type ShopSummary,
  type SpaceBoardDto,
  todayIn,
} from '@lemonfizz/shared';
import { and, eq, gte, lte } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blocks } from '../src/db/schema';
import { api, signIn, startTestEnv, type TestEnv } from './helpers';

const today = todayIn('Australia/Adelaide');
let env: TestEnv;
let claire: AuthResponse;
let jane: AuthResponse;
let blackwood: string;
let block: typeof blocks.$inferSelect;
const as = (who: AuthResponse) => ({ token: who.accessToken });
const post = <T>(path: string, body?: unknown) =>
  api<T & { id: string }>(env, 'POST', path, { ...as(claire), body });

beforeAll(async () => {
  env = await startTestEnv();
  [claire, jane] = await Promise.all([signIn(env, 'claire@example.com'), signIn(env, 'jane@example.com')]);
  const shops = (await api<ShopSummary[]>(env, 'GET', '/shops', as(claire))).body;
  blackwood = shops.find((s) => s.name === 'Blackwood')?.id ?? '';
  const [found] = await env.ctx.db
    .select()
    .from(blocks)
    .where(and(eq(blocks.shopId, blackwood), lte(blocks.startsOn, today), gte(blocks.endsOn, today)));
  if (!found) throw new Error('no current Blackwood block');
  block = found;
});
afterAll(async () => {
  await env.close();
});

describe('spaces at a shop', () => {
  it('shows each space, who comes and goes, and who is waiting', async () => {
    const type = (
      await post<{ id: string }>('/agreement-types', { name: 'Shelf', priceCents: 4000, frequency: 'week' })
    ).body.id;
    const space = async (label: string) =>
      (await post<{ id: string }>(`/shops/${blackwood}/spaces`, { label })).body.id;
    const [held, free, booked, ending] = [
      await space('A1'),
      await space('A2'),
      await space('A3'),
      await space('A4'),
    ];
    expect(free).toBeTruthy();
    const business = async (name: string) => (await post<{ id: string }>('/businesses', { name })).body.id;
    const [stay, soon, going] = [
      await business('Stay Co'),
      await business('Soon Co'),
      await business('Going Co'),
    ];
    await post(`/businesses/${stay}/agreements`, {
      shopId: blackwood,
      spaceId: held,
      typeId: type,
      startsOn: block.startsOn,
    });
    const draft = (
      await post<{ id: string }>(`/businesses/${soon}/agreements`, {
        shopId: blackwood,
        spaceId: booked,
        typeId: type,
        startsOn: addDays(today, 1),
        status: 'draft',
      })
    ).body.id;
    await post(`/agreements/${draft}/request-signature`);
    const lastDay = addDays(block.endsOn, -3) > today ? addDays(block.endsOn, -3) : block.endsOn;
    await post(`/businesses/${going}/agreements`, {
      shopId: blackwood,
      spaceId: ending,
      typeId: type,
      startsOn: block.startsOn,
      endsOn: lastDay,
    });
    // Someone waiting for a space at Blackwood.
    await api(env, 'POST', '/applications', {
      body: {
        businessName: 'Patient Pottery',
        contactName: 'Pat Ient',
        email: 'pat@example.com',
        shopIds: [blackwood],
      },
    });
    const [app] = (await api<ApplicationDto[]>(env, 'GET', '/applications', as(claire))).body;
    expect((await post<ApplicationDto>(`/applications/${app?.id}/wait`)).body.status).toBe('waiting');
    expect((await post(`/applications/${app?.id}/wait`)).status).toBe(409);

    expect((await api(env, 'GET', `/shops/${blackwood}/space-board`, as(jane))).status).toBe(403);
    const board = (await api<SpaceBoardDto>(env, 'GET', `/shops/${blackwood}/space-board`, as(claire))).body;
    expect(board.block?.id).toBe(block.id);
    const state = (label: string) => board.spaces.find((s) => s.label === label);
    expect(state('A1')).toMatchObject({ state: 'held', holder: { business: { name: 'Stay Co' } } });
    expect(state('A2')).toMatchObject({ state: 'free', holder: null });
    expect(state('A3')).toMatchObject({ state: 'booked', next: { business: { name: 'Soon Co' } } });
    expect(state('A4')).toMatchObject({ state: 'leaving' });
    expect(board.bumpIn.map((m) => [m.business.name, m.signed])).toContainEqual(['Soon Co', false]);
    expect(board.bumpOut.map((m) => [m.business.name, m.endsOn])).toContainEqual(['Going Co', lastDay]);
    expect(board.waiting.map((w) => w.businessName)).toEqual(['Patient Pottery']);

    const csv = (await api<{ csv: string }>(env, 'GET', `/shops/${blackwood}/space-board/export`, as(claire)))
      .body.csv;
    expect(csv).toContain('Moving,Date,Business,Agreement,Space,Notes');
    expect(csv).toContain(`In,${addDays(today, 1)},Soon Co,Shelf,A3,Not signed yet`);
    expect(csv).toContain(`Out,${lastDay},Going Co,Shelf,A4,`);
  });

  it('keeps a floor plan per shop, with each space placed on it', async () => {
    const PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const upload = async (bytes: Buffer, name: string, type: string) => {
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(bytes)], { type }), name);
      const res = await fetch(`${env.baseUrl}/files`, {
        method: 'POST',
        headers: { authorization: `Bearer ${claire.accessToken}` },
        body: form,
      });
      return (await res.json()) as { id: string };
    };
    const pdf = await upload(Buffer.from('%PDF-1.4\n%%EOF\n'), 'plan.pdf', 'application/pdf');
    expect(
      (
        await api(env, 'PUT', `/shops/${blackwood}/floor-plan`, {
          ...as(claire),
          body: { attachmentId: pdf.id },
        })
      ).status,
    ).toBe(400);
    const picture = await upload(PNG, 'Blackwood floor.png', 'image/png');
    expect(
      (
        await api(env, 'PUT', `/shops/${blackwood}/floor-plan`, {
          ...as(jane),
          body: { attachmentId: picture.id },
        })
      ).status,
    ).toBe(403);
    const withPlan = await api<SpaceBoardDto>(env, 'PUT', `/shops/${blackwood}/floor-plan`, {
      ...as(claire),
      body: { attachmentId: picture.id },
    });
    expect(withPlan.body.plan?.fileName).toBe('Blackwood floor.png');

    const space = withPlan.body.spaces.find((s) => s.label === 'A1');
    if (!space) throw new Error('no A1');
    const place = (box: unknown) =>
      api(env, 'PUT', `/spaces/${space.id}/box`, { ...as(claire), body: { box } });
    expect((await place({ x: 9500, y: 0, w: 1000, h: 1000 })).status).toBe(400);
    expect((await place({ x: 1000, y: 2000, w: 1500, h: 800 })).status).toBe(200);
    const board = (await api<SpaceBoardDto>(env, 'GET', `/shops/${blackwood}/space-board`, as(claire))).body;
    expect(board.spaces.find((s) => s.id === space.id)?.box).toEqual({ x: 1000, y: 2000, w: 1500, h: 800 });
    expect((await place(null)).status).toBe(200);
    expect(
      (await api<SpaceBoardDto>(env, 'GET', `/shops/${blackwood}/space-board`, as(claire))).body.spaces.find(
        (s) => s.id === space.id,
      )?.box,
    ).toBeNull();
  });
});
