import type { AuthResponse, ConversationDto, NotificationDto } from '@lemonfizz/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { devices } from '../src/db/schema';
import { api, connectSocket, nextEvent, signIn, startTestEnv, type TestEnv, waitFor } from './helpers';

let env: TestEnv;
let maya: AuthResponse;
let priya: AuthResponse;
let lucy: AuthResponse;
let claire: AuthResponse;
let blackwood: ConversationDto;

const token = (name: string) => `ExponentPushToken[${name}]`;

beforeAll(async () => {
  env = await startTestEnv();
  maya = await signIn(env, 'maya@example.com');
  priya = await signIn(env, 'priya@example.com');
  lucy = await signIn(env, 'lucy@example.com');
  claire = await signIn(env, 'claire@example.com');
  const chats = (await api<ConversationDto[]>(env, 'GET', '/conversations', { token: maya.accessToken }))
    .body;
  blackwood = chats.find((c) => c.kind === 'location' && c.title === 'Blackwood') as ConversationDto;

  for (const [auth, name] of [
    [maya, 'maya'],
    [priya, 'priya'],
    [lucy, 'lucy'],
    [claire, 'claire'],
  ] as const) {
    const res = await api(env, 'POST', '/devices', {
      token: auth.accessToken,
      body: { platform: 'ios', pushToken: token(name), appVersion: '1.0.0' },
    });
    expect(res.status).toBe(204);
  }
});
afterAll(async () => {
  await env.close();
});

describe('device registration', () => {
  it('rejects malformed push tokens', async () => {
    const res = await api(env, 'POST', '/devices', {
      token: maya.accessToken,
      body: { platform: 'android', pushToken: 'definitely-not-expo' },
    });
    expect(res.status).toBe(400);
  });
});

describe('chat push notifications', () => {
  it('pushes to members who are not looking at the chat, never to the sender, respecting mutes', async () => {
    // Priya has Blackwood open on screen; Lucy has muted it.
    const priyaSocket = await connectSocket(env, priya.accessToken);
    priyaSocket.emit('conversation.focus', { conversationId: blackwood.id });
    await api(env, 'PUT', `/conversations/${blackwood.id}/mute`, {
      token: lucy.accessToken,
      body: { mutedUntil: new Date(Date.now() + 3_600_000).toISOString() },
    });
    await new Promise((r) => setTimeout(r, 200));

    env.push.sent.length = 0;
    await api(env, 'POST', `/conversations/${blackwood.id}/messages`, {
      token: maya.accessToken,
      body: { body: 'Heater is playing up again', clientId: 'push-1' },
    });

    const toClaire = await waitFor(() => env.push.sent.find((p) => p.token === token('claire')));
    expect(toClaire.title).toBe('Blackwood');
    expect(toClaire.body).toBe('Maya Thompson: Heater is playing up again');
    expect(toClaire.data).toMatchObject({ type: 'message', conversationId: blackwood.id });
    expect(toClaire.badge).toBeGreaterThan(0);

    const tokens = env.push.sent.map((p) => p.token);
    expect(tokens).not.toContain(token('maya')); // sender
    expect(tokens).not.toContain(token('priya')); // focused
    expect(tokens).not.toContain(token('lucy')); // muted
    priyaSocket.close();
  });

  it('disables a device when the push service says the app is gone', async () => {
    env.push.gone.add(token('claire'));
    await api(env, 'POST', `/conversations/${blackwood.id}/messages`, {
      token: maya.accessToken,
      body: { body: 'Anyone seen the price gun?', clientId: 'push-2' },
    });
    const disabled = await waitFor(async () => {
      const [row] = await env.ctx.db
        .select({ disabledAt: devices.disabledAt })
        .from(devices)
        .where(eq(devices.pushToken, token('claire')));
      return row?.disabledAt;
    });
    expect(disabled).toBeInstanceOf(Date);
  });
});

describe('inbox notifications', () => {
  it('stores, streams and pushes a notify job', async () => {
    const socket = await connectSocket(env, maya.accessToken);
    const live = nextEvent(socket, 'notification.created');
    env.push.sent.length = 0;

    await env.ctx.notifyQueue.add('notify', {
      kind: 'notify',
      userIds: [maya.user.id],
      type: 'shift.published',
      title: 'Your Blackwood roster is out',
      body: 'You have 3 shifts in the next block. Tap to acknowledge.',
      data: { rosterId: 'example' },
    });

    const event = await live;
    expect(event.title).toBe('Your Blackwood roster is out');
    const push = await waitFor(() => env.push.sent.find((p) => p.token === token('maya')));
    expect(push.channelId).toBe('roster');

    const inbox = await api<NotificationDto[]>(env, 'GET', '/notifications', { token: maya.accessToken });
    expect(inbox.body[0]?.id).toBe(event.id);
    await api(env, 'POST', `/notifications/${event.id}/read`, { token: maya.accessToken });
    const after = await api<NotificationDto[]>(env, 'GET', '/notifications', { token: maya.accessToken });
    expect(after.body[0]?.readAt).not.toBeNull();
    socket.close();
  });
});
