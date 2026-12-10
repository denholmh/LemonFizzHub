import type {
  AnnouncementDto,
  AuthResponse,
  NotificationDto,
  ReceiptDto,
  SentAnnouncementDto,
  ShopSummary,
} from '@lemonfizz/shared';
import { eq, ne } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sendDueAnnouncements } from '../src/announcements/routes';
import { adminAssignments, adminRoles, announcements, users } from '../src/db/schema';
import { newId } from '../src/lib/ids';
import { api, signIn, startTestEnv, type TestEnv, waitFor } from './helpers';

describe('announcements', () => {
  let env: TestEnv;
  let claire: AuthResponse;
  let lucy: AuthResponse;
  let maya: AuthResponse;
  let elise: AuthResponse;
  let shops: ShopSummary[];
  const as = (who: AuthResponse) => ({ token: who.accessToken });
  const shopId = (name: string) => shops.find((s) => s.name === name)?.id ?? '';
  const send = (who: AuthResponse, body: Record<string, unknown>) =>
    api<SentAnnouncementDto & { error?: string; message?: string }>(env, 'POST', '/announcements', {
      ...as(who),
      body: { title: 'Hello', body: 'News', send: 'now', ...body },
    });
  const inbox = async (who: AuthResponse) =>
    (await api<AnnouncementDto[]>(env, 'GET', '/announcements', as(who))).body;

  beforeAll(async () => {
    env = await startTestEnv();
    [claire, lucy, maya, elise] = await Promise.all([
      signIn(env, 'claire@example.com'),
      signIn(env, 'lucy@example.com'),
      signIn(env, 'maya@example.com'),
      signIn(env, 'elise@example.com'),
    ]);
    shops = (await api<ShopSummary[]>(env, 'GET', '/shops', as(claire))).body;
  });
  afterAll(async () => {
    await env.close();
  });

  it('is for people who publish announcements', async () => {
    expect((await send(lucy, { audience: [{ kind: 'everyone' }] })).status).toBe(403);
    expect((await api(env, 'GET', '/announcements/sent', as(lucy))).status).toBe(403);
    expect((await send(claire, { audience: [{ kind: 'shop' }] })).status).toBe(400);
    expect((await send(claire, { audience: [] })).status).toBe(400);
    const past = new Date(Date.now() - 60_000).toISOString();
    expect(
      (await send(claire, { audience: [{ kind: 'everyone' }], send: 'scheduled', publishAt: past })).status,
    ).toBe(400);
  });

  it('sends to everyone, who read and acknowledge it', async () => {
    const res = await send(claire, {
      title: 'New till procedure',
      body: 'From Monday, count the float at opening and closing.',
      audience: [{ kind: 'everyone' }],
      requiresAck: true,
    });
    expect(res.status).toBe(201);
    expect(res.body.state).toBe('sent');
    const others = await env.ctx.db.select({ id: users.id }).from(users).where(ne(users.status, 'disabled'));
    expect(res.body.recipients).toBe(others.length - 1);

    const note = await waitFor(async () =>
      (await api<NotificationDto[]>(env, 'GET', '/notifications', as(lucy))).body.find(
        (n) => n.type === 'announcement.acknowledge_required',
      ),
    );
    expect(note.title).toBe('New till procedure');
    const [mine] = await inbox(lucy);
    expect(mine?.title).toBe('New till procedure');
    expect(mine?.readAt).toBeNull();
    expect(await inbox(claire)).toEqual([]);

    expect((await api(env, 'POST', `/announcements/${res.body.id}/read`, as(lucy))).status).toBe(204);
    expect((await api(env, 'POST', `/announcements/${res.body.id}/acknowledge`, as(lucy))).status).toBe(204);
    expect((await api(env, 'POST', `/announcements/${res.body.id}/acknowledge`, as(maya))).status).toBe(204);
    const sent = (await api<SentAnnouncementDto[]>(env, 'GET', '/announcements/sent', as(claire))).body;
    const stats = sent.find((a) => a.id === res.body.id);
    expect(stats?.read).toBe(2);
    expect(stats?.acknowledged).toBe(2);
    const receipts = (
      await api<ReceiptDto[]>(env, 'GET', `/announcements/${res.body.id}/receipts`, as(claire))
    ).body;
    expect(receipts.find((r) => r.user.id === lucy.user.id)?.acknowledgedAt).not.toBeNull();
    expect(receipts.find((r) => r.user.id === elise.user.id)?.readAt).toBeNull();
    // Someone it wasn't sent to can't mark it.
    expect((await api(env, 'POST', `/announcements/${res.body.id}/read`, as(claire))).status).toBe(404);
  });

  it('keeps shop publishers to their shops', async () => {
    // Give Maya announcements at Blackwood only.
    const roleId = newId();
    await env.ctx.db
      .insert(adminRoles)
      .values({ id: roleId, name: 'Blackwood comms', permissions: ['announcements.publish'] });
    await env.ctx.db
      .insert(adminAssignments)
      .values({ id: newId(), userId: maya.user.id, roleId, shopId: shopId('Blackwood') });

    expect((await send(maya, { audience: [{ kind: 'everyone' }] })).status).toBe(403);
    expect((await send(maya, { audience: [{ kind: 'shop', id: shopId('Mount Barker') }] })).status).toBe(403);
    const res = await send(maya, {
      title: 'Blackwood only',
      audience: [{ kind: 'shop', id: shopId('Blackwood') }],
    });
    expect(res.status).toBe(201);
    // Elise trades at Blackwood; Jo only at Mount Barker.
    const jo = await signIn(env, 'jo@example.com');
    expect((await inbox(elise)).map((a) => a.title)).toContain('Blackwood only');
    expect((await inbox(jo)).map((a) => a.title)).not.toContain('Blackwood only');
    // Maya sees what she can send, not Claire's to everyone.
    const sent = (await api<SentAnnouncementDto[]>(env, 'GET', '/announcements/sent', as(maya))).body;
    expect(sent.map((a) => a.title)).toEqual(['Blackwood only']);
  });

  it('holds scheduled announcements and drafts until it is time', async () => {
    const later = new Date(Date.now() + 3_600_000).toISOString();
    const scheduled = await send(claire, {
      title: 'Christmas hours',
      audience: [{ kind: 'person', id: lucy.user.id }],
      send: 'scheduled',
      publishAt: later,
    });
    expect(scheduled.body.state).toBe('scheduled');
    expect((await inbox(lucy)).map((a) => a.title)).not.toContain('Christmas hours');
    expect(await sendDueAnnouncements(env.ctx, new Date(Date.now() + 2 * 3_600_000))).toBe(1);
    expect((await inbox(lucy)).map((a) => a.title)).toContain('Christmas hours');

    const draft = await send(claire, {
      title: 'Draft',
      audience: [{ kind: 'person', id: lucy.user.id }],
      send: 'draft',
    });
    expect(draft.body.state).toBe('draft');
    expect((await inbox(lucy)).map((a) => a.title)).not.toContain('Draft');
    const now = await api<SentAnnouncementDto>(env, 'PUT', `/announcements/${draft.body.id}`, {
      ...as(claire),
      body: {
        title: 'Sent after all',
        body: 'News',
        audience: [{ kind: 'person', id: lucy.user.id }],
        send: 'now',
      },
    });
    expect(now.body.state).toBe('sent');
    expect((await inbox(lucy)).map((a) => a.title)).toContain('Sent after all');
    const again = await api(env, 'PUT', `/announcements/${draft.body.id}`, {
      ...as(claire),
      body: { title: 'Too late', body: 'News', audience: [{ kind: 'everyone' }], send: 'now' },
    });
    expect(again.status).toBe(409);
  });

  it('drops expired and deleted announcements from people’s lists', async () => {
    const res = await send(claire, {
      title: 'Short-lived',
      audience: [{ kind: 'person', id: lucy.user.id }],
    });
    expect((await inbox(lucy)).map((a) => a.title)).toContain('Short-lived');
    await env.ctx.db
      .update(announcements)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(announcements.id, res.body.id));
    expect((await inbox(lucy)).map((a) => a.title)).not.toContain('Short-lived');

    const gone = await send(claire, { title: 'Oops', audience: [{ kind: 'person', id: lucy.user.id }] });
    expect((await api(env, 'DELETE', `/announcements/${gone.body.id}`, as(lucy))).status).toBe(403);
    expect((await api(env, 'DELETE', `/announcements/${gone.body.id}`, as(claire))).status).toBe(204);
    expect((await inbox(lucy)).map((a) => a.title)).not.toContain('Oops');
  });
});
