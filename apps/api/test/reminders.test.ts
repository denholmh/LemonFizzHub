import {
  type AuthResponse,
  addDays,
  type MeDto,
  type NotificationDto,
  type RosterDto,
  type ShiftDto,
  startOfWeek,
  todayIn,
  zonedToUtc,
} from '@lemonfizz/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { shiftAssignments, shifts } from '../src/db/schema';
import { remindUpcomingShifts } from '../src/rostering/reminders';
import { api, signIn, startTestEnv, type TestEnv, waitFor } from './helpers';

const TZ = 'Australia/Adelaide';
// Well clear of the seeded shifts.
const DAY = addDays(startOfWeek(todayIn(TZ)), 70 + 2);

let env: TestEnv;
let claire: AuthResponse;
let maya: AuthResponse;
const as = (who: AuthResponse) => ({ token: who.accessToken });
const at = (date: string, time: string) => zonedToUtc(date, time, TZ);
const remind = (now: Date) => remindUpcomingShifts({ db: env.ctx.db, notifyQueue: env.ctx.notifyQueue }, now);

beforeAll(async () => {
  env = await startTestEnv();
  [claire, maya] = await Promise.all([signIn(env, 'claire@example.com'), signIn(env, 'maya@example.com')]);
});
afterAll(async () => {
  await env.close();
});

/** A published shift for Maya at Blackwood, told about long ago. */
async function mayasShift(date: string, start = '10:00', end = '14:00') {
  const rosters = (await api<RosterDto[]>(env, 'GET', '/rosters', as(claire))).body;
  const blackwood = rosters.find((r) => r.name === 'Blackwood')?.id;
  const made = await api<ShiftDto>(env, 'POST', `/rosters/${blackwood}/shifts`, {
    ...as(claire),
    body: { date, start, end, assignee: { userId: maya.user.id, override: true } },
  });
  expect(made.status).toBe(201);
  await api(env, 'POST', `/rosters/${blackwood}/publish`, { ...as(claire), body: { from: date, to: date } });
  const longAgo = new Date(at(date, '09:00').getTime() - 7 * 24 * 60 * 60 * 1000);
  await env.ctx.db.update(shifts).set({ publishedAt: longAgo }).where(eq(shifts.id, made.body.id));
  await env.ctx.db
    .update(shiftAssignments)
    .set({ createdAt: longAgo })
    .where(eq(shiftAssignments.shiftId, made.body.id));
  return made.body;
}

const reminders = async () =>
  (await api<NotificationDto[]>(env, 'GET', '/notifications', as(maya))).body.filter(
    (n) => n.type === 'shift.reminder',
  );

describe('shift reminders', () => {
  it('reminds the person on a shift from 5pm the day before, once', async () => {
    const shift = await mayasShift(DAY);
    const before = (await reminders()).length;
    const eve = addDays(DAY, -1);
    expect(await remind(at(eve, '16:30'))).toBe(0);
    expect(await remind(at(eve, '17:05'))).toBe(1);
    const note = await waitFor(async () => (await reminders()).length > before && (await reminders())[0]);
    expect(note.title).toBe('Shift tomorrow');
    expect(note.body).toBe('10am–2pm at Blackwood. Please confirm it in My shifts.');
    expect(note.data.shiftId).toBe(shift.id);
    // Once only.
    expect(await remind(at(eve, '17:10'))).toBe(0);
    expect(await remind(at(DAY, '08:00'))).toBe(0);
  });

  it('reminds again when the shift moves', async () => {
    const date = addDays(DAY, 1);
    const shift = await mayasShift(date);
    expect(await remind(at(addDays(date, -1), '18:00'))).toBe(1);
    const moved = await api<ShiftDto>(env, 'PATCH', `/shifts/${shift.id}`, {
      ...as(claire),
      body: { start: '11:00', end: '15:00' },
    });
    expect(moved.status).toBe(200);
    expect(await remind(at(addDays(date, -1), '19:00'))).toBe(1);
  });

  it("skips people who've just been told, and people who turned reminders off", async () => {
    const date = addDays(DAY, 2);
    const shift = await mayasShift(date);
    // Published an hour before the reminder would go: they've just heard.
    await env.ctx.db
      .update(shifts)
      .set({ publishedAt: at(addDays(date, -1), '16:30') })
      .where(eq(shifts.id, shift.id));
    expect(await remind(at(addDays(date, -1), '17:30'))).toBe(0);
    // ...and isn't reminded later either.
    expect(await remind(at(date, '07:00'))).toBe(0);

    const off = await api<MeDto>(env, 'PATCH', '/me', { ...as(maya), body: { shiftReminders: false } });
    expect(off.body.shiftReminders).toBe(false);
    const later = addDays(DAY, 3);
    await mayasShift(later);
    expect(await remind(at(addDays(later, -1), '17:30'))).toBe(0);
    const on = await api<MeDto>(env, 'PATCH', '/me', { ...as(maya), body: { shiftReminders: true } });
    expect(on.body.shiftReminders).toBe(true);
  });
});
