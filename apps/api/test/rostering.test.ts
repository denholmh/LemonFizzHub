import {
  type ApiErrorBody,
  type AuthResponse,
  type AvailabilityDto,
  addDays,
  type BlockDto,
  type CandidateDto,
  type FillResultDto,
  type HoursReportDto,
  type LocationDto,
  type MyHoursDto,
  type NotificationDto,
  type OpenShiftDto,
  type PublishResultDto,
  type RemoveLocationResultDto,
  type RosterDto,
  type ShiftDto,
  type ShopSummary,
  startOfWeek,
  todayIn,
} from '@lemonfizz/shared';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pgCode } from '../src/rostering/common';
import { api, signIn, startTestEnv, type TestEnv, waitFor } from './helpers';

/**
 * Weeks well clear of the seeded roster (this week published, next week draft), still inside the
 * seeded eight-week block, so each scenario starts from an empty week of its own.
 */
const week = (n: number) => addDays(startOfWeek(todayIn('Australia/Adelaide')), n * 7);
const CLASH_WEEK = week(3);
const PUBLISH_WEEK = week(4);
const FILL_WEEK = week(5);
const monday = (w: string) => w;
const thursday = (w: string) => addDays(w, 3);

describe('rostering', () => {
  let env: TestEnv;
  let claire: AuthResponse;
  let jane: AuthResponse;
  let maya: AuthResponse;
  let jo: AuthResponse;
  let bec: AuthResponse;
  let lucy: AuthResponse;
  let priya: AuthResponse;
  let shops: ShopSummary[];
  let rosters: RosterDto[];

  const shopId = (name: string) => shops.find((s) => s.name === name)?.id ?? '';
  const rosterId = (name: string) => rosters.find((r) => r.name === name)?.id ?? '';
  const as = (who: AuthResponse) => ({ token: who.accessToken });

  async function blockAt(shop: string): Promise<BlockDto> {
    const res = await api<BlockDto[]>(env, 'GET', `/blocks?shopId=${shopId(shop)}`, as(claire));
    const block = res.body[0];
    if (!block) throw new Error(`no block at ${shop}`);
    return block;
  }

  async function hoursOf(shop: string, business: string) {
    const block = await blockAt(shop);
    const res = await api<HoursReportDto>(env, 'GET', `/hours?blockId=${block.id}`, as(claire));
    const row = res.body.rows.find((r) => r.business.name === business);
    if (!row) throw new Error(`${business} has no hours row at ${shop}`);
    return row;
  }

  async function createShift(
    who: AuthResponse,
    roster: string,
    body: Record<string, unknown>,
  ): Promise<{ status: number; body: ShiftDto & ApiErrorBody }> {
    return api(env, 'POST', `/rosters/${rosterId(roster)}/shifts`, { ...as(who), body });
  }

  beforeAll(async () => {
    env = await startTestEnv();
    const who = (name: string) => signIn(env, `${name}@example.com`);
    [claire, jane, maya, jo, bec, lucy, priya] = await Promise.all([
      who('claire'),
      who('jane'),
      who('maya'),
      who('jo'),
      who('bec'),
      who('lucy'),
      who('priya'),
    ]);
    shops = (await api<ShopSummary[]>(env, 'GET', '/shops', as(claire))).body;
    rosters = (await api<RosterDto[]>(env, 'GET', '/rosters', as(claire))).body;
  });
  afterAll(async () => {
    await env.close();
  });

  describe('roster visibility', () => {
    it('shows each person only the rosters they work on or manage', async () => {
      expect(rosters.map((r) => r.name).sort()).toEqual([
        'Blackwood',
        'Christies Beach',
        'Mount Barker',
        'Workshops & events',
      ]);
      const workshops = rosters.find((r) => r.name === 'Workshops & events');
      expect(workshops?.access?.map((a) => a.label)).toEqual(['Workshop hosts']);

      // Maya trades at Mount Barker and Blackwood and is a workshop host.
      const asMaya = (await api<RosterDto[]>(env, 'GET', '/rosters', as(maya))).body;
      expect(asMaya.map((r) => r.name).sort()).toEqual(['Blackwood', 'Mount Barker', 'Workshops & events']);
      expect(asMaya.every((r) => r.canClaim && !r.canManage && r.access === undefined)).toBe(true);

      // Jo trades only at Mount Barker and isn't a host.
      const asJo = (await api<RosterDto[]>(env, 'GET', '/rosters', as(jo))).body;
      expect(asJo.map((r) => r.name)).toEqual(['Mount Barker']);

      // Jane coordinates Blackwood only.
      const asJane = (await api<RosterDto[]>(env, 'GET', '/rosters', as(jane))).body;
      expect(asJane.map((r) => [r.name, r.canManage])).toEqual([['Blackwood', true]]);
      const peek = await api(
        env,
        'GET',
        `/rosters/${rosterId('Mount Barker')}/shifts?from=${CLASH_WEEK}&to=${addDays(CLASH_WEEK, 6)}`,
        as(jane),
      );
      expect(peek.status).toBe(403);
    });

    it('keeps vendors off the admin views', async () => {
      const range = `from=${CLASH_WEEK}&to=${addDays(CLASH_WEEK, 6)}`;
      expect((await api(env, 'GET', `/shifts?${range}`, as(maya))).status).toBe(403);
      expect((await api(env, 'GET', '/blocks', as(maya))).status).toBe(403);
      // Vendors read their own roster through My shifts and open shifts, not the builder.
      const mb = await api(env, 'GET', `/rosters/${rosterId('Mount Barker')}/shifts?${range}`, as(maya));
      expect(mb.status).toBe(403);
    });
  });

  describe('double booking', () => {
    let firstId = '';

    it('refuses to put one person on two shops at once, across rosters', async () => {
      const date = thursday(CLASH_WEEK);
      const first = await createShift(claire, 'Mount Barker', {
        date,
        start: '10:00',
        end: '14:00',
        assignee: { userId: priya.user.id },
      });
      expect(first.status).toBe(201);
      expect(first.body.assignee?.user.name).toBe('Priya Nair');
      expect(first.body.assignee?.business?.name).toBe('Saltbush Soap');
      expect(first.body.status).toBe('draft');
      firstId = first.body.id;

      const second = await createShift(claire, 'Blackwood', {
        date,
        start: '12:00',
        end: '16:00',
        assignee: { userId: priya.user.id },
      });
      expect(second.status).toBe(409);
      expect(second.body.error).toBe('clash');
      expect(second.body.message).toMatch(/Priya Nair is already on Mount Barker/);

      // The refused shift isn't left behind half-made.
      const blackwood = await api<ShiftDto[]>(
        env,
        'GET',
        `/rosters/${rosterId('Blackwood')}/shifts?from=${date}&to=${date}`,
        as(claire),
      );
      expect(blackwood.body).toHaveLength(0);
    });

    it('flags the clash in the candidate list instead of offering the person', async () => {
      const date = thursday(CLASH_WEEK);
      const open = await createShift(claire, 'Blackwood', { date, start: '13:00', end: '16:30', open: true });
      expect(open.status).toBe(201);
      const list = await api<CandidateDto[]>(env, 'GET', `/shifts/${open.body.id}/candidates`, as(claire));
      expect(list.status).toBe(200);
      const p = list.body.find((c) => c.user.id === priya.user.id);
      expect(p?.clash?.roster).toBe('Mount Barker');
      expect(p?.hasAccess).toBe(true);
      // Jo doesn't trade at Blackwood, so she sorts below those who do.
      const joRow = list.body.find((c) => c.user.id === jo.user.id);
      expect(joRow?.hasAccess).toBe(false);
      expect(list.body.indexOf(p as CandidateDto)).toBeGreaterThan(list.body.indexOf(joRow as CandidateDto));

      const res = await api<ApiErrorBody>(env, 'PUT', `/shifts/${open.body.id}/assignment`, {
        ...as(claire),
        body: { userId: priya.user.id },
      });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('clash');
    });

    it('is enforced by the database even if the API check is bypassed', async () => {
      const [row] = await env.ctx.db.execute<{ starts_at: Date; ends_at: Date; shop_id: string }>(
        sql`select starts_at, ends_at, shop_id from shifts where id = ${firstId}`,
      );
      expect(row).toBeTruthy();
      let code: string | undefined;
      try {
        await env.ctx.db.execute(sql`
          with s as (
            insert into shifts (id, roster_id, shop_id, starts_at, ends_at)
            values (gen_random_uuid(), ${rosterId('Christies Beach')}, ${shopId('Christies Beach')},
                    ${row?.starts_at}, ${row?.ends_at})
            returning id, starts_at, ends_at
          )
          insert into shift_assignments (id, shift_id, user_id, during)
          select gen_random_uuid(), s.id, ${priya.user.id}, tstzrange(s.starts_at, s.ends_at, '[)') from s`);
      } catch (err) {
        code = pgCode(err);
      }
      expect(code).toBe('23P01');
    });

    it('allows back-to-back shifts', async () => {
      const res = await createShift(claire, 'Blackwood', {
        date: thursday(CLASH_WEEK),
        start: '14:00',
        end: '16:30',
        assignee: { userId: priya.user.id },
      });
      expect(res.status).toBe(201);
    });
  });

  describe('availability', () => {
    it('warns about a conflict and lets an admin with Override allocations override it', async () => {
      // Maya isn't available on Mondays.
      const date = monday(CLASH_WEEK);
      const shift = await createShift(claire, 'Blackwood', { date, start: '09:30', end: '13:00' });
      expect(shift.status).toBe(201);

      const refused = await api<ApiErrorBody>(env, 'PUT', `/shifts/${shift.body.id}/assignment`, {
        ...as(claire),
        body: { userId: maya.user.id },
      });
      expect(refused.status).toBe(409);
      expect(refused.body.error).toBe('availability_conflict');
      expect(refused.body.details).toEqual({ fit: 'unavailable', rules: [], canOverride: true });

      const forced = await api<ShiftDto>(env, 'PUT', `/shifts/${shift.body.id}/assignment`, {
        ...as(claire),
        body: { userId: maya.user.id, override: true },
      });
      expect(forced.status).toBe(200);
      expect(forced.body.assignee?.user.id).toBe(maya.user.id);
      expect(forced.body.warnings?.[0]?.kind).toBe('unavailable');
    });

    it("doesn't let a coordinator without Override allocations override", async () => {
      // Maya is only available 9am to 1pm on Tuesdays.
      const shift = await createShift(jane, 'Blackwood', {
        date: addDays(CLASH_WEEK, 1),
        start: '12:00',
        end: '16:30',
      });
      expect(shift.status).toBe(201);
      const refused = await api<ApiErrorBody>(env, 'PUT', `/shifts/${shift.body.id}/assignment`, {
        ...as(jane),
        body: { userId: maya.user.id },
      });
      expect(refused.status).toBe(409);
      expect(refused.body.details).toEqual({ fit: 'outside_window', rules: [], canOverride: false });
      const forced = await api(env, 'PUT', `/shifts/${shift.body.id}/assignment`, {
        ...as(jane),
        body: { userId: maya.user.id, override: true },
      });
      expect(forced.status).toBe(403);
    });

    it('saves weekly availability and date exceptions, visible to roster admins only', async () => {
      const exceptionDate = addDays(FILL_WEEK, 2);
      const saved = await api<AvailabilityDto>(env, 'PUT', '/me/availability', {
        ...as(maya),
        body: {
          weekly: [
            { weekday: 1, mode: 'none' },
            { weekday: 2, mode: 'between', start: '09:00', end: '13:00' },
            { weekday: 5, mode: 'between', start: '12:00', end: '17:00' },
          ],
          exceptions: [{ date: exceptionDate, mode: 'none', note: 'Craft fair' }],
          note: 'School pick-up most weekdays.',
        },
      });
      expect(saved.status).toBe(200);
      expect(saved.body.weekly).toHaveLength(7);
      expect(saved.body.weekly.find((d) => d.weekday === 3)?.mode).toBe('any');
      expect(saved.body.weekly.find((d) => d.weekday === 5)).toMatchObject({ start: '12:00', end: '17:00' });
      expect(saved.body.exceptions).toEqual([
        expect.objectContaining({ date: exceptionDate, mode: 'none', note: 'Craft fair' }),
      ]);
      expect(saved.body.updatedAt).toBeTruthy();

      const bad = await api(env, 'PUT', '/me/availability', {
        ...as(maya),
        body: { weekly: [{ weekday: 2, mode: 'between', start: '13:00', end: '09:00' }], exceptions: [] },
      });
      expect(bad.status).toBe(400);

      const asJane = await api<AvailabilityDto>(env, 'GET', `/people/${maya.user.id}/availability`, as(jane));
      expect(asJane.status).toBe(200);
      expect(asJane.body.note).toBe('School pick-up most weekdays.');
      expect((await api(env, 'GET', `/people/${maya.user.id}/availability`, as(jo))).status).toBe(403);
    });
  });

  describe('scoped coordinators', () => {
    it('limits a Blackwood coordinator to Blackwood', async () => {
      const date = addDays(CLASH_WEEK, 2);
      const mb = await createShift(jane, 'Mount Barker', { date, start: '09:00', end: '13:00' });
      expect(mb.status).toBe(403);

      const range = `from=${CLASH_WEEK}&to=${addDays(CLASH_WEEK, 6)}`;
      const all = await api<ShiftDto[]>(env, 'GET', `/shifts?${range}`, as(jane));
      expect(all.status).toBe(200);
      expect(all.body.length).toBeGreaterThan(0);
      expect(all.body.every((s) => s.shop?.name === 'Blackwood')).toBe(true);
      expect(
        (await api(env, 'GET', `/shifts?${range}&shopId=${shopId('Mount Barker')}`, as(jane))).status,
      ).toBe(403);

      // Opening-hour overrides: yes at Blackwood, no elsewhere.
      const ok = await api(env, 'PUT', `/shops/${shopId('Blackwood')}/opening-hours/overrides`, {
        ...as(jane),
        body: { date: addDays(CLASH_WEEK, 4), opensAt: '09:30', closesAt: '20:00', note: 'Late night' },
      });
      expect(ok.status).toBe(200);
      const no = await api(env, 'PUT', `/shops/${shopId('Mount Barker')}/opening-hours/overrides`, {
        ...as(jane),
        body: { date: addDays(CLASH_WEEK, 4), closed: true },
      });
      expect(no.status).toBe(403);
      // Weekly hours, blocks and rosters are settings.
      expect(
        (
          await api(env, 'PUT', `/shops/${shopId('Blackwood')}/opening-hours`, {
            ...as(jane),
            body: { weekly: [] },
          })
        ).status,
      ).toBe(403);
      expect((await api(env, 'POST', '/rosters', { ...as(jane), body: { name: 'Pop-up' } })).status).toBe(
        403,
      );
    });

    it('lets a coordinator see hours but not change them', async () => {
      const block = await blockAt('Blackwood');
      expect((await api(env, 'GET', `/hours?blockId=${block.id}`, as(jane))).status).toBe(200);
      const mbBlock = await blockAt('Mount Barker');
      expect((await api(env, 'GET', `/hours?blockId=${mbBlock.id}`, as(jane))).status).toBe(403);
      const res = await api(env, 'PUT', '/hours/commitments', {
        ...as(jane),
        body: { blockId: block.id, businessId: maya.user.businesses[0]?.id, requiredHours: 10 },
      });
      expect(res.status).toBe(403);
    });
  });

  describe('vendors and published shifts', () => {
    it("doesn't let vendors remove themselves or edit shifts", async () => {
      const mine = await api<ShiftDto[]>(env, 'GET', '/me/shifts', as(lucy));
      const shift = mine.body[0];
      expect(shift).toBeTruthy();
      expect(shift?.status).toBe('published');
      expect((await api(env, 'DELETE', `/shifts/${shift?.id}/assignment`, as(lucy))).status).toBe(403);
      expect(
        (await api(env, 'PATCH', `/shifts/${shift?.id}`, { ...as(lucy), body: { start: '11:00' } })).status,
      ).toBe(403);
      expect((await api(env, 'DELETE', `/shifts/${shift?.id}`, as(lucy))).status).toBe(403);
    });

    it('needs Override allocations to take someone off a published shift', async () => {
      // A published Blackwood shift someone is on.
      const range = `from=${startOfWeek(todayIn('Australia/Adelaide'))}&to=${addDays(startOfWeek(todayIn('Australia/Adelaide')), 6)}`;
      const list = await api<ShiftDto[]>(
        env,
        'GET',
        `/rosters/${rosterId('Blackwood')}/shifts?${range}`,
        as(jane),
      );
      const target = list.body.find((s) => s.status === 'published' && s.assignee);
      expect(target).toBeTruthy();
      const res = await api(env, 'DELETE', `/shifts/${target?.id}/assignment`, as(jane));
      expect(res.status).toBe(403);
      const cancel = await api(env, 'DELETE', `/shifts/${target?.id}`, as(jane));
      expect(cancel.status).toBe(403);

      const byOwner = await api<ShiftDto>(
        env,
        'DELETE',
        `/shifts/${target?.id}/assignment?reopen=true`,
        as(claire),
      );
      expect(byOwner.status).toBe(200);
      expect(byOwner.body.assignee).toBeNull();
      expect(byOwner.body.open).toBe(true);
    });

    it('publishes a week, notifies each person once and records acknowledgement', async () => {
      const mon = monday(PUBLISH_WEEK);
      for (const [date, start, end] of [
        [mon, '09:00', '13:00'],
        [addDays(mon, 2), '13:00', '17:00'],
      ] as const) {
        const res = await createShift(claire, 'Mount Barker', {
          date,
          start,
          end,
          assignee: { userId: lucy.user.id },
        });
        expect(res.status).toBe(201);
      }
      // Drafts aren't visible to the vendor yet.
      const range = `from=${mon}&to=${addDays(mon, 6)}`;
      expect((await api<ShiftDto[]>(env, 'GET', `/me/shifts?${range}`, as(lucy))).body).toHaveLength(0);

      const published = await api<PublishResultDto>(
        env,
        'POST',
        `/rosters/${rosterId('Mount Barker')}/publish`,
        {
          ...as(claire),
          body: { from: mon, to: addDays(mon, 6) },
        },
      );
      expect(published.body).toEqual({ published: 2, notified: 1 });

      const note = await waitFor(async () => {
        const list = await api<NotificationDto[]>(env, 'GET', '/notifications', as(lucy));
        return list.body.find((n) => n.type === 'shift.published' && n.title === '2 new shifts published');
      });
      expect(note.body).toMatch(/Mount Barker/);

      const mine = (await api<ShiftDto[]>(env, 'GET', `/me/shifts?${range}`, as(lucy))).body;
      expect(mine).toHaveLength(2);
      expect(mine.every((s) => s.assignee?.acknowledgedAt === null)).toBe(true);
      const ack = await api(env, 'POST', '/me/shifts/acknowledge', {
        ...as(lucy),
        body: { shiftIds: mine.map((s) => s.id) },
      });
      expect(ack.status).toBe(204);
      const after = (await api<ShiftDto[]>(env, 'GET', `/me/shifts?${range}`, as(lucy))).body;
      expect(after.every((s) => s.assignee?.acknowledgedAt)).toBe(true);

      // Publishing again does nothing.
      const again = await api<PublishResultDto>(env, 'POST', `/rosters/${rosterId('Mount Barker')}/publish`, {
        ...as(claire),
        body: { from: mon, to: addDays(mon, 6) },
      });
      expect(again.body).toEqual({ published: 0, notified: 0 });

      // Changing the time of a published shift tells the person and asks them to acknowledge again.
      const edited = await api<ShiftDto>(env, 'PATCH', `/shifts/${mine[0]?.id}`, {
        ...as(claire),
        body: { start: '10:00' },
      });
      expect(edited.status).toBe(200);
      expect(edited.body.start).toBe('10:00');
      expect(edited.body.assignee?.acknowledgedAt).toBeNull();
      await waitFor(async () => {
        const list = await api<NotificationDto[]>(env, 'GET', '/notifications', as(lucy));
        return list.body.find((n) => n.type === 'shift.changed' || n.type === 'shift.acknowledge_required');
      });
    });

    it('lets people in a roster’s group claim its open shifts, once', async () => {
      const mayaOpen = await api<OpenShiftDto[]>(env, 'GET', '/me/open-shifts', as(maya));
      const workshop = mayaOpen.body.find((s) => s.roster.name === 'Workshops & events');
      expect(workshop).toBeTruthy();
      expect(workshop?.fit).toBe('available');
      expect(workshop?.clash).toBe(false);

      // Jo isn't a workshop host.
      const joOpen = await api<OpenShiftDto[]>(env, 'GET', '/me/open-shifts', as(jo));
      expect(joOpen.body.some((s) => s.roster.name === 'Workshops & events')).toBe(false);
      expect((await api(env, 'POST', `/shifts/${workshop?.id}/claim`, as(jo))).status).toBe(403);

      const claimed = await api<ShiftDto>(env, 'POST', `/shifts/${workshop?.id}/claim`, as(maya));
      expect(claimed.status).toBe(200);
      expect(claimed.body.assignee?.user.id).toBe(maya.user.id);
      expect(claimed.body.assignee?.source).toBe('claimed');
      expect(claimed.body.open).toBe(false);

      const late = await api<ApiErrorBody>(env, 'POST', `/shifts/${workshop?.id}/claim`, as(bec));
      expect(late.status).toBe(409);

      // The coordinators hear about it.
      await waitFor(async () => {
        const list = await api<NotificationDto[]>(env, 'GET', '/notifications', as(claire));
        return list.body.find((n) => n.type === 'shift.changed' && /Maya/.test(n.body));
      });
    });
  });

  describe('opening hours and fill', () => {
    it('creates empty drafts from opening hours, skipping closed days and days already rostered', async () => {
      const mon = monday(FILL_WEEK);
      const closed = await api(env, 'PUT', `/shops/${shopId('Mount Barker')}/opening-hours/overrides`, {
        ...as(claire),
        body: { date: mon, closed: true, note: 'Public holiday' },
      });
      expect(closed.status).toBe(200);

      const fill = await api<FillResultDto>(env, 'POST', `/rosters/${rosterId('Mount Barker')}/fill`, {
        ...as(claire),
        body: { from: mon, to: addDays(mon, 6) },
      });
      // Tue–Fri one each, Saturday two, Sunday one; Monday closed.
      expect(fill.body).toEqual({ created: 7, skippedDates: [] });

      const list = await api<ShiftDto[]>(
        env,
        'GET',
        `/rosters/${rosterId('Mount Barker')}/shifts?from=${mon}&to=${addDays(mon, 6)}`,
        as(claire),
      );
      expect(list.body).toHaveLength(7);
      expect(list.body.every((s) => s.status === 'draft' && s.assignee === null)).toBe(true);
      expect(list.body.find((s) => s.date === addDays(mon, 6))).toMatchObject({
        start: '10:00',
        end: '16:00',
      });

      const again = await api<FillResultDto>(env, 'POST', `/rosters/${rosterId('Mount Barker')}/fill`, {
        ...as(claire),
        body: { from: mon, to: addDays(mon, 6) },
      });
      expect(again.body.created).toBe(0);
      expect(again.body.skippedDates).toHaveLength(6);

      const custom = await api(env, 'POST', `/rosters/${rosterId('Workshops & events')}/fill`, {
        ...as(claire),
        body: { from: mon, to: addDays(mon, 6) },
      });
      expect(custom.status).toBe(400);
    });
  });

  describe('locations', () => {
    it('adds a location with its own roster and chat, and deletes it while unused', async () => {
      expect((await api(env, 'POST', '/shops', { ...as(jane), body: { name: 'Hahndorf' } })).status).toBe(
        403,
      );
      const bad = await api(env, 'POST', '/shops', {
        ...as(claire),
        body: { name: 'Nowhere', timezone: 'Mars/Base' },
      });
      expect(bad.status).toBe(400);

      const created = await api<ShopSummary>(env, 'POST', '/shops', {
        ...as(claire),
        body: { name: 'Hahndorf', address: '1 Main St, Hahndorf SA' },
      });
      expect(created.status).toBe(201);
      const id = created.body.id;
      const list = await api<LocationDto[]>(env, 'GET', '/locations', as(claire));
      expect(list.body.find((l) => l.id === id)).toMatchObject({
        name: 'Hahndorf',
        address: '1 Main St, Hahndorf SA',
        active: true,
        totalShifts: 0,
      });
      expect((await api(env, 'GET', '/locations', as(jane))).status).toBe(403);
      const withRoster = (await api<RosterDto[]>(env, 'GET', '/rosters', as(claire))).body;
      expect(withRoster.some((r) => r.name === 'Hahndorf' && r.kind === 'shop')).toBe(true);

      const renamed = await api<LocationDto>(env, 'PATCH', `/shops/${id}`, {
        ...as(claire),
        body: { name: 'Hahndorf Village' },
      });
      expect(renamed.body.name).toBe('Hahndorf Village');
      const rostersAfter = (await api<RosterDto[]>(env, 'GET', '/rosters', as(claire))).body;
      expect(rostersAfter.some((r) => r.name === 'Hahndorf Village')).toBe(true);

      const removed = await api<RemoveLocationResultDto>(env, 'DELETE', `/shops/${id}`, as(claire));
      expect(removed.body).toEqual({ outcome: 'deleted', draftsRemoved: 0 });
      const after = await api<LocationDto[]>(env, 'GET', '/locations', as(claire));
      expect(after.body.some((l) => l.id === id)).toBe(false);
    });

    it('closes a location with history instead of deleting it, and can reopen it', async () => {
      const created = await api<ShopSummary>(env, 'POST', '/shops', {
        ...as(claire),
        body: { name: 'Stirling' },
      });
      const id = created.body.id;
      // Business-shop links are managed with business records; set one directly for now.
      await env.ctx.db.execute(sql`
        insert into business_shops (business_id, shop_id)
        select bm.business_id, ${id}::uuid from business_members bm where bm.user_id = ${bec.user.id}`);
      const becBefore = await api<{ shops: ShopSummary[] }>(env, 'GET', '/me', as(bec));
      expect(becBefore.body.shops.some((s) => s.id === id)).toBe(true);
      const roster = (await api<RosterDto[]>(env, 'GET', '/rosters', as(claire))).body.find(
        (r) => r.shop?.id === id,
      );
      const date = addDays(FILL_WEEK, 1);
      const published = await api<ShiftDto>(env, 'POST', `/rosters/${roster?.id}/shifts`, {
        ...as(claire),
        body: { date, start: '09:00', end: '12:00', assignee: { userId: bec.user.id } },
      });
      expect(published.status).toBe(201);
      await api(env, 'POST', `/rosters/${roster?.id}/publish`, {
        ...as(claire),
        body: { from: date, to: date },
      });
      await api(env, 'POST', `/rosters/${roster?.id}/shifts`, {
        ...as(claire),
        body: { date: addDays(date, 1), start: '09:00', end: '12:00' },
      });

      // People have been told about the published shift, so it has to go first.
      const refused = await api<ApiErrorBody>(env, 'DELETE', `/shops/${id}`, as(claire));
      expect(refused.status).toBe(409);
      expect(refused.body.message).toMatch(/1 published shift still to come/);
      expect((await api(env, 'DELETE', `/shifts/${published.body.id}`, as(claire))).status).toBe(204);

      const closed = await api<RemoveLocationResultDto>(env, 'DELETE', `/shops/${id}`, as(claire));
      expect(closed.body).toEqual({ outcome: 'closed', draftsRemoved: 1 });
      const shopsNow = (await api<ShopSummary[]>(env, 'GET', '/shops', as(claire))).body;
      expect(shopsNow.some((s) => s.id === id)).toBe(false);
      const rostersNow = (await api<RosterDto[]>(env, 'GET', '/rosters', as(claire))).body;
      expect(rostersNow.some((r) => r.id === roster?.id)).toBe(false);
      const loc = (await api<LocationDto[]>(env, 'GET', '/locations', as(claire))).body.find(
        (l) => l.id === id,
      );
      expect(loc).toMatchObject({ active: false, upcomingShifts: 0, totalShifts: 1 });

      // Bec's business traded there: she no longer sees it, but the link is kept for reopening.
      const becMe = await api<{ shops: ShopSummary[] }>(env, 'GET', '/me', as(bec));
      expect(becMe.body.shops.some((s) => s.id === id)).toBe(false);

      const reopened = await api<LocationDto>(env, 'PATCH', `/shops/${id}`, {
        ...as(claire),
        body: { active: true },
      });
      expect(reopened.body.active).toBe(true);
      const rostersBack = (await api<RosterDto[]>(env, 'GET', '/rosters', as(claire))).body;
      expect(rostersBack.some((r) => r.id === roster?.id)).toBe(true);
      const becAgain = await api<{ shops: ShopSummary[] }>(env, 'GET', '/me', as(bec));
      expect(becAgain.body.shops.some((s) => s.id === id)).toBe(true);
      expect(reopened.body.businessCount).toBe(1);
    });
  });

  describe('blocks and hours', () => {
    it('refuses overlapping blocks at the same shop', async () => {
      const current = await blockAt('Mount Barker');
      const overlap = await api<ApiErrorBody>(env, 'POST', '/blocks', {
        ...as(claire),
        body: {
          shopId: shopId('Mount Barker'),
          name: 'Overlap',
          startsOn: current.endsOn,
          endsOn: addDays(current.endsOn, 55),
        },
      });
      expect(overlap.status).toBe(409);
      const next = await api<BlockDto>(env, 'POST', '/blocks', {
        ...as(claire),
        body: {
          shopId: shopId('Mount Barker'),
          name: 'Autumn block',
          startsOn: addDays(current.endsOn, 1),
          endsOn: addDays(current.endsOn, 56),
        },
      });
      expect(next.status).toBe(201);
      // The same dates at another shop are fine.
      const elsewhere = await api(env, 'POST', '/blocks', {
        ...as(claire),
        body: {
          shopId: shopId('Blackwood'),
          name: 'Autumn block',
          startsOn: addDays(current.endsOn, 1),
          endsOn: addDays(current.endsOn, 56),
        },
      });
      expect(elsewhere.status).toBe(201);
    });

    it('sets required hours to the nearest quarter hour', async () => {
      const block = await blockAt('Mount Barker');
      const res = await api<HoursReportDto>(env, 'PUT', '/hours/commitments', {
        ...as(claire),
        body: {
          blockId: block.id,
          businessId: priya.user.businesses[0]?.id,
          requiredHours: 27.3,
          note: 'Agreed at renewal',
        },
      });
      expect(res.status).toBe(200);
      const row = res.body.rows.find((r) => r.business.name === 'Saltbush Soap');
      expect(row).toMatchObject({ requiredMinutes: 27.25 * 60, note: 'Agreed at renewal' });
    });

    it('credits hours worked at one shop to another, with a reason', async () => {
      const shiftId = (
        await api<ShiftDto[]>(
          env,
          'GET',
          `/rosters/${rosterId('Mount Barker')}/shifts?from=${thursday(CLASH_WEEK)}&to=${thursday(CLASH_WEEK)}`,
          as(claire),
        )
      ).body.find((s) => s.assignee?.user.id === priya.user.id);
      expect(shiftId).toBeTruthy();
      const assignmentId = shiftId?.assignee?.assignmentId ?? '';

      const mbBefore = await hoursOf('Mount Barker', 'Saltbush Soap');
      const bwBefore = await hoursOf('Blackwood', 'Saltbush Soap');

      expect(
        (
          await api(env, 'PATCH', `/assignments/${assignmentId}/credit`, {
            ...as(claire),
            body: { creditedShopId: shopId('Blackwood'), note: '' },
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await api(env, 'PATCH', `/assignments/${assignmentId}/credit`, {
            ...as(jane),
            body: { creditedShopId: shopId('Blackwood'), note: 'Covering' },
          })
        ).status,
      ).toBe(403);

      const credited = await api<ShiftDto>(env, 'PATCH', `/assignments/${assignmentId}/credit`, {
        ...as(claire),
        body: { creditedShopId: shopId('Blackwood'), note: 'Blackwood hours worked at Mount Barker' },
      });
      expect(credited.status).toBe(200);
      expect(credited.body.assignee?.creditedShop?.name).toBe('Blackwood');
      expect(credited.body.assignee?.creditNote).toBe('Blackwood hours worked at Mount Barker');

      const mbAfter = await hoursOf('Mount Barker', 'Saltbush Soap');
      const bwAfter = await hoursOf('Blackwood', 'Saltbush Soap');
      expect(mbAfter.draftMinutes).toBe(mbBefore.draftMinutes - 240);
      expect(bwAfter.draftMinutes).toBe(bwBefore.draftMinutes + 240);

      // Putting it back clears the note.
      const back = await api<ShiftDto>(env, 'PATCH', `/assignments/${assignmentId}/credit`, {
        ...as(claire),
        body: { creditedShopId: null, note: 'Back to normal' },
      });
      expect(back.body.assignee?.creditedShop?.name).toBe('Mount Barker');
      expect(back.body.assignee?.creditNote).toBeNull();
    });

    it('shows vendors their own hours for the current block at each shop', async () => {
      const res = await api<MyHoursDto[]>(env, 'GET', '/me/hours', as(maya));
      expect(res.body.map((h) => h.shop.name).sort()).toEqual(['Blackwood', 'Mount Barker']);
      const mb = res.body.find((h) => h.shop.name === 'Mount Barker');
      expect(mb?.requiredMinutes).toBe(24 * 60);
      expect(mb?.block.name).toBe('Summer block');
      expect((mb?.allocatedMinutes ?? 0) + (mb?.completedMinutes ?? 0)).toBeGreaterThan(0);
    });
  });
});
