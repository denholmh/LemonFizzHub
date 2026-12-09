import type {
  AuthResponse,
  ConversationDto,
  ConversationMemberDto,
  MessageDto,
  MessagePage,
} from '@lemonfizz/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, connectSocket, nextEvent, noEvent, signIn, startTestEnv, type TestEnv } from './helpers';

let env: TestEnv;
let maya: AuthResponse; // vendor at Mount Barker + Blackwood
let ravi: AuthResponse; // vendor at Christies Beach only
let priya: AuthResponse; // vendor at all three
let claire: AuthResponse; // owner

beforeAll(async () => {
  env = await startTestEnv();
  maya = await signIn(env, 'maya@example.com');
  ravi = await signIn(env, 'ravi@example.com');
  priya = await signIn(env, 'priya@example.com');
  claire = await signIn(env, 'claire@example.com');
});
afterAll(async () => {
  await env.close();
});

const list = async (auth: AuthResponse) =>
  (await api<ConversationDto[]>(env, 'GET', '/conversations', { token: auth.accessToken })).body;
const find = (convs: ConversationDto[], kind: string, title: string) => {
  const c = convs.find((x) => x.kind === kind && x.title === title);
  if (!c) throw new Error(`no ${kind} chat "${title}"`);
  return c;
};

describe('conversation access', () => {
  it('gives each vendor their location chats and their own business chat only', async () => {
    const mine = await list(maya);
    expect(mine.map((c) => `${c.kind}:${c.title}`).sort()).toEqual([
      'business:Wattle & Clay',
      'location:Blackwood',
      'location:Mount Barker',
    ]);
    const owner = await list(claire);
    expect(owner.filter((c) => c.kind === 'location')).toHaveLength(3);
    expect(owner.filter((c) => c.kind === 'business')).toHaveLength(12);
  });

  it("hides other shops' chats", async () => {
    const christies = find(await list(claire), 'location', 'Christies Beach');
    const res = await api(env, 'GET', `/conversations/${christies.id}/messages`, { token: maya.accessToken });
    expect(res.status).toBe(404);
    const post = await api(env, 'POST', `/conversations/${christies.id}/messages`, {
      token: maya.accessToken,
      body: { body: 'sneaky', clientId: 'x1' },
    });
    expect(post.status).toBe(404);
  });
});

describe('messaging', () => {
  it('delivers messages in realtime to members only, idempotently', async () => {
    const blackwood = find(await list(maya), 'location', 'Blackwood');
    const priyaSocket = await connectSocket(env, priya.accessToken);
    const raviSocket = await connectSocket(env, ravi.accessToken);

    const incoming = nextEvent(priyaSocket, 'message.created');
    const raviHears = noEvent(raviSocket, 'message.created', 700);

    const sent = await api<MessageDto>(env, 'POST', `/conversations/${blackwood.id}/messages`, {
      token: maya.accessToken,
      body: { body: '  Morning all! Float counted.  ', clientId: 'c-1' },
    });
    expect(sent.status).toBe(201);
    expect(sent.body.body).toBe('Morning all! Float counted.');

    const received = await incoming;
    expect(received.id).toBe(sent.body.id);
    expect(received.sender.name).toBe('Maya Thompson');
    expect(await raviHears).toBe(true);

    // Retrying with the same clientId returns the original message, no duplicate.
    const retry = await api<MessageDto>(env, 'POST', `/conversations/${blackwood.id}/messages`, {
      token: maya.accessToken,
      body: { body: 'Morning all! Float counted.', clientId: 'c-1' },
    });
    expect(retry.body.id).toBe(sent.body.id);
    const page = await api<MessagePage>(env, 'GET', `/conversations/${blackwood.id}/messages`, {
      token: maya.accessToken,
    });
    expect(page.body.messages.filter((m) => m.clientId === 'c-1')).toHaveLength(1);

    priyaSocket.close();
    raviSocket.close();
  });

  it('tracks unread counts and read receipts', async () => {
    const mb = find(await list(priya), 'location', 'Mount Barker');
    const before = find(await list(priya), 'location', 'Mount Barker').unreadCount;

    const sent = await api<MessageDto>(env, 'POST', `/conversations/${mb.id}/messages`, {
      token: maya.accessToken,
      body: { body: 'Who has the spare key?', clientId: 'c-2' },
    });
    expect(find(await list(priya), 'location', 'Mount Barker').unreadCount).toBe(before + 1);

    const mayaSocket = await connectSocket(env, maya.accessToken);
    const receipt = nextEvent(mayaSocket, 'conversation.read');
    const read = await api(env, 'POST', `/conversations/${mb.id}/read`, {
      token: priya.accessToken,
      body: { messageId: sent.body.id },
    });
    expect(read.status).toBe(204);
    expect(await receipt).toMatchObject({ conversationId: mb.id, messageId: sent.body.id });
    expect(find(await list(priya), 'location', 'Mount Barker').unreadCount).toBe(0);

    const members = await api<ConversationMemberDto[]>(env, 'GET', `/conversations/${mb.id}/members`, {
      token: maya.accessToken,
    });
    expect(members.body.find((m) => m.user.name === 'Priya Nair')?.lastReadMessageId).toBe(sent.body.id);
    mayaSocket.close();
  });

  it('pages through history and catches up after a reconnect', async () => {
    const wc = find(await list(maya), 'business', 'Wattle & Clay');
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await api<MessageDto>(env, 'POST', `/conversations/${wc.id}/messages`, {
        token: maya.accessToken,
        body: { body: `note ${i}`, clientId: `page-${i}` },
      });
      ids.push(r.body.id);
    }
    const latest = await api<MessagePage>(env, 'GET', `/conversations/${wc.id}/messages?limit=3`, {
      token: maya.accessToken,
    });
    expect(latest.body.messages.map((m) => m.body)).toEqual(['note 2', 'note 3', 'note 4']);
    expect(latest.body.nextBefore).toBe(ids[2]);

    const after = await api<MessagePage>(env, 'GET', `/conversations/${wc.id}/messages?after=${ids[1]}`, {
      token: maya.accessToken,
    });
    expect(after.body.messages.map((m) => m.body)).toEqual(['note 2', 'note 3', 'note 4']);
  });

  it('opens one private chat per pair of people', async () => {
    const people = await api<{ people: { id: string; name: string }[] }[]>(env, 'GET', '/directory', {
      token: maya.accessToken,
    });
    const raviId = people.body.flatMap((b) => b.people).find((p) => p.name === 'Ravi Desai')?.id ?? '';
    const a = await api<ConversationDto>(env, 'POST', '/conversations/direct', {
      token: maya.accessToken,
      body: { userId: raviId },
    });
    const b = await api<ConversationDto>(env, 'POST', '/conversations/direct', {
      token: ravi.accessToken,
      body: { userId: maya.user.id },
    });
    expect(a.status).toBe(200);
    expect(a.body.id).toBe(b.body.id);
    expect(a.body.title).toBe('Ravi Desai');
    expect(b.body.title).toBe('Maya Thompson');
  });

  it('lets only chat managers create groups, and honours admin-only posting', async () => {
    const denied = await api(env, 'POST', '/conversations', {
      token: maya.accessToken,
      body: { title: 'Nope', memberIds: [ravi.user.id] },
    });
    expect(denied.status).toBe(403);

    const group = await api<ConversationDto>(env, 'POST', '/conversations', {
      token: claire.accessToken,
      body: { title: 'Young Entrepreneurs', memberIds: [maya.user.id, ravi.user.id], onlyAdminsPost: true },
    });
    expect(group.status).toBe(200);
    expect(group.body.memberCount).toBe(3);

    const vendorPost = await api(env, 'POST', `/conversations/${group.body.id}/messages`, {
      token: maya.accessToken,
      body: { body: 'hello', clientId: 'g-1' },
    });
    expect(vendorPost.status).toBe(403);
    const ownerPost = await api(env, 'POST', `/conversations/${group.body.id}/messages`, {
      token: claire.accessToken,
      body: { body: 'Welcome!', clientId: 'g-2' },
    });
    expect(ownerPost.status).toBe(201);
  });

  it('searches message history within your own chats', async () => {
    const found = await api<MessageDto[]>(env, 'GET', '/messages/search?q=spare%20key', {
      token: priya.accessToken,
    });
    expect(found.body.map((m) => m.body)).toContain('Who has the spare key?');
    const hidden = await api<MessageDto[]>(env, 'GET', '/messages/search?q=spare%20key', {
      token: ravi.accessToken,
    });
    expect(hidden.body).toHaveLength(0);
  });
});
