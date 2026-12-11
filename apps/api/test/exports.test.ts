import {
  type AuditPageDto,
  type AuthResponse,
  addDays,
  type RosterDto,
  type ShiftDto,
  todayIn,
} from '@lemonfizz/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, signIn, startTestEnv, type TestEnv } from './helpers';

type Csv = { fileName: string; csv: string };
let env: TestEnv;
let claire: AuthResponse;
let jane: AuthResponse;
let maya: AuthResponse;
const as = (who: AuthResponse) => ({ token: who.accessToken });

beforeAll(async () => {
  env = await startTestEnv();
  [claire, jane, maya] = await Promise.all([
    signIn(env, 'claire@example.com'),
    signIn(env, 'jane@example.com'),
    signIn(env, 'maya@example.com'),
  ]);
});
afterAll(async () => {
  await env.close();
});

describe('exports', () => {
  it("exports a roster's shifts for a date range, for admins who can see it", async () => {
    const rosters = (await api<RosterDto[]>(env, 'GET', '/rosters', as(claire))).body;
    const blackwood = rosters.find((r) => r.name === 'Blackwood')?.id;
    const mountBarker = rosters.find((r) => r.name === 'Mount Barker')?.id;
    const date = addDays(todayIn('Australia/Adelaide'), 40);
    const made = await api<ShiftDto>(env, 'POST', `/rosters/${blackwood}/shifts`, {
      ...as(claire),
      body: {
        date,
        start: '06:00',
        end: '07:30',
        notes: 'Set up, "early" start',
        assignee: { userId: maya.user.id, override: true },
      },
    });
    expect(made.status).toBe(201);

    const res = await api<Csv>(env, 'GET', `/rosters/${blackwood}/export?from=${date}&to=${date}`, as(jane));
    expect(res.status).toBe(200);
    expect(res.body.fileName).toBe(`roster-blackwood-${date}-to-${date}.csv`);
    const lines = res.body.csv.replace(/^﻿/, '').split(/\r?\n/);
    expect(lines[0]).toBe(
      'Date,Day,Start,End,Hours,Roster,Shop,Person,Business,Status,Confirmed,Hours count at,How,Notes',
    );
    const row = lines.find((l) => l.includes('06:00'));
    expect(row).toContain(`${date},`);
    expect(row).toContain('1.5,Blackwood,Blackwood,Maya Thompson,Wattle & Clay,Draft');
    expect(row).toContain('"Set up, ""early"" start"');

    // Jane can't see Mount Barker's roster; vendors can't export at all; three months at most.
    expect(
      (await api(env, 'GET', `/rosters/${mountBarker}/export?from=${date}&to=${date}`, as(jane))).status,
    ).toBe(403);
    expect(
      (await api(env, 'GET', `/rosters/${blackwood}/export?from=${date}&to=${date}`, as(maya))).status,
    ).toBe(403);
    expect(
      (
        await api(
          env,
          'GET',
          `/rosters/${blackwood}/export?from=${date}&to=${addDays(date, 120)}`,
          as(claire),
        )
      ).status,
    ).toBe(400);
  });

  it('exports the businesses an admin manages, one row per login, without confidential details', async () => {
    const res = await api<Csv>(env, 'GET', '/businesses/export', as(claire));
    expect(res.status).toBe(200);
    const csv = res.body.csv;
    expect(csv).toContain('Business,Craft,Status,Shops,Person,Main contact,Email,Mobile,Sign-in');
    expect(csv).toContain('Wattle & Clay,Ceramics,active');
    expect(csv).toContain('maya@example.com');
    expect(csv).not.toMatch(/Standard|Starter/); // plan tiers stay out
    expect((await api(env, 'GET', '/businesses/export', as(maya))).status).toBe(403);

    const log = (await api<AuditPageDto>(env, 'GET', '/admin/audit', as(claire))).body;
    const actions = log.events.map((e) => e.action);
    expect(actions).toContain('export.businesses');
    expect(actions).toContain('export.roster');
  });
});
