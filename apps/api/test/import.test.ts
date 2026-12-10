import {
  type AuditPageDto,
  type AuthResponse,
  guessMapping,
  type ImportResultDto,
  parseCsv,
  rowsFromSheet,
} from '@lemonfizz/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  businesses,
  businessMembers,
  businessShops,
  conversationMembers,
  conversations,
  shops,
  users,
} from '../src/db/schema';
import { api, signIn, startTestEnv, type TestEnv } from './helpers';

describe('reading a spreadsheet', () => {
  it('reads CSV with quotes, commas and new lines in cells, a byte-order mark and Windows line ends', () => {
    const text =
      '﻿Name,Email,Notes\r\n"Doe, Jane",jane@x.com,"Line one\nline two"\r\nBob,bob@x.com,"Says ""hi"""\r\n\r\n';
    expect(parseCsv(text)).toEqual([
      ['Name', 'Email', 'Notes'],
      ['Doe, Jane', 'jane@x.com', 'Line one\nline two'],
      ['Bob', 'bob@x.com', 'Says "hi"'],
    ]);
  });

  it('reads semicolon- and tab-separated sheets too', () => {
    expect(parseCsv('a;b;c\n1;2;3')).toEqual([
      ['a', 'b', 'c'],
      ['1', '2', '3'],
    ]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('guesses the columns of a Connecteam-style export', () => {
    const header = [
      'First name',
      'Last name',
      'Mobile phone',
      'Email',
      'Branch',
      'Department',
      'Employee ID',
    ];
    expect(guessMapping(header)).toEqual({
      name: null,
      firstName: 0,
      lastName: 1,
      email: 3,
      phone: 2,
      business: 5,
      shops: 4,
    });
    const rows = rowsFromSheet(
      [
        header,
        ['Ana', 'Lee', '0400 111 000', 'ana@example.com', 'Blackwood; Mount Barker', 'Fern & Fig', '7'],
      ],
      guessMapping(header),
    );
    expect(rows).toEqual([
      {
        line: 2,
        name: 'Ana Lee',
        email: 'ana@example.com',
        phone: '0400 111 000',
        business: 'Fern & Fig',
        shops: ['Blackwood', 'Mount Barker'],
      },
    ]);
  });
});

describe('importing people', () => {
  let env: TestEnv;
  let claire: AuthResponse;
  let jane: AuthResponse;

  beforeAll(async () => {
    env = await startTestEnv();
    claire = await signIn(env, 'claire@example.com');
    jane = await signIn(env, 'jane@example.com');
  });
  afterAll(async () => {
    await env.close();
  });

  const ROWS = [
    {
      line: 2,
      name: 'Ana Lee',
      email: 'Ana@Example.com',
      phone: '0400 111 000',
      business: 'Fern & Fig',
      shops: ['Blackwood', 'Mount Barker'],
    },
    {
      line: 3,
      name: 'Maya Thompson',
      email: 'maya@example.com',
      business: 'wattle & clay',
      shops: ['Blackwood'],
    },
    { line: 4, name: 'No Email', email: 'not-an-email', business: 'Fern & Fig' },
    { line: 5, name: 'Ana Again', email: 'ana@example.com', business: 'Fern & Fig' },
    { line: 6, name: 'Ben Cole', email: 'ben@example.com', business: 'Fern & Fig', shops: ['Gawler'] },
  ];

  const run = (auth: AuthResponse, dryRun: boolean, sendInvites = false) =>
    api<ImportResultDto & { message?: string }>(env, 'POST', '/import/people', {
      token: auth.accessToken,
      body: { rows: ROWS, dryRun, sendInvites },
    });

  it('needs people management at every shop', async () => {
    expect((await run(jane, true)).status).toBe(403);
  });

  it('says exactly what would happen, and changes nothing', async () => {
    const res = await run(claire, true);
    expect(res.status).toBe(200);
    expect(res.body.counts).toEqual({
      newLogins: 2,
      existingLogins: 1,
      newBusinesses: 1,
      shopLinks: 2,
      skipped: 2,
    });
    const byLine = new Map(res.body.rows.map((r) => [r.line, r]));
    expect(byLine.get(2)).toMatchObject({ login: 'new', businessStatus: 'new', email: 'ana@example.com' });
    expect(byLine.get(3)).toMatchObject({ login: 'existing', businessStatus: 'existing' });
    expect(byLine.get(4)?.problems[0]).toBe("“not-an-email” isn't an email address");
    expect(byLine.get(5)?.problems[0]).toBe('This email is on an earlier line too; only the first is used');
    expect(byLine.get(6)).toMatchObject({ login: 'new', problems: ['No shop called “Gawler”'] });
    const ana = await env.ctx.db.select().from(users).where(eq(users.email, 'ana@example.com'));
    expect(ana).toHaveLength(0);
  });

  it('makes the logins and business, links shops, keeps chats in step, and records it', async () => {
    const res = await run(claire, false, true);
    expect(res.status).toBe(200);
    expect(res.body.dryRun).toBe(false);

    const [ana] = await env.ctx.db.select().from(users).where(eq(users.email, 'ana@example.com'));
    expect(ana).toMatchObject({ name: 'Ana Lee', phone: '0400 111 000', status: 'invited' });
    const [fern] = await env.ctx.db.select().from(businesses).where(eq(businesses.name, 'Fern & Fig'));
    if (!ana || !fern) throw new Error('import did not create Ana or Fern & Fig');
    const members = await env.ctx.db
      .select()
      .from(businessMembers)
      .where(eq(businessMembers.businessId, fern.id));
    expect(members.map((m) => m.role).sort()).toEqual(['member', 'primary']);
    const links = await env.ctx.db
      .select({ name: shops.name })
      .from(businessShops)
      .innerJoin(shops, eq(shops.id, businessShops.shopId))
      .where(eq(businessShops.businessId, fern.id));
    expect(links.map((l) => l.name).sort()).toEqual(['Blackwood', 'Mount Barker']);

    // Ana is now in the Blackwood shop chat and her business's chat.
    const chats = await env.ctx.db
      .select({ kind: conversations.kind })
      .from(conversationMembers)
      .innerJoin(conversations, eq(conversations.id, conversationMembers.conversationId))
      .where(eq(conversationMembers.userId, ana.id));
    expect(chats.filter((c) => c.kind === 'location')).toHaveLength(2);
    expect(chats.some((c) => c.kind === 'business')).toBe(true);

    expect(env.mailer.lastTo('ana@example.com')).toBeDefined();
    const log = (
      await api<AuditPageDto>(env, 'GET', '/admin/audit?action=import.people', { token: claire.accessToken })
    ).body;
    expect(log.events[0]?.summary).toBe(
      'Imported 2 new logins and 1 new businesses from a spreadsheet (2 rows skipped)',
    );
  });

  it('does nothing new when the same sheet is imported again', async () => {
    const again = await run(claire, true);
    expect(again.body.counts).toMatchObject({ newLogins: 0, newBusinesses: 0, shopLinks: 0 });
    const [maya] = await env.ctx.db.select().from(users).where(eq(users.email, 'maya@example.com'));
    const wattleLinks = await env.ctx.db
      .select()
      .from(businessMembers)
      .where(and(eq(businessMembers.userId, maya?.id ?? '')));
    expect(wattleLinks).toHaveLength(1);
  });
});
