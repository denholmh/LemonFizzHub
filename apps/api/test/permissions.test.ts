import type {
  AdminDto,
  AdminPersonDto,
  AdminRoleDto,
  AuthResponse,
  ConversationDto,
  DirectoryBusinessDto,
  PersonSummaryDto,
  ShopSummary,
} from '@lemonfizz/shared';
import { hasPermission } from '@lemonfizz/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeEffectivePermissions } from '../src/access/actor';
import { api, signIn, startTestEnv, type TestEnv } from './helpers';

describe('computeEffectivePermissions', () => {
  it('scopes shop-limited assignments and widens unscoped permissions', () => {
    const eff = computeEffectivePermissions([
      { shopId: 'shop-a', permissions: ['roster.manage', 'knowledge.manage'] },
      { shopId: 'shop-b', permissions: ['roster.manage'] },
      { shopId: null, permissions: ['announcements.publish'] },
      { shopId: 'shop-a', permissions: ['not.a.permission'] },
    ]);
    expect(eff['roster.manage']).toEqual(['shop-a', 'shop-b']);
    expect(eff['knowledge.manage']).toBe('all');
    expect(eff['announcements.publish']).toBe('all');
    expect(Object.keys(eff)).not.toContain('not.a.permission');

    expect(hasPermission(eff, false, 'roster.manage', 'shop-a')).toBe(true);
    expect(hasPermission(eff, false, 'roster.manage', 'shop-c')).toBe(false);
    expect(hasPermission(eff, false, 'finance.view')).toBe(false);
    expect(hasPermission({}, true, 'finance.view', 'shop-c')).toBe(true);
  });
});

describe('admin roles and location-scoped access', () => {
  let env: TestEnv;
  let claire: AuthResponse;
  let jane: AuthResponse;
  let maya: AuthResponse;
  let shops: ShopSummary[];
  const shopId = (name: string) => shops.find((s) => s.name === name)?.id ?? '';

  beforeAll(async () => {
    env = await startTestEnv();
    claire = await signIn(env, 'claire@example.com');
    jane = await signIn(env, 'jane@example.com');
    maya = await signIn(env, 'maya@example.com');
    shops = (await api<ShopSummary[]>(env, 'GET', '/shops', { token: claire.accessToken })).body;
  });
  afterAll(async () => {
    await env.close();
  });

  it('shows contact details to everyone but confidential records only to permitted admins', async () => {
    const asVendor = await api<DirectoryBusinessDto[]>(env, 'GET', '/directory', { token: maya.accessToken });
    const jo = asVendor.body.find((b) => b.name === 'Hills Honey Co');
    expect(jo?.people[0]?.email).toBe('jo@example.com');
    expect(jo?.people[0]?.phone).toBeTruthy();
    expect(jo?.confidential).toBeUndefined();

    const asOwner = await api<DirectoryBusinessDto[]>(env, 'GET', '/directory', {
      token: claire.accessToken,
    });
    expect(asOwner.body.find((b) => b.name === 'Hills Honey Co')?.confidential?.planTier).toBe('Premium');

    // Jane coordinates rosters but has no confidential access.
    const asJane = await api<DirectoryBusinessDto[]>(env, 'GET', '/directory', { token: jane.accessToken });
    expect(asJane.body.every((b) => b.confidential === undefined)).toBe(true);
  });

  it('keeps admin management with the owner', async () => {
    expect((await api(env, 'GET', '/admin/roles', { token: jane.accessToken })).status).toBe(403);
    expect((await api(env, 'GET', '/admin/roles', { token: maya.accessToken })).status).toBe(403);
    const roles = await api<AdminRoleDto[]>(env, 'GET', '/admin/roles', { token: claire.accessToken });
    expect(roles.body.map((r) => r.name).sort()).toEqual(['Communications', 'Roster coordinator']);
  });

  it('lets the owner create a role and grant it at one shop only', async () => {
    const role = await api<AdminRoleDto>(env, 'POST', '/admin/roles', {
      token: claire.accessToken,
      body: {
        name: 'Vendor records',
        description: 'Agreements and private notes',
        permissions: ['people.view_confidential'],
      },
    });
    expect(role.status).toBe(201);

    const admins = await api<AdminDto[]>(env, 'GET', '/admin/admins', { token: claire.accessToken });
    const janeAdmin = admins.body.find((a) => a.user.email === 'jane@example.com');
    expect(janeAdmin).toBeDefined();

    const updated = await api<AdminDto>(env, 'PUT', `/admin/admins/${jane.user.id}`, {
      token: claire.accessToken,
      body: {
        assignments: [
          ...(janeAdmin?.assignments ?? []),
          { roleId: role.body.id, shopId: shopId('Christies Beach') },
        ],
      },
    });
    expect(updated.status).toBe(200);
    expect(updated.body.permissions['people.view_confidential']).toEqual([shopId('Christies Beach')]);

    const asJane = await api<DirectoryBusinessDto[]>(env, 'GET', '/directory', { token: jane.accessToken });
    const fudge = asJane.body.find((b) => b.name === 'Fleurieu Fudge'); // Christies Beach only
    const timber = asJane.body.find((b) => b.name === 'Stringybark Timber'); // Mount Barker only
    expect(fudge?.confidential?.planTier).toBe('Standard');
    expect(timber?.confidential).toBeUndefined();
  });

  it('stops admins editing themselves or escalating to admin management', async () => {
    const self = await api(env, 'PUT', `/admin/admins/${claire.user.id}`, {
      token: claire.accessToken,
      body: { assignments: [] },
    });
    expect(self.status).toBe(403);

    const manager = await api<AdminRoleDto>(env, 'POST', '/admin/roles', {
      token: claire.accessToken,
      body: { name: 'Deputy', permissions: ['admins.manage'] },
    });
    await api(env, 'PUT', `/admin/admins/${jane.user.id}`, {
      token: claire.accessToken,
      body: { assignments: [{ roleId: manager.body.id, shopId: null }] },
    });
    // Jane can now manage admins, but cannot hand out admin management herself.
    const escalate = await api(env, 'PUT', `/admin/admins/${maya.user.id}`, {
      token: jane.accessToken,
      body: { assignments: [{ roleId: manager.body.id, shopId: null }] },
    });
    expect(escalate.status).toBe(403);
  });

  it('re-syncs chat membership when admin access changes', async () => {
    const communications = (
      await api<AdminRoleDto[]>(env, 'GET', '/admin/roles', { token: claire.accessToken })
    ).body.find((r) => r.name === 'Communications');
    // Communications (chat.participate) at Blackwood only.
    await api(env, 'PUT', `/admin/admins/${jane.user.id}`, {
      token: claire.accessToken,
      body: { assignments: [{ roleId: communications?.id ?? '', shopId: shopId('Blackwood') }] },
    });
    const chats = (await api<ConversationDto[]>(env, 'GET', '/conversations', { token: jane.accessToken }))
      .body;
    const locations = chats.filter((c) => c.kind === 'location').map((c) => c.title);
    expect(locations).toEqual(['Blackwood']);
    // Business chats: only businesses trading at Blackwood.
    const businesses = chats.filter((c) => c.kind === 'business').map((c) => c.title);
    expect(businesses).toContain('Wattle & Clay');
    expect(businesses).not.toContain('Fleurieu Fudge');

    // Removing all access removes her from every derived chat.
    await api(env, 'PUT', `/admin/admins/${jane.user.id}`, {
      token: claire.accessToken,
      body: { assignments: [] },
    });
    const none = (await api<ConversationDto[]>(env, 'GET', '/conversations', { token: jane.accessToken }))
      .body;
    expect(none.filter((c) => c.kind === 'location' || c.kind === 'business')).toHaveLength(0);
  });

  it('lets the owner add staff and pick anyone as an admin, but not other people', async () => {
    const people = await api<AdminPersonDto[]>(env, 'GET', '/admin/people', { token: claire.accessToken });
    expect(people.status).toBe(200);
    expect(people.body.find((p) => p.email === 'maya@example.com')?.businesses.length).toBeGreaterThan(0);

    expect((await api(env, 'GET', '/admin/people', { token: maya.accessToken })).status).toBe(403);
    expect(
      (
        await api(env, 'POST', '/admin/people', {
          token: maya.accessToken,
          body: { name: 'X', email: 'x@example.com' },
        })
      ).status,
    ).toBe(403);

    const invited = await api<AdminPersonDto>(env, 'POST', '/admin/people', {
      token: claire.accessToken,
      body: { name: 'Robin Staff', email: 'Robin@Example.com' },
    });
    expect(invited.status).toBe(201);
    expect(invited.body).toMatchObject({ email: 'robin@example.com', status: 'invited', isAdmin: false });
    expect(env.mailer.lastTo('robin@example.com')?.text).toMatch(/code in the app: \d{6}/);

    const duplicate = await api(env, 'POST', '/admin/people', {
      token: claire.accessToken,
      body: { name: 'Robin again', email: 'robin@example.com' },
    });
    expect(duplicate.status).toBe(409);
  });

  it('lists people to message by name and label only', async () => {
    const res = await api<PersonSummaryDto[]>(env, 'GET', '/people', { token: maya.accessToken });
    expect(res.status).toBe(200);
    expect(res.body.some((p) => p.id === maya.user.id)).toBe(false);
    expect(res.body.find((p) => p.kind === 'owner')?.label).toBe('Owner');
    expect(Object.keys(res.body[0] ?? {})).toEqual(['id', 'name', 'kind', 'label']);
  });
});
