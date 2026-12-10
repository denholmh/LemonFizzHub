import type {
  AdminDto,
  AdminRoleDto,
  AuthResponse,
  BusinessDetailDto,
  BusinessSummaryDto,
  ConversationDto,
  DirectoryBusinessDto,
  MeDto,
  ShopSummary,
} from '@lemonfizz/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, signIn, startTestEnv, type TestEnv } from './helpers';

describe('business records', () => {
  let env: TestEnv;
  let claire: AuthResponse;
  let jane: AuthResponse;
  let maya: AuthResponse;
  let shops: ShopSummary[];
  let businesses: BusinessSummaryDto[];

  const as = (who: AuthResponse) => ({ token: who.accessToken });
  const shopId = (name: string) => shops.find((s) => s.name === name)?.id ?? '';
  const businessId = (name: string) => businesses.find((b) => b.name === name)?.id ?? '';
  const conversationsOf = async (who: AuthResponse) =>
    (await api<ConversationDto[]>(env, 'GET', '/conversations', as(who))).body;
  const inChat = async (who: AuthResponse, kind: 'location' | 'business', id: string) =>
    (await conversationsOf(who)).some((c) => c.kind === kind && (c.shopId === id || c.businessId === id));

  beforeAll(async () => {
    env = await startTestEnv();
    [claire, jane, maya] = await Promise.all([
      signIn(env, 'claire@example.com'),
      signIn(env, 'jane@example.com'),
      signIn(env, 'maya@example.com'),
    ]);
    shops = (await api<ShopSummary[]>(env, 'GET', '/shops', as(claire))).body;
    businesses = (await api<BusinessSummaryDto[]>(env, 'GET', '/businesses', as(claire))).body;
  });

  afterAll(async () => {
    await env?.close();
  });

  it('lists every business for the owner, and none for vendors', async () => {
    expect(businesses).toHaveLength(12);
    const wattle = businesses.find((b) => b.name === 'Wattle & Clay');
    expect(wattle?.shops.map((s) => s.name)).toEqual(['Blackwood', 'Mount Barker']);
    expect(wattle?.people[0]).toMatchObject({ name: 'Maya Thompson', role: 'primary' });
    expect((await api(env, 'GET', '/businesses', as(maya))).status).toBe(403);
    expect((await api(env, 'GET', `/businesses/${businessId('Wattle & Clay')}`, as(maya))).status).toBe(403);
  });

  it('creates a business with shops and a new login, who joins the right chats', async () => {
    const created = await api<BusinessDetailDto>(env, 'POST', '/businesses', {
      ...as(claire),
      body: {
        name: 'Gumnut Gallery',
        craft: 'Botanical prints',
        shopIds: [shopId('Blackwood')],
        planTier: 'Starter',
        privateNotes: 'Referred by Elise',
      },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      name: 'Gumnut Gallery',
      status: 'active',
      shops: [{ name: 'Blackwood' }],
      confidential: { planTier: 'Starter', privateNotes: 'Referred by Elise' },
      can: { edit: true, editConfidential: true, delete: true },
    });
    const id = created.body.id;

    const twin = await api<{ message: string }>(env, 'POST', '/businesses', {
      ...as(claire),
      body: { name: ' gumnut gallery ', shopIds: [shopId('Blackwood')] },
    });
    expect(twin.status).toBe(409);
    const rename = await api(env, 'PATCH', `/businesses/${id}`, {
      ...as(claire),
      body: { name: 'Wattle & Clay' },
    });
    expect(rename.status).toBe(409);
    expect(
      (await api(env, 'PATCH', `/businesses/${id}`, { ...as(claire), body: { name: 'Gumnut Gallery' } }))
        .status,
    ).toBe(200);

    const noName = await api(env, 'POST', `/businesses/${id}/people`, {
      ...as(claire),
      body: { email: 'gum@example.com' },
    });
    expect(noName.status).toBe(400);

    const before = env.mailer.sent.length;
    const added = await api<BusinessDetailDto>(env, 'POST', `/businesses/${id}/people`, {
      ...as(claire),
      body: { email: 'Gum@Example.com', name: 'Gemma Nut', phone: '0400 111 222', role: 'primary' },
    });
    expect(added.status).toBe(201);
    expect(added.body.people).toEqual([
      expect.objectContaining({
        name: 'Gemma Nut',
        email: 'gum@example.com',
        role: 'primary',
        status: 'invited',
      }),
    ]);
    expect(env.mailer.sent.length).toBe(before + 1);
    expect(env.mailer.lastTo('gum@example.com')).toBeDefined();

    const gemma = await signIn(env, 'gum@example.com');
    const me = (await api<MeDto>(env, 'GET', '/me', as(gemma))).body;
    expect(me.businesses.map((b) => b.name)).toEqual(['Gumnut Gallery']);
    expect(me.shops.map((s) => s.name)).toEqual(['Blackwood']);
    expect(await inChat(gemma, 'location', shopId('Blackwood'))).toBe(true);
    expect(await inChat(gemma, 'business', id)).toBe(true);
    expect(await inChat(gemma, 'location', shopId('Mount Barker'))).toBe(false);

    // Moving shops moves chats.
    const moved = await api<BusinessDetailDto>(env, 'PUT', `/businesses/${id}/shops`, {
      ...as(claire),
      body: { shopIds: [shopId('Mount Barker')] },
    });
    expect(moved.body.shops.map((s) => s.name)).toEqual(['Mount Barker']);
    expect(await inChat(gemma, 'location', shopId('Mount Barker'))).toBe(true);
    expect(await inChat(gemma, 'location', shopId('Blackwood'))).toBe(false);
    expect(await inChat(gemma, 'business', id)).toBe(true);

    // Existing logins are linked, not duplicated, and active ones aren't emailed.
    const mailBefore = env.mailer.sent.length;
    const linked = await api<BusinessDetailDto>(env, 'POST', `/businesses/${id}/people`, {
      ...as(claire),
      body: { email: 'maya@example.com', role: 'member', sendInvite: true },
    });
    expect(linked.status).toBe(201);
    const mayaRow = linked.body.people.find((p) => p.name === 'Maya Thompson');
    expect(mayaRow).toMatchObject({ role: 'member', status: 'active', isAdmin: false });
    expect(mayaRow?.otherBusinesses.map((b) => b.name)).toEqual(['Wattle & Clay']);
    expect(env.mailer.sent.length).toBe(mailBefore);
    const again = await api(env, 'POST', `/businesses/${id}/people`, {
      ...as(claire),
      body: { email: 'maya@example.com' },
    });
    expect(again.status).toBe(409);

    const promoted = await api<BusinessDetailDto>(env, 'PATCH', `/businesses/${id}/people/${mayaRow?.id}`, {
      ...as(claire),
      body: { role: 'primary' },
    });
    expect(promoted.body.people.filter((p) => p.role === 'primary')).toHaveLength(2);

    const removed = await api<BusinessDetailDto>(
      env,
      'DELETE',
      `/businesses/${id}/people/${mayaRow?.id}`,
      as(claire),
    );
    expect(removed.body.people.map((p) => p.name)).toEqual(['Gemma Nut']);
    expect(await inChat(maya, 'business', id)).toBe(false);
    expect(await inChat(maya, 'business', businessId('Wattle & Clay'))).toBe(true);

    // No history yet, so it can be deleted outright, chat and all.
    expect((await api(env, 'DELETE', `/businesses/${id}`, as(claire))).status).toBe(204);
    expect((await api(env, 'GET', `/businesses/${id}`, as(claire))).status).toBe(404);
    expect(await inChat(gemma, 'business', id)).toBe(false);
  });

  it('keeps businesses with history: pause or mark former instead of deleting', async () => {
    const id = businessId('Wattle & Clay');
    const detail = (await api<BusinessDetailDto>(env, 'GET', `/businesses/${id}`, as(claire))).body;
    expect(detail.totalShifts).toBeGreaterThan(0);
    expect(detail.can.delete).toBe(false);
    expect(detail.hours.map((h) => h.shop.name)).toEqual(['Blackwood', 'Mount Barker']);
    const refused = await api<{ message: string }>(env, 'DELETE', `/businesses/${id}`, as(claire));
    expect(refused.status).toBe(409);
    expect(refused.body.message).toMatch(/Mark it as Former/);

    await api(env, 'PATCH', `/businesses/${id}`, { ...as(claire), body: { status: 'inactive' } });
    expect(await inChat(maya, 'business', id)).toBe(false);
    expect(await inChat(maya, 'location', shopId('Blackwood'))).toBe(false);
    let directory = (await api<DirectoryBusinessDto[]>(env, 'GET', '/directory', as(jane))).body;
    expect(directory.some((b) => b.id === id)).toBe(true);

    await api(env, 'PATCH', `/businesses/${id}`, { ...as(claire), body: { status: 'former' } });
    directory = (await api<DirectoryBusinessDto[]>(env, 'GET', '/directory', as(jane))).body;
    expect(directory.some((b) => b.id === id)).toBe(false);
    const readd = await api<{ message: string }>(env, 'POST', '/businesses', {
      ...as(claire),
      body: { name: 'Wattle & Clay', shopIds: [shopId('Blackwood')] },
    });
    expect(readd.status).toBe(409);
    expect(readd.body.message).toMatch(/former business/);

    const back = await api<BusinessDetailDto>(env, 'PATCH', `/businesses/${id}`, {
      ...as(claire),
      body: { status: 'active', craft: 'Ceramics & glazes' },
    });
    expect(back.body).toMatchObject({ status: 'active', craft: 'Ceramics & glazes' });
    expect(await inChat(maya, 'business', id)).toBe(true);
    expect(await inChat(maya, 'location', shopId('Blackwood'))).toBe(true);
  });

  it('limits an admin to businesses at their shops, without confidential details', async () => {
    // Give Jane "Vendor records" at Blackwood on top of what she has.
    const role = await api<AdminRoleDto>(env, 'POST', '/admin/roles', {
      ...as(claire),
      body: { name: 'Vendor records', description: null, permissions: ['people.manage'] },
    });
    const admins = (await api<AdminDto[]>(env, 'GET', '/admin/admins', as(claire))).body;
    const janeNow = admins.find((a) => a.user.name === 'Jane');
    await api(env, 'PUT', `/admin/admins/${janeNow?.user.id}`, {
      ...as(claire),
      body: {
        assignments: [...(janeNow?.assignments ?? []), { roleId: role.body.id, shopId: shopId('Blackwood') }],
      },
    });
    jane = await signIn(env, 'jane@example.com');

    const list = (await api<BusinessSummaryDto[]>(env, 'GET', '/businesses', as(jane))).body;
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((b) => b.shops.some((s) => s.name === 'Blackwood'))).toBe(true);
    expect((await api(env, 'GET', `/businesses/${businessId('Hills Honey Co')}`, as(jane))).status).toBe(403);

    const wattle = await api<BusinessDetailDto>(
      env,
      'GET',
      `/businesses/${businessId('Wattle & Clay')}`,
      as(jane),
    );
    expect(wattle.status).toBe(200);
    expect(wattle.body.confidential).toBeUndefined();
    expect(wattle.body.can.editConfidential).toBe(false);
    expect(wattle.body.editableShopIds).toEqual([shopId('Blackwood')]);
    const secret = await api(env, 'PATCH', `/businesses/${businessId('Wattle & Clay')}`, {
      ...as(jane),
      body: { privateNotes: 'peek' },
    });
    expect(secret.status).toBe(403);

    // Unlinking her only shop would lock her out, and other shops' links are left alone.
    const lockout = await api(env, 'PUT', `/businesses/${businessId('Wattle & Clay')}/shops`, {
      ...as(jane),
      body: { shopIds: [] },
    });
    expect(lockout.status).toBe(400);
    const outside = await api(env, 'POST', '/businesses', {
      ...as(jane),
      body: { name: 'Elsewhere', shopIds: [shopId('Mount Barker')] },
    });
    expect(outside.status).toBe(400);
    const nowhere = await api(env, 'POST', '/businesses', { ...as(jane), body: { name: 'Nowhere' } });
    expect(nowhere.status).toBe(400);

    const mine = await api<BusinessDetailDto>(env, 'POST', '/businesses', {
      ...as(jane),
      body: { name: 'Blackwood Bakes', shopIds: [shopId('Blackwood')] },
    });
    expect(mine.status).toBe(201);
    const both = await api<BusinessDetailDto>(
      env,
      'PUT',
      `/businesses/${businessId('Driftline Studio')}/shops`,
      {
        ...as(jane),
        body: { shopIds: [shopId('Blackwood')] },
      },
    );
    // Christies Beach is outside her shops, so it stays.
    expect(both.body.shops.map((s) => s.name)).toEqual(['Blackwood', 'Christies Beach']);
  });

  it('edits vendor logins, turns sign-in off and on, and leaves admins alone', async () => {
    const wattle = (
      await api<BusinessDetailDto>(env, 'GET', `/businesses/${businessId('Wattle & Clay')}`, as(claire))
    ).body;
    const mayaId = wattle.people[0]?.id ?? '';

    const taken = await api(env, 'PATCH', `/vendor-logins/${mayaId}`, {
      ...as(claire),
      body: { email: 'jo@example.com' },
    });
    expect(taken.status).toBe(409);
    const renamed = await api(env, 'PATCH', `/vendor-logins/${mayaId}`, {
      ...as(claire),
      body: { name: 'Maya T. Thompson', phone: '0400 222 333' },
    });
    expect(renamed.status).toBe(204);

    const off = await api(env, 'PATCH', `/vendor-logins/${mayaId}`, {
      ...as(claire),
      body: { canSignIn: false },
    });
    expect(off.status).toBe(204);
    expect((await api(env, 'GET', '/me', as(maya))).status).toBe(401);
    const refresh = await api(env, 'POST', '/auth/refresh', { body: { refreshToken: maya.refreshToken } });
    expect(refresh.status).toBe(401);
    const before = env.mailer.sent.length;
    await api(env, 'POST', '/auth/magic-link', { body: { email: 'maya@example.com' } });
    expect(env.mailer.sent.length).toBe(before);
    expect((await api(env, 'POST', `/vendor-logins/${mayaId}/invite`, as(claire))).status).toBe(409);
    const later = (
      await api<BusinessDetailDto>(env, 'GET', `/businesses/${businessId('Wattle & Clay')}`, as(claire))
    ).body;
    expect(later.people[0]).toMatchObject({ name: 'Maya T. Thompson', status: 'disabled' });

    await api(env, 'PATCH', `/vendor-logins/${mayaId}`, { ...as(claire), body: { canSignIn: true } });
    maya = await signIn(env, 'maya@example.com');
    expect((await api<MeDto>(env, 'GET', '/me', as(maya))).body.name).toBe('Maya T. Thompson');
    expect((await api(env, 'POST', `/vendor-logins/${mayaId}/invite`, as(claire))).status).toBe(202);

    const janeId = (await api<MeDto>(env, 'GET', '/me', as(jane))).body.id;
    const admin = await api(env, 'PATCH', `/vendor-logins/${janeId}`, { ...as(claire), body: { name: 'J' } });
    expect(admin.status).toBe(403);
    // Jane manages Blackwood only: Jo (Mount Barker only) is out of reach.
    const jo = (
      await api<BusinessDetailDto>(env, 'GET', `/businesses/${businessId('Hills Honey Co')}`, as(claire))
    ).body.people[0];
    expect(
      (await api(env, 'PATCH', `/vendor-logins/${jo?.id}`, { ...as(jane), body: { name: 'X' } })).status,
    ).toBe(403);
  });
});
