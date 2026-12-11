import { randomUUID } from 'node:crypto';
import { type AuthResponse, addDays, type ConversationDto, todayIn, zonedToUtc } from '@lemonfizz/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { messages, users } from '../src/db/schema';
import { sendChatDigests } from '../src/notifications/chatDigest';
import { api, signIn, startTestEnv, type TestEnv } from './helpers';

const TZ = 'Australia/Adelaide';
let env: TestEnv;
let maya: AuthResponse;
let lucy: AuthResponse;
let chat: ConversationDto;
const as = (who: AuthResponse) => ({ token: who.accessToken });
/** Times on a day well ahead, so they never depend on when the tests run. */
const day = addDays(todayIn(TZ), 3);
const at = (time: string, plusDays = 0) => zonedToUtc(addDays(day, plusDays), time, TZ);
const digest = (now: Date) =>
  sendChatDigests(
    { db: env.ctx.db, mailer: env.notifyMailer, webOrigin: 'http://localhost:5173', log: env.ctx.log },
    now,
  );
const digestsTo = (who: AuthResponse) =>
  env.notifyMailer.sent.filter((m) => m.to === who.user.email && m.subject.includes('unread'));

/** Maya writes to Lucy, as if at `when`. */
async function write(body: string, when: Date) {
  const sent = await api<{ id: string }>(env, 'POST', `/conversations/${chat.id}/messages`, {
    ...as(maya),
    body: { body, clientId: randomUUID(), attachmentIds: [] },
  });
  expect(sent.status).toBeLessThan(300);
  await env.ctx.db.update(messages).set({ createdAt: when }).where(eq(messages.id, sent.body.id));
}

beforeAll(async () => {
  env = await startTestEnv();
  [maya, lucy] = await Promise.all([signIn(env, 'maya@example.com'), signIn(env, 'lucy@example.com')]);
  chat = (
    await api<ConversationDto>(env, 'POST', '/conversations/direct', {
      ...as(maya),
      body: { userId: lucy.user.id },
    })
  ).body;
  // Lucy has read everything so far, and was last on the website long before.
  await env.ctx.db.execute(sql`
    update conversation_members cm
    set last_read_message_id = (select m.id from messages m where m.conversation_id = cm.conversation_id order by m.id desc limit 1)
    where cm.user_id = ${lucy.user.id}`);
  await env.ctx.db
    .update(users)
    .set({ lastActiveAt: at('08:00', -2) })
    .where(eq(users.id, lucy.user.id));
});
afterAll(async () => {
  await env.close();
});

describe('daily email about unread chats', () => {
  it('tells people without the app about chats waiting for them, once a day, in the daytime', async () => {
    await write('Can you swap Saturday with me?', at('09:50'));
    // Not straight away, and not at night.
    await digest(at('10:00'));
    await digest(at('21:30'));
    expect(digestsTo(lucy)).toEqual([]);

    await digest(at('10:30'));
    const mail = digestsTo(lucy).at(-1);
    expect(mail?.subject).toBe('1 unread message in Lemon Fizz Hub');
    expect(mail?.text).toContain('Maya Thompson (1 new): Maya Thompson: Can you swap Saturday with me?');
    expect(mail?.text).toContain('Read and reply: http://localhost:5173/messages');

    // Once a day at most.
    await write('Any luck?', at('11:00'));
    await digest(at('15:00'));
    expect(digestsTo(lucy).length).toBe(1);
    // The next day: what came since the last one.
    await digest(at('10:30', 1));
    expect(digestsTo(lucy).length).toBe(2);
    expect(digestsTo(lucy).at(-1)?.subject).toBe('1 unread message in Lemon Fizz Hub');
  });

  it('skips people who have been on the website since, or who said never', async () => {
    await write('Hello again', at('09:00', 3));
    // She was on the website after it arrived.
    await env.ctx.db
      .update(users)
      .set({ lastActiveAt: at('09:30', 3) })
      .where(eq(users.id, lucy.user.id));
    await digest(at('10:00', 3));
    expect(digestsTo(lucy).length).toBe(2);

    await env.ctx.db
      .update(users)
      .set({ lastActiveAt: at('08:00', 3), emailNotifications: 'off' })
      .where(eq(users.id, lucy.user.id));
    await digest(at('11:00', 3));
    expect(digestsTo(lucy).length).toBe(2);
  });
});
