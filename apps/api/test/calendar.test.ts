import type { AuthResponse, CalendarFeedDto, CalendarFeedStateDto, ShiftDto } from '@lemonfizz/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { users } from '../src/db/schema';
import { escapeText, fold, shiftsCalendar, utcStamp } from '../src/rostering/ics';
import { api, signIn, startTestEnv, type TestEnv } from './helpers';

describe('calendar format', () => {
  it('escapes text values', () => {
    expect(escapeText('Fizz, Bar; back\\room\nline two')).toBe('Fizz\\, Bar\\; back\\\\room\\nline two');
  });

  it('folds long lines at 75 bytes without splitting characters', () => {
    const line = `DESCRIPTION:${'é'.repeat(80)}`;
    const folded = fold(line);
    const parts = folded.split('\r\n');
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(Buffer.byteLength(part, 'utf8')).toBeLessThanOrEqual(75);
    for (const part of parts.slice(1)) expect(part.startsWith(' ')).toBe(true);
    expect(parts.map((p, i) => (i === 0 ? p : p.slice(1))).join('')).toBe(line);
    expect(fold('SUMMARY:short')).toBe('SUMMARY:short');
  });

  it('writes times in UTC', () => {
    expect(utcStamp('2026-12-14T22:30:00.000Z')).toBe('20261214T223000Z');
  });

  it('writes one event per shift', () => {
    const shift = {
      id: 'abc',
      roster: { id: 'r', name: 'Blackwood' },
      shop: { id: 's', name: 'Blackwood' },
      timezone: 'Australia/Adelaide',
      startsAt: '2026-12-14T22:30:00.000Z',
      endsAt: '2026-12-15T02:30:00.000Z',
      date: '2026-12-15',
      start: '09:00',
      end: '13:00',
      minutes: 240,
      status: 'published',
      open: false,
      locked: false,
      notes: 'Bring the float, please',
      assignee: null,
    } satisfies ShiftDto;
    const ics = shiftsCalendar({
      name: 'Lemon Fizz shifts',
      shifts: [shift],
      shiftsUrl: 'https://hub.example/shifts',
      now: new Date('2026-12-10T00:00:00Z'),
    });
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(ics).toContain('UID:abc@lemonfizzhub');
    expect(ics).toContain('DTSTART:20261214T223000Z');
    expect(ics).toContain('DTEND:20261215T023000Z');
    expect(ics).toContain('SUMMARY:Shift at Blackwood');
    expect(ics).toContain('Bring the float\\, please');
  });
});

describe('calendar links', () => {
  let env: TestEnv;
  let lucy: AuthResponse;
  const as = (who: AuthResponse) => ({ token: who.accessToken });

  /** Fetches a feed the way a calendar app does: no sign-in. */
  async function fetchFeed(url: string) {
    const path = new URL(url).pathname;
    const res = await fetch(`${env.baseUrl}${path}`);
    return { status: res.status, type: res.headers.get('content-type'), text: await res.text() };
  }

  beforeAll(async () => {
    env = await startTestEnv();
    lucy = await signIn(env, 'lucy@example.com');
  });
  afterAll(async () => {
    await env.close();
  });

  it('needs sign-in to manage a link', async () => {
    expect((await api(env, 'GET', '/me/calendar-feed')).status).toBe(401);
    expect((await api(env, 'POST', '/me/calendar-feed')).status).toBe(401);
  });

  it("serves a person's published shifts to their calendar app", async () => {
    const none = await api<CalendarFeedStateDto>(env, 'GET', '/me/calendar-feed', as(lucy));
    expect(none.status).toBe(200);
    expect(none.body.feed).toBeNull();

    const made = await api<CalendarFeedDto>(env, 'POST', '/me/calendar-feed', as(lucy));
    expect(made.status).toBe(200);
    expect(made.body.url).toMatch(/\/calendar\/[A-Za-z0-9_-]{43}\.ics$/);
    expect(made.body.webcalUrl).toBe(made.body.url.replace(/^https?:/, 'webcal:'));
    expect(made.body.googleUrl).toContain(encodeURIComponent(made.body.webcalUrl));

    // The link can be shown again later.
    const shown = await api<CalendarFeedStateDto>(env, 'GET', '/me/calendar-feed', as(lucy));
    expect(shown.body.feed?.url).toBe(made.body.url);
    expect(shown.body.feed?.lastFetchedAt).toBeNull();

    const mine = await api<ShiftDto[]>(env, 'GET', '/me/shifts', as(lucy));
    const published = mine.body[0];
    expect(published).toBeTruthy();

    const feed = await fetchFeed(made.body.url);
    expect(feed.status).toBe(200);
    expect(feed.type).toContain('text/calendar');
    expect(feed.text).toContain('X-WR-CALNAME:Lemon Fizz shifts');
    expect(feed.text).toContain(`UID:${published?.id}@lemonfizzhub`);
    const events = feed.text.match(/BEGIN:VEVENT/g)?.length ?? 0;
    expect(events).toBeGreaterThan(0);

    const after = await api<CalendarFeedStateDto>(env, 'GET', '/me/calendar-feed', as(lucy));
    expect(after.body.feed?.lastFetchedAt).not.toBeNull();
  });

  it('stops the old link working when a new one is made, and when it is turned off', async () => {
    const first = (await api<CalendarFeedDto>(env, 'POST', '/me/calendar-feed', as(lucy))).body;
    const second = (await api<CalendarFeedDto>(env, 'POST', '/me/calendar-feed', as(lucy))).body;
    expect(second.url).not.toBe(first.url);
    expect((await fetchFeed(first.url)).status).toBe(404);
    expect((await fetchFeed(second.url)).status).toBe(200);

    expect((await api(env, 'DELETE', '/me/calendar-feed', as(lucy))).status).toBe(204);
    expect((await fetchFeed(second.url)).status).toBe(404);
    const state = await api<CalendarFeedStateDto>(env, 'GET', '/me/calendar-feed', as(lucy));
    expect(state.body.feed).toBeNull();
  });

  it("stops working for someone who's been disabled", async () => {
    const link = (await api<CalendarFeedDto>(env, 'POST', '/me/calendar-feed', as(lucy))).body;
    await env.ctx.db.update(users).set({ status: 'disabled' }).where(eq(users.id, lucy.user.id));
    try {
      expect((await fetchFeed(link.url)).status).toBe(404);
    } finally {
      await env.ctx.db.update(users).set({ status: 'active' }).where(eq(users.id, lucy.user.id));
    }
    expect((await fetchFeed(link.url)).status).toBe(200);
  });

  it('rejects made-up addresses', async () => {
    expect((await fetchFeed(`${env.baseUrl}/calendar/${'a'.repeat(43)}.ics`)).status).toBe(404);
    expect((await fetchFeed(`${env.baseUrl}/calendar/nope.ics`)).status).toBe(400);
  });
});
