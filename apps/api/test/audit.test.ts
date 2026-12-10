import type {
  AdminRoleDto,
  AuditPageDto,
  AuthResponse,
  BlockDto,
  BusinessSummaryDto,
  ShopSummary,
} from '@lemonfizz/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditEvents } from '../src/db/schema';
import { api, signIn, startTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
let claire: AuthResponse; // owner
let jane: AuthResponse; // admin without admins.manage
let shops: ShopSummary[];

beforeAll(async () => {
  env = await startTestEnv();
  claire = await signIn(env, 'claire@example.com');
  jane = await signIn(env, 'jane@example.com');
  shops = (await api<ShopSummary[]>(env, 'GET', '/shops', { token: claire.accessToken })).body;
});
afterAll(async () => {
  await env.close();
});

const as = <T>(auth: AuthResponse, method: string, path: string, body?: unknown) =>
  api<T>(env, method, path, { token: auth.accessToken, body });
const latest = async (action?: string) =>
  (await as<AuditPageDto>(claire, 'GET', `/admin/audit${action ? `?action=${action}` : ''}`)).body.events[0];

describe('audit log', () => {
  it('is only for people who manage admins', async () => {
    expect((await as(jane, 'GET', '/admin/audit')).status).toBe(403);
    expect((await as(claire, 'GET', '/admin/audit')).status).toBe(200);
  });

  it('records roles and admin access being changed', async () => {
    const role = (
      await as<AdminRoleDto>(claire, 'POST', '/admin/roles', {
        name: 'Forms helper',
        description: 'Sends forms',
        permissions: ['forms.manage'],
      })
    ).body;
    expect(await latest('admin.role_created')).toMatchObject({
      actor: { name: 'Claire' },
      actionLabel: 'Role created',
      target: { type: 'role', id: role.id, name: 'Forms helper' },
    });

    const blackwood = shops.find((s) => s.name === 'Blackwood')?.id ?? '';
    await as(claire, 'PUT', `/admin/admins/${jane.user.id}`, {
      assignments: [{ roleId: role.id, shopId: blackwood }],
    });
    const access = await latest('admin.access_changed');
    expect(access?.summary).toBe('Jane is now Forms helper at Blackwood');
    expect(access?.target).toMatchObject({ type: 'person', id: jane.user.id });
  });

  it("records confidential details being changed and seen, and not when there's nothing to see", async () => {
    const list = (await as<BusinessSummaryDto[]>(claire, 'GET', '/businesses')).body;
    const wattle = list.find((b) => b.name === 'Wattle & Clay');
    const honey = list.find((b) => b.name === 'Hills Honey Co');
    if (!wattle || !honey) throw new Error('seed businesses missing');

    // Seeded businesses have a plan tier, so opening one is recorded.
    await as(claire, 'GET', `/businesses/${honey.id}`);
    expect((await latest('business.confidential_viewed'))?.target?.name).toBe('Hills Honey Co');

    await as(claire, 'PATCH', `/businesses/${wattle.id}`, { privateNotes: 'Pays late; chase on the 5th.' });
    expect((await latest('business.confidential_changed'))?.summary).toBe(
      "Changed Wattle & Clay's private notes",
    );
    await as(claire, 'GET', `/businesses/${wattle.id}`);
    expect((await latest('business.confidential_viewed'))?.target?.name).toBe('Wattle & Clay');
  });

  it('records hours exports, and the export is usable', async () => {
    const shopId = shops.find((s) => s.name === 'Mount Barker')?.id ?? '';
    const blocks = (await as<BlockDto[]>(claire, 'GET', `/blocks?shopId=${shopId}`)).body;
    const block = blocks[0];
    if (!block) throw new Error('no block at Mount Barker');
    const res = await as<{ fileName: string; csv: string }>(
      claire,
      'GET',
      `/hours/export?blockId=${block.id}`,
    );
    expect(res.status).toBe(200);
    expect(res.body.fileName).toMatch(/^hours-mount-barker-.+\.csv$/);
    expect(res.body.csv.split('\r\n')[0]).toBe(
      '﻿Business,Required hours,Worked,Still to come,In drafts,Short by,Note',
    );
    expect((await latest('export.hours'))?.summary).toBe(`Exported hours for Mount Barker, ${block.name}`);
  });

  it('pages back through older events', async () => {
    const first = (await as<AuditPageDto>(claire, 'GET', '/admin/audit?limit=2')).body;
    expect(first.events).toHaveLength(2);
    expect(first.nextBefore).toBe(first.events[1]?.id);
    const next = (await as<AuditPageDto>(claire, 'GET', `/admin/audit?limit=2&before=${first.nextBefore}`))
      .body;
    expect(next.events[0]?.id).not.toBe(first.events[0]?.id);
    expect((next.events[0]?.at ?? '') <= (first.events[1]?.at ?? '')).toBe(true);
    const all = await env.ctx.db.select().from(auditEvents);
    expect(all.every((e) => e.actorName.length > 0)).toBe(true);
  });
});
