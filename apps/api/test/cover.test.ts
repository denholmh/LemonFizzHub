import {
  type AuthResponse,
  addDays,
  type CoverCandidateDto,
  type CoverListDto,
  type CoverRequestDto,
  type NotificationDto,
  type RosterDto,
  type ShiftDto,
  startOfWeek,
  todayIn,
} from '@lemonfizz/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { coverRequests } from '../src/db/schema';
import { coverDeadline, escalateOverdueCover } from '../src/rostering/cover';
import { api, signIn, startTestEnv, type TestEnv, waitFor } from './helpers';

// A week clear of the seeded roster.
const WEEK = addDays(startOfWeek(todayIn('Australia/Adelaide')), 21);

describe('cover deadlines', () => {
  it('is a day before the shift, or within the hour for one that is sooner', () => {
    const now = new Date('2027-01-04T00:00:00Z');
    expect(coverDeadline(new Date('2027-01-10T00:00:00Z'), now).toISOString()).toBe(
      '2027-01-09T00:00:00.000Z',
    );
    expect(coverDeadline(new Date('2027-01-04T05:00:00Z'), now).toISOString()).toBe(
      '2027-01-04T01:00:00.000Z',
    );
    expect(coverDeadline(new Date('2027-01-04T00:30:00Z'), now).toISOString()).toBe(
      '2027-01-04T00:30:00.000Z',
    );
  });
});

describe('unable to work this shift', () => {
  let env: TestEnv;
  let claire: AuthResponse;
  let jane: AuthResponse;
  let maya: AuthResponse;
  let jo: AuthResponse;
  let priya: AuthResponse;
  let tom: AuthResponse;
  let roster: RosterDto;
  const as = (who: AuthResponse) => ({ token: who.accessToken });

  /** A published Mount Barker shift for someone. */
  async function shiftFor(
    who: AuthResponse,
    date: string,
    start = '09:00',
    end = '13:00',
  ): Promise<ShiftDto> {
    const made = await api<ShiftDto>(env, 'POST', `/rosters/${roster.id}/shifts`, {
      ...as(claire),
      body: { date, start, end, assignee: { userId: who.user.id } },
    });
    expect(made.status).toBe(201);
    const published = await api(env, 'POST', `/rosters/${roster.id}/publish`, {
      ...as(claire),
      body: { from: date, to: date },
    });
    expect(published.status).toBe(200);
    return made.body;
  }
  const ask = (who: AuthResponse, shiftId: string, body: Record<string, unknown>) =>
    api<CoverRequestDto & { error?: string; message?: string }>(env, 'POST', `/shifts/${shiftId}/cover`, {
      ...as(who),
      body,
    });
  const act = (who: AuthResponse, id: string, action: string, body?: unknown) =>
    api<CoverRequestDto & { error?: string }>(env, 'POST', `/cover/${id}/${action}`, { ...as(who), body });
  const lists = async (who: AuthResponse) => (await api<CoverListDto>(env, 'GET', '/cover', as(who))).body;
  const shift = async (id: string) => {
    const range = `from=${WEEK}&to=${addDays(WEEK, 20)}`;
    const list = await api<ShiftDto[]>(env, 'GET', `/rosters/${roster.id}/shifts?${range}`, as(claire));
    return list.body.find((s) => s.id === id);
  };
  /**
   * Waits for a notification of this type (and matching, if given). Earlier tests may have sent the
   * same person one of the same type, and delivery is asynchronous, so match what's expected.
   */
  const notified = (who: AuthResponse, type: string, match?: RegExp) =>
    waitFor(async () =>
      (await api<NotificationDto[]>(env, 'GET', '/notifications', as(who))).body.find(
        (n) => n.type === type && (!match || match.test(`${n.title} ${n.body}`)),
      ),
    );

  beforeAll(async () => {
    env = await startTestEnv();
    const who = (name: string) => signIn(env, `${name}@example.com`);
    [claire, jane, maya, jo, priya, tom] = await Promise.all([
      who('claire'),
      who('jane'),
      who('maya'),
      who('jo'),
      who('priya'),
      who('tom'),
    ]);
    const rosters = (await api<RosterDto[]>(env, 'GET', '/rosters', as(claire))).body;
    roster = rosters.find((r) => r.name === 'Mount Barker') as RosterDto;
  });
  afterAll(async () => {
    await env.close();
  });

  it('is only for the person on a published, upcoming shift', async () => {
    // Maya can't work Mondays, or Tuesday afternoons, in the sample data.
    const mine = await shiftFor(maya, addDays(WEEK, 3));
    expect((await ask(jo, mine.id, { option: 'lfc' })).status).toBe(403);
    const draft = await api<ShiftDto>(env, 'POST', `/rosters/${roster.id}/shifts`, {
      ...as(claire),
      body: { date: addDays(WEEK, 3), start: '14:00', end: '17:00', assignee: { userId: maya.user.id } },
    });
    expect((await ask(maya, draft.body.id, { option: 'lfc' })).status).toBe(400);
    expect((await ask(maya, mine.id, { option: 'paid' })).status).toBe(400);
    expect((await ask(maya, mine.id, { option: 'replacement' })).status).toBe(400);
    expect((await ask(maya, mine.id, { option: 'replacement', targetUserId: maya.user.id })).status).toBe(
      400,
    );
  });

  it('hands a shift to someone the vendor arranged, credited to the vendor’s business', async () => {
    const x = await shiftFor(maya, addDays(WEEK, 2));
    const candidates = await api<CoverCandidateDto[]>(
      env,
      'GET',
      `/shifts/${x.id}/cover-candidates`,
      as(maya),
    );
    expect(candidates.body.some((c) => c.user.id === priya.user.id)).toBe(true);
    expect(candidates.body.some((c) => c.user.id === maya.user.id)).toBe(false);

    const asked = await ask(maya, x.id, {
      option: 'replacement',
      targetUserId: priya.user.id,
      note: 'Market day',
    });
    expect(asked.status).toBe(201);
    expect(asked.body.status).toBe('pending');
    expect(asked.body.target?.id).toBe(priya.user.id);
    expect((await ask(maya, x.id, { option: 'lfc' })).status).toBe(409);
    const note = await notified(priya, 'cover.requested');
    expect(note.title).toMatch(/asked you to cover/);
    expect((await lists(priya)).forMe.map((r) => r.id)).toContain(asked.body.id);

    // Only Priya can answer.
    expect((await act(jo, asked.body.id, 'accept')).status).toBe(403);
    const accepted = await act(priya, asked.body.id, 'accept');
    expect(accepted.status).toBe(200);
    expect(accepted.body.status).toBe('accepted');
    const now = await shift(x.id);
    expect(now?.assignee?.user.id).toBe(priya.user.id);
    expect(now?.assignee?.source).toBe('own_replacement');
    expect(now?.assignee?.business?.id).toBe(x.assignee?.business?.id);
    expect(now?.assignee?.acknowledgedAt).not.toBeNull();
    expect((await notified(maya, 'cover.accepted', /covering your shift/)).title).toMatch(
      /covering your shift/,
    );
    expect((await act(priya, asked.body.id, 'accept')).status).toBe(409);
  });

  it('leaves the shift with the vendor when the person says no, or they withdraw', async () => {
    const y = await shiftFor(jo, addDays(WEEK, 3));
    const asked = await ask(jo, y.id, { option: 'replacement', targetUserId: tom.user.id });
    const declined = await act(tom, asked.body.id, 'decline');
    expect(declined.body.status).toBe('declined');
    expect((await shift(y.id))?.assignee?.user.id).toBe(jo.user.id);
    expect((await notified(jo, 'cover.declined', /still yours/)).body).toMatch(/still yours/);

    const again = await ask(jo, y.id, { option: 'replacement', targetUserId: priya.user.id });
    expect(again.status).toBe(201);
    expect((await act(priya, again.body.id, 'withdraw')).status).toBe(403);
    expect((await act(jo, again.body.id, 'withdraw')).body.status).toBe('withdrawn');
    expect((await act(priya, again.body.id, 'accept')).status).toBe(409);
  });

  it('swaps two people’s shifts, each credited to the business that works it', async () => {
    const jos = await shiftFor(jo, addDays(WEEK, 4), '09:00', '13:00');
    const toms = await shiftFor(tom, addDays(WEEK, 5), '13:00', '17:00');
    const options = await api<ShiftDto[]>(env, 'GET', `/shifts/${jos.id}/swap-options`, as(jo));
    expect(options.body.map((s) => s.id)).toContain(toms.id);
    expect(options.body.map((s) => s.id)).not.toContain(jos.id);

    const asked = await ask(jo, jos.id, {
      option: 'swap',
      targetUserId: tom.user.id,
      targetShiftId: toms.id,
    });
    expect(asked.status).toBe(201);
    expect(asked.body.targetShift?.id).toBe(toms.id);
    expect((await notified(tom, 'cover.requested', /swap/)).title).toMatch(/swap/);
    const accepted = await act(tom, asked.body.id, 'accept');
    expect(accepted.status).toBe(200);
    const a = await shift(jos.id);
    const b = await shift(toms.id);
    expect(a?.assignee?.user.id).toBe(tom.user.id);
    expect(b?.assignee?.user.id).toBe(jo.user.id);
    expect(a?.assignee?.source).toBe('swap');
    expect(a?.assignee?.business?.id).toBe(toms.assignee?.business?.id);
    expect(b?.assignee?.business?.id).toBe(jos.assignee?.business?.id);
  });

  it('refuses a replacement who is already on at that time', async () => {
    const z = await shiftFor(maya, addDays(WEEK, 6), '10:00', '14:00');
    await shiftFor(tom, addDays(WEEK, 6), '12:00', '16:00');
    const res = await ask(maya, z.id, { option: 'replacement', targetUserId: tom.user.id });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('clash');
  });

  it('sends Lemon Fizz cover requests to the admins who manage the shop', async () => {
    const w = await shiftFor(priya, addDays(WEEK, 7));
    const asked = await ask(priya, w.id, { option: 'lfc', note: 'Funeral' });
    expect(asked.status).toBe(201);
    expect((await notified(claire, 'cover.requested', /needs Lemon Fizz cover/)).title).toMatch(
      /needs Lemon Fizz cover/,
    );
    expect((await lists(claire)).toManage.map((r) => r.id)).toContain(asked.body.id);
    // Jane manages Blackwood only.
    expect((await lists(jane)).toManage.map((r) => r.id)).not.toContain(asked.body.id);
    expect((await act(jane, asked.body.id, 'resolve', { userId: maya.user.id })).status).toBe(403);

    const resolved = await act(claire, asked.body.id, 'resolve', { userId: maya.user.id });
    expect(resolved.status).toBe(200);
    expect(resolved.body.status).toBe('resolved');
    expect(resolved.body.resolution).toMatch(/covers, arranged by Claire/);
    const now = await shift(w.id);
    expect(now?.assignee?.user.id).toBe(maya.user.id);
    expect(now?.assignee?.source).toBe('lfc_cover');
    expect(now?.assignee?.business?.id).toBe(w.assignee?.business?.id);
    expect((await notified(maya, 'cover.resolved', /covering a shift/)).title).toMatch(/covering a shift/);
  });

  it('advertises paid cover; the vendor picks an offer and the shift moves', async () => {
    const u = await shiftFor(jo, addDays(WEEK, 9));
    expect((await ask(jo, u.id, { option: 'paid' })).status).toBe(400);
    const asked = await ask(jo, u.id, { option: 'paid', offerCents: 4500, note: 'School concert' });
    expect(asked.status).toBe(201);
    expect(asked.body.offerCents).toBe(4500);
    // Eligible people hear about it and see it.
    expect((await notified(tom, 'cover.advertised', /will pay \$45 for cover/)).title).toMatch(
      /will pay \$45 for cover/,
    );
    expect((await lists(tom)).advertised.map((r) => r.id)).toContain(asked.body.id);
    expect((await lists(jo)).advertised.map((r) => r.id)).not.toContain(asked.body.id);

    expect((await act(jo, asked.body.id, 'offer')).status).toBe(400);
    const fromTom = await act(tom, asked.body.id, 'offer', { note: 'Happy to' });
    expect(fromTom.status).toBe(200);
    expect((await act(tom, asked.body.id, 'offer')).status).toBe(409);
    const fromPriya = await act(priya, asked.body.id, 'offer');
    expect(fromPriya.status).toBe(200);
    // Each sees only their own offer; Jo sees both.
    expect(fromPriya.body.offers.map((o) => o.user.id)).toEqual([priya.user.id]);
    const theirs = (await lists(jo)).mine.find((r) => r.id === asked.body.id);
    expect(theirs?.offers.map((o) => o.user.name).sort()).toEqual(['Priya Nair', 'Tom Riedel']);
    expect((await notified(jo, 'cover.offered', /can take your shift/)).title).toMatch(/can take your shift/);

    // Priya changes her mind.
    expect((await api(env, 'DELETE', `/cover/${asked.body.id}/offer`, as(priya))).status).toBe(204);
    const tomsOffer = theirs?.offers.find((o) => o.user.id === tom.user.id);
    const priyasOffer = theirs?.offers.find((o) => o.user.id === priya.user.id);
    expect((await act(jo, asked.body.id, 'choose', { offerId: priyasOffer?.id })).status).toBe(409);
    expect((await act(tom, asked.body.id, 'choose', { offerId: tomsOffer?.id })).status).toBe(403);

    const chosen = await act(jo, asked.body.id, 'choose', { offerId: tomsOffer?.id });
    expect(chosen.status).toBe(200);
    expect(chosen.body.status).toBe('accepted');
    expect(chosen.body.resolution).toBe('Tom Riedel is covering for $45');
    const now = await shift(u.id);
    expect(now?.assignee?.user.id).toBe(tom.user.id);
    expect(now?.assignee?.source).toBe('paid_cover');
    expect(now?.assignee?.business?.id).toBe(u.assignee?.business?.id);
    expect((await notified(tom, 'cover.accepted', /pay you \$45/)).body).toMatch(/pay you \$45/);
  });

  it('goes to the admins when nobody answers in time, and admins can close it', async () => {
    const v = await shiftFor(jo, addDays(WEEK, 8));
    const asked = await ask(jo, v.id, { option: 'replacement', targetUserId: tom.user.id });
    const later = new Date(new Date(asked.body.deadline).getTime() + 60_000);
    expect(await escalateOverdueCover(env.ctx, later)).toBe(1);
    const [row] = await env.ctx.db.select().from(coverRequests).where(eq(coverRequests.id, asked.body.id));
    expect(row?.status).toBe('escalated');
    expect((await notified(claire, 'cover.deadline', /Cover needed for Jo/)).title).toMatch(
      /Cover needed for Jo/,
    );
    expect((await lists(claire)).toManage.find((r) => r.id === asked.body.id)?.status).toBe('escalated');

    // Still open: Tom can still accept, or an admin can close it.
    const closed = await act(claire, asked.body.id, 'resolve', {
      userId: null,
      note: 'Jo can make it after all',
    });
    expect(closed.body.status).toBe('resolved');
    expect((await shift(v.id))?.assignee?.user.id).toBe(jo.user.id);
    expect((await lists(jo)).mine.find((r) => r.id === asked.body.id)?.resolution).toMatch(
      /Closed by Claire/,
    );
  });
});
