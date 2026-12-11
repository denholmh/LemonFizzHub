import {
  attachmentKind,
  messagePreview,
  type NotificationDto,
  type NotificationType,
} from '@lemonfizz/shared';
import type { Job } from 'bullmq';
import { and, asc, eq, gt, inArray, isNull, notInArray, or, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { RealtimeEmitter } from '../context';
import type { Db } from '../db/client';
import {
  attachments,
  businesses,
  conversationMembers,
  conversations,
  devices,
  messages,
  notifications,
  shops,
  users,
} from '../db/schema';
import { newId } from '../lib/ids';
import type { Mailer } from '../mail/mailer';
import { notificationEmail } from '../mail/templates';
import type { PushMessage, PushProvider } from './push';
import type { NotifyJob, NotifyQueue } from './queue';

export interface WorkerContext {
  db: Db;
  push: PushProvider;
  realtime: RealtimeEmitter;
  queue: NotifyQueue;
  log: FastifyBaseLogger;
  /** Emails notifications to people without the phone app; leave out to never email. */
  mailer?: Mailer;
  /** The web app, for links in emails. */
  webOrigin?: string;
}

/** Notifications not worth an email: offers to many people that someone else may take first. */
const NOT_EMAILED = new Set<NotificationType>(['cover.advertised', 'cover.withdrawn', 'system']);

/** The web page a notification opens. */
export function webPathFor(type: string, data: Record<string, unknown>): string {
  if (typeof data.conversationId === 'string') return `/messages/${data.conversationId}`;
  if (type.startsWith('availability.')) return '/shifts?tab=availability';
  if (type === 'renewal.requested') return '/business';
  if (type === 'renewal.answered') return '/rosters?tab=hours';
  if (type === 'agreement.sign_requested') return '/business';
  if (type === 'application.received') return '/businesses/applications';
  if (type === 'document.added' || (type === 'document.expired' && data.forAdmins === true))
    return typeof data.businessId === 'string' ? `/businesses/${data.businessId}` : '/businesses';
  if (type === 'document.expiring' || type === 'document.expired') return '/business';
  if (type === 'agreement.signed' && typeof data.businessId === 'string')
    return `/businesses/${data.businessId}`;
  if (type.startsWith('cover.')) return '/shifts?tab=cover';
  if (type.startsWith('shift.')) return '/shifts';
  if (typeof data.announcementId === 'string') return '/announcements';
  if (typeof data.formAssignmentId === 'string') return '/forms';
  if (typeof data.taskId === 'string') return '/tasks';
  return '/notifications';
}

const RECEIPT_DELAY_MS = 15 * 60_000;
const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Unread chat messages + unread inbox items per user, for the app icon badge. */
async function badgeCounts(db: Db, userIds: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (userIds.length === 0) return counts;
  const rows = await db.execute<{ user_id: string; n: number }>(sql`
    select u.id as user_id,
      (select count(*)::int from conversation_members cm
         join messages m on m.conversation_id = cm.conversation_id
        where cm.user_id = u.id and m.sender_id <> u.id and m.deleted_at is null
          and (cm.last_read_message_id is null or m.id > cm.last_read_message_id))
      + (select count(*)::int from notifications n where n.user_id = u.id and n.read_at is null) as n
    from users u where u.id in ${userIds}
  `);
  for (const r of rows) counts.set(r.user_id, r.n);
  return counts;
}

async function deliver(ctx: WorkerContext, messagesToSend: PushMessage[]) {
  if (messagesToSend.length === 0) return;
  const tickets = await ctx.push.send(messagesToSend);
  const gone = tickets.filter((t) => t.status === 'error' && t.deviceGone).map((t) => t.token);
  if (gone.length) {
    await ctx.db.update(devices).set({ disabledAt: new Date() }).where(inArray(devices.pushToken, gone));
  }
  for (const t of tickets) {
    if (t.status === 'error' && !t.deviceGone)
      ctx.log.warn({ token: t.token, message: t.message }, 'push ticket error');
  }
  const receipts: Record<string, string> = {};
  for (const t of tickets) if (t.status === 'ok') receipts[t.receiptId] = t.token;
  if (Object.keys(receipts).length) {
    await ctx.queue.add('push.receipts', { kind: 'push.receipts', receipts }, { delay: RECEIPT_DELAY_MS });
  }
}

async function activeDevices(db: Db, userIds: string[]) {
  if (userIds.length === 0) return [];
  return db
    .select({ userId: devices.userId, token: devices.pushToken, platform: devices.platform })
    .from(devices)
    .where(and(inArray(devices.userId, userIds), isNull(devices.disabledAt)));
}

async function onMessageCreated(ctx: WorkerContext, job: Extract<NotifyJob, { kind: 'message.created' }>) {
  const [row] = await ctx.db
    .select({
      message: messages,
      senderName: users.name,
      kind: conversations.kind,
      title: conversations.title,
      shopName: shops.name,
      businessName: businesses.name,
    })
    .from(messages)
    .innerJoin(users, eq(users.id, messages.senderId))
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .leftJoin(shops, eq(shops.id, conversations.shopId))
    .leftJoin(businesses, eq(businesses.id, conversations.businessId))
    .where(eq(messages.id, job.messageId))
    .limit(1);
  if (!row || row.message.deletedAt) return;

  const now = new Date();
  const excluded = [row.message.senderId, ...job.skipUserIds];
  const recipients = await ctx.db
    .select({ userId: conversationMembers.userId })
    .from(conversationMembers)
    .innerJoin(users, eq(users.id, conversationMembers.userId))
    .where(
      and(
        eq(conversationMembers.conversationId, row.message.conversationId),
        notInArray(conversationMembers.userId, excluded),
        or(isNull(conversationMembers.mutedUntil), gt(sql`now()`, conversationMembers.mutedUntil)),
        sql`${users.status} <> 'disabled'`,
        // Only people who have read up to before this message still need telling.
        or(
          isNull(conversationMembers.lastReadMessageId),
          sql`${conversationMembers.lastReadMessageId} < ${row.message.id}`,
        ),
      ),
    );
  const recipientIds = recipients.map((r) => r.userId);
  const targets = await activeDevices(ctx.db, recipientIds);
  if (targets.length === 0) return;

  const badges = await badgeCounts(ctx.db, recipientIds);
  const isDirect = row.kind === 'direct';
  const title = isDirect
    ? row.senderName
    : row.kind === 'location'
      ? (row.shopName ?? 'Shop chat')
      : row.kind === 'business'
        ? (row.businessName ?? 'Business chat')
        : (row.title ?? 'Group chat');
  // A photo with no words still needs a line: "📎 Photo", "📎 roster.pdf".
  const files = row.message.body
    ? []
    : await ctx.db
        .select({ fileName: attachments.fileName, contentType: attachments.contentType })
        .from(attachments)
        .where(eq(attachments.messageId, row.message.id))
        .orderBy(asc(attachments.position));
  const text = messagePreview({
    body: row.message.body,
    attachments: files.map((f) => ({ fileName: f.fileName, kind: attachmentKind(f.contentType) })),
  });
  const body = truncate(isDirect ? text : `${row.senderName}: ${text}`, 180);

  await deliver(
    ctx,
    targets.map((d) => ({
      token: d.token,
      title,
      body,
      channelId: 'messages',
      badge: badges.get(d.userId),
      data: { type: 'message', conversationId: row.message.conversationId, messageId: row.message.id },
    })),
  );
  ctx.log.debug(
    { messageId: row.message.id, devices: targets.length, at: now.toISOString() },
    'message push sent',
  );
}

async function onNotify(ctx: WorkerContext, job: Extract<NotifyJob, { kind: 'notify' }>) {
  const userIds = [...new Set(job.userIds)];
  if (userIds.length === 0) return;
  const createdAt = new Date();
  const rows = userIds.map((userId) => ({
    id: newId(),
    userId,
    type: job.type,
    title: job.title,
    body: job.body,
    data: job.data ?? {},
    createdAt,
  }));
  await ctx.db.insert(notifications).values(rows);

  for (const r of rows) {
    const dto: NotificationDto = {
      id: r.id,
      type: r.type as NotificationType,
      title: r.title,
      body: r.body,
      data: r.data,
      createdAt: createdAt.toISOString(),
      readAt: null,
    };
    ctx.realtime.toUsers([r.userId], 'notification.created', dto);
  }

  const targets = await activeDevices(ctx.db, userIds);
  const badges = await badgeCounts(ctx.db, userIds);
  const byUser = new Map(rows.map((r) => [r.userId, r.id]));
  await deliver(
    ctx,
    targets.map((d) => ({
      token: d.token,
      title: job.title,
      body: truncate(job.body, 180),
      channelId: job.type.startsWith('shift.') || job.type.startsWith('cover.') ? 'roster' : 'default',
      badge: badges.get(d.userId),
      data: { type: job.type, notificationId: byUser.get(d.userId), ...job.data },
    })),
  );
  await emailNotification(
    ctx,
    job,
    userIds,
    new Set(targets.filter((d) => d.platform !== 'web').map((d) => d.userId)),
  );
}

/**
 * Emails the notification to people who'd otherwise miss it: those without the phone app (unless
 * they've said never), and those who asked for emails as well. One email per notification; a
 * failed email is logged, never retried, since the inbox has it anyway.
 */
async function emailNotification(
  ctx: WorkerContext,
  job: Extract<NotifyJob, { kind: 'notify' }>,
  userIds: string[],
  withApp: Set<string>,
) {
  const { mailer, webOrigin } = ctx;
  if (!mailer || !webOrigin || NOT_EMAILED.has(job.type)) return;
  const people = await ctx.db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      pref: users.emailNotifications,
      status: users.status,
    })
    .from(users)
    .where(inArray(users.id, userIds));
  const link = `${webOrigin}${webPathFor(job.type, job.data ?? {})}`;
  for (const p of people) {
    if (p.status === 'disabled' || p.pref === 'off') continue;
    if (p.pref === 'auto' && withApp.has(p.id)) continue;
    try {
      await mailer.send(
        notificationEmail({
          to: p.email,
          name: p.name,
          title: job.title,
          body: job.body,
          link,
          settingsLink: `${webOrigin}/profile`,
          reason: p.pref === 'always' ? 'asked' : 'no_app',
        }),
      );
    } catch (err) {
      ctx.log.warn({ err, userId: p.id, type: job.type }, 'notification email failed');
    }
  }
}

async function onReceipts(ctx: WorkerContext, job: Extract<NotifyJob, { kind: 'push.receipts' }>) {
  const results = await ctx.push.receipts(Object.keys(job.receipts));
  const gone = results
    .filter((r) => r.status === 'error' && r.deviceGone)
    .map((r) => job.receipts[r.receiptId])
    .filter((t): t is string => Boolean(t));
  if (gone.length) {
    await ctx.db.update(devices).set({ disabledAt: new Date() }).where(inArray(devices.pushToken, gone));
  }
}

export function createProcessor(ctx: WorkerContext) {
  return async (job: Job<NotifyJob>) => {
    const data = job.data;
    switch (data.kind) {
      case 'message.created':
        return onMessageCreated(ctx, data);
      case 'notify':
        return onNotify(ctx, data);
      case 'push.receipts':
        return onReceipts(ctx, data);
    }
  };
}
