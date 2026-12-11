import { DEFAULT_TIMEZONE, utcToZoned } from '@lemonfizz/shared';
import { eq, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../db/client';
import { users } from '../db/schema';
import type { Mailer } from '../mail/mailer';
import { chatDigestEmail } from '../mail/templates';

/** Unread for at least this long before it's worth an email: they may be about to look. */
const SETTLE_MINUTES = 30;
/** At most one a day. */
const EVERY_HOURS = 20;
/** Only in the daytime, shop time. */
const FROM = '08:00';
const UNTIL = '20:00';

interface UnreadRow extends Record<string, unknown> {
  user_id: string;
  conversation_id: string;
  unread: number;
  newest_at: string;
  kind: string;
  title: string | null;
  shop_name: string | null;
  business_name: string | null;
  last_sender: string;
  last_body: string;
}

/**
 * Chat messages are never emailed one by one. People without the phone app (and who haven't said
 * never) instead get one email a day at most, in the daytime, listing chats with messages they
 * haven't read for half an hour, newer than their last such email, when they haven't been on the
 * website since the newest of them arrived. Muted chats are left out.
 */
export async function sendChatDigests(
  deps: { db: Db; mailer: Mailer; webOrigin: string; log: FastifyBaseLogger },
  now = new Date(),
): Promise<number> {
  const local = utcToZoned(now, DEFAULT_TIMEZONE).time;
  if (local < FROM || local >= UNTIL) return 0;
  const settled = new Date(now.getTime() - SETTLE_MINUTES * 60_000);
  const lastDigest = new Date(now.getTime() - EVERY_HOURS * 60 * 60_000);
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60_000);

  const rows = await deps.db.execute<UnreadRow>(sql`
    select cm.user_id, c.id as conversation_id, count(*)::int as unread,
      max(m.created_at) as newest_at, c.kind, c.title, s.name as shop_name, b.name as business_name,
      (select su.name from messages lm join users su on su.id = lm.sender_id
        where lm.conversation_id = c.id and lm.deleted_at is null and lm.sender_id <> cm.user_id
        order by lm.id desc limit 1) as last_sender,
      (select coalesce(lm.body, '') from messages lm
        where lm.conversation_id = c.id and lm.deleted_at is null and lm.sender_id <> cm.user_id
        order by lm.id desc limit 1) as last_body
    from conversation_members cm
    join users u on u.id = cm.user_id
    join conversations c on c.id = cm.conversation_id
    join messages m on m.conversation_id = cm.conversation_id
    left join shops s on s.id = c.shop_id
    left join businesses b on b.id = c.business_id
    where u.status = 'active'
      and u.email_notifications <> 'off'
      and (u.chat_digest_at is null or u.chat_digest_at < ${lastDigest.toISOString()}::timestamptz)
      and not exists (select 1 from devices d where d.user_id = u.id and d.disabled_at is null and d.platform <> 'web')
      and (cm.muted_until is null or cm.muted_until < ${now.toISOString()}::timestamptz)
      and m.sender_id <> cm.user_id and m.deleted_at is null
      and (cm.last_read_message_id is null or m.id > cm.last_read_message_id)
      and m.created_at < ${settled.toISOString()}::timestamptz
      and m.created_at > greatest(coalesce(u.chat_digest_at, ${weekAgo.toISOString()}::timestamptz), ${weekAgo.toISOString()}::timestamptz)
    group by cm.user_id, c.id, s.name, b.name
  `);

  const byUser = new Map<string, UnreadRow[]>();
  for (const r of rows) byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r]);

  let sent = 0;
  for (const [userId, chats] of byUser) {
    const [person] = await deps.db
      .select({ name: users.name, email: users.email, lastActiveAt: users.lastActiveAt })
      .from(users)
      .where(eq(users.id, userId));
    if (!person) continue;
    const newest = Math.max(...chats.map((c) => Date.parse(String(c.newest_at))));
    // Been on the website since the newest arrived: they've seen the unread count.
    if (person.lastActiveAt && person.lastActiveAt.getTime() > newest) continue;
    // Direct chats are named after the other person.
    const titled = chats
      .sort((a, b) => Date.parse(String(b.newest_at)) - Date.parse(String(a.newest_at)))
      .map((c) => ({
        name:
          c.kind === 'direct'
            ? c.last_sender
            : c.kind === 'location'
              ? (c.shop_name ?? 'Shop chat')
              : c.kind === 'business'
                ? (c.business_name ?? 'Business chat')
                : (c.title ?? 'Group chat'),
        unread: Number(c.unread),
        latest: `${c.last_sender}: ${c.last_body || '📎 an attachment'}`,
        conversationId: c.conversation_id,
      }));
    await deps.db.update(users).set({ chatDigestAt: now }).where(eq(users.id, userId));
    try {
      await deps.mailer.send(
        chatDigestEmail({
          to: person.email,
          name: person.name,
          chats: titled,
          link: `${deps.webOrigin}/messages`,
          settingsLink: `${deps.webOrigin}/profile`,
        }),
      );
      sent++;
    } catch (err) {
      deps.log.warn({ err, userId }, 'chat digest email failed');
    }
  }
  return sent;
}
