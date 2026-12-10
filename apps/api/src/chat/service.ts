import type {
  AttachmentDto,
  ConversationDto,
  ConversationKind,
  ConversationMemberDto,
  CreateGroupRequest,
  MessageDto,
  MessagePage,
} from '@lemonfizz/shared';
import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { Actor } from '../access/actor';
import type { AppContext, RealtimeApi } from '../context';
import { attachments, conversationMembers, conversations, messages, users } from '../db/schema';
import { attachmentsFor } from '../files/routes';
import { badRequest, forbidden, notFound } from '../lib/errors';
import { newId } from '../lib/ids';

type MessageRow = {
  id: string;
  conversationId: string;
  senderId: string;
  senderName: string;
  body: string;
  clientId: string | null;
  createdAt: Date;
  editedAt: Date | null;
};

const iso = (d: Date | string | null) => (d === null ? null : new Date(d).toISOString());

export function toMessageDto(row: MessageRow, files: AttachmentDto[] = []): MessageDto {
  return {
    id: row.id,
    conversationId: row.conversationId,
    sender: { id: row.senderId, name: row.senderName },
    body: row.body,
    attachments: files,
    clientId: row.clientId,
    createdAt: new Date(row.createdAt).toISOString(),
    editedAt: iso(row.editedAt),
  };
}

const messageColumns = {
  id: messages.id,
  conversationId: messages.conversationId,
  senderId: messages.senderId,
  senderName: users.name,
  body: messages.body,
  clientId: messages.clientId,
  createdAt: messages.createdAt,
  editedAt: messages.editedAt,
};

export class ChatService {
  constructor(
    private readonly ctx: AppContext,
    private readonly realtime: RealtimeApi,
  ) {}

  private get db() {
    return this.ctx.db;
  }

  /** Message DTOs with their attachments. */
  private async withFiles(rows: MessageRow[]): Promise<MessageDto[]> {
    const files = await attachmentsFor(
      this.db,
      this.ctx.fileLinks,
      rows.map((r) => r.id),
    );
    return rows.map((r) => toMessageDto(r, files.get(r.id)));
  }

  /** All conversations the actor belongs to, newest activity first, with unread counts. */
  async list(actor: Actor, onlyId?: string): Promise<ConversationDto[]> {
    const rows = await this.db.execute<{
      id: string;
      kind: ConversationKind;
      title: string | null;
      shop_id: string | null;
      business_id: string | null;
      only_admins_post: boolean;
      shop_name: string | null;
      business_name: string | null;
      other_name: string | null;
      member_count: number;
      last_read_message_id: string | null;
      muted_until: Date | null;
      unread_count: number;
      lm_id: string | null;
      lm_sender_id: string | null;
      lm_sender_name: string | null;
      lm_body: string | null;
      lm_client_id: string | null;
      lm_created_at: Date | null;
      lm_edited_at: Date | null;
    }>(sql`
      select c.id, c.kind, c.title, c.shop_id, c.business_id, c.only_admins_post,
             s.name as shop_name, b.name as business_name,
             (select u.name from conversation_members om join users u on u.id = om.user_id
               where om.conversation_id = c.id and om.user_id <> ${actor.id} limit 1) as other_name,
             (select count(*)::int from conversation_members mc where mc.conversation_id = c.id) as member_count,
             cm.last_read_message_id, cm.muted_until,
             (select count(*)::int from messages um
               where um.conversation_id = c.id and um.deleted_at is null and um.sender_id <> ${actor.id}
                 and (cm.last_read_message_id is null or um.id > cm.last_read_message_id)) as unread_count,
             lm.id as lm_id, lm.sender_id as lm_sender_id, lu.name as lm_sender_name, lm.body as lm_body,
             lm.client_id as lm_client_id, lm.created_at as lm_created_at, lm.edited_at as lm_edited_at
        from conversation_members cm
        join conversations c on c.id = cm.conversation_id
        left join shops s on s.id = c.shop_id
        left join businesses b on b.id = c.business_id
        left join lateral (
          select * from messages m where m.conversation_id = c.id and m.deleted_at is null
          order by m.id desc limit 1
        ) lm on true
        left join users lu on lu.id = lm.sender_id
       where cm.user_id = ${actor.id} ${onlyId ? sql`and c.id = ${onlyId}` : sql``}
       order by coalesce(c.last_message_at, c.created_at) desc
    `);

    const lastFiles = await attachmentsFor(
      this.db,
      this.ctx.fileLinks,
      rows.flatMap((r) => (r.lm_id ? [r.lm_id] : [])),
    );
    return rows.map((r) => {
      const title =
        r.kind === 'location'
          ? (r.shop_name ?? 'Shop')
          : r.kind === 'business'
            ? (r.business_name ?? 'Business')
            : r.kind === 'direct'
              ? (r.other_name ?? 'Direct message')
              : (r.title ?? 'Group');
      return {
        id: r.id,
        kind: r.kind,
        title,
        shopId: r.shop_id,
        businessId: r.business_id,
        memberCount: r.member_count,
        canPost: !r.only_admins_post || actor.isAdmin,
        unreadCount: r.unread_count,
        lastReadMessageId: r.last_read_message_id,
        mutedUntil: iso(r.muted_until),
        lastMessage:
          r.lm_id && r.lm_sender_id && r.lm_created_at
            ? toMessageDto(
                {
                  id: r.lm_id,
                  conversationId: r.id,
                  senderId: r.lm_sender_id,
                  senderName: r.lm_sender_name ?? '',
                  body: r.lm_body ?? '',
                  clientId: r.lm_client_id,
                  createdAt: r.lm_created_at,
                  editedAt: r.lm_edited_at,
                },
                lastFiles.get(r.lm_id),
              )
            : null,
      };
    });
  }

  async get(actor: Actor, conversationId: string): Promise<ConversationDto> {
    const [conversation] = await this.list(actor, conversationId);
    if (!conversation) throw notFound('Conversation not found');
    return conversation;
  }

  async memberIds(conversationId: string): Promise<string[]> {
    const rows = await this.db
      .select({ userId: conversationMembers.userId })
      .from(conversationMembers)
      .where(eq(conversationMembers.conversationId, conversationId));
    return rows.map((r) => r.userId);
  }

  async members(actor: Actor, conversationId: string): Promise<ConversationMemberDto[]> {
    await this.get(actor, conversationId);
    const rows = await this.db
      .select({
        id: users.id,
        name: users.name,
        lastReadMessageId: conversationMembers.lastReadMessageId,
        lastReadAt: conversationMembers.lastReadAt,
      })
      .from(conversationMembers)
      .innerJoin(users, eq(users.id, conversationMembers.userId))
      .where(eq(conversationMembers.conversationId, conversationId))
      .orderBy(asc(users.name));
    return rows.map((r) => ({
      user: { id: r.id, name: r.name },
      lastReadMessageId: r.lastReadMessageId,
      lastReadAt: iso(r.lastReadAt),
    }));
  }

  async messages(
    actor: Actor,
    conversationId: string,
    page: { before?: string; after?: string; limit: number },
  ): Promise<MessagePage> {
    await this.get(actor, conversationId);
    const base = and(eq(messages.conversationId, conversationId), isNull(messages.deletedAt));

    if (page.after) {
      // Catch-up after a reconnect: oldest first.
      const rows = await this.db
        .select(messageColumns)
        .from(messages)
        .innerJoin(users, eq(users.id, messages.senderId))
        .where(and(base, gt(messages.id, page.after)))
        .orderBy(asc(messages.id))
        .limit(page.limit);
      return { messages: await this.withFiles(rows), nextBefore: null };
    }

    const rows = await this.db
      .select(messageColumns)
      .from(messages)
      .innerJoin(users, eq(users.id, messages.senderId))
      .where(page.before ? and(base, lt(messages.id, page.before)) : base)
      .orderBy(desc(messages.id))
      .limit(page.limit + 1);
    const hasMore = rows.length > page.limit;
    const slice = rows.slice(0, page.limit).reverse();
    return {
      messages: await this.withFiles(slice),
      nextBefore: hasMore ? (slice[0]?.id ?? null) : null,
    };
  }

  /**
   * Sends a message, with any files the sender uploaded for it. Idempotent on (sender, clientId):
   * retrying returns the original. Persist first, then fan out over realtime, then queue push
   * notifications.
   */
  async send(
    actor: Actor,
    conversationId: string,
    input: { body: string; clientId: string; attachmentIds?: string[] },
  ): Promise<MessageDto> {
    const conversation = await this.get(actor, conversationId);
    if (!conversation.canPost) throw forbidden('Only admins can post in this chat');

    const now = new Date();
    const id = newId();
    const fileIds = [...new Set(input.attachmentIds ?? [])];
    const inserted = await this.db.transaction(async (tx) => {
      const rows = await tx
        .insert(messages)
        .values({
          id,
          conversationId,
          senderId: actor.id,
          body: input.body,
          clientId: input.clientId,
          createdAt: now,
        })
        .onConflictDoNothing({ target: [messages.senderId, messages.clientId] })
        .returning({ id: messages.id });
      if (rows.length === 0) return rows;
      for (const [position, fileId] of fileIds.entries()) {
        const attached = await tx
          .update(attachments)
          .set({ messageId: id, position, attachedAt: now })
          .where(
            and(
              eq(attachments.id, fileId),
              eq(attachments.uploaderId, actor.id),
              isNull(attachments.messageId),
            ),
          )
          .returning({ id: attachments.id });
        if (attached.length === 0) {
          throw badRequest('One of the files is no longer available. Remove it and try again.');
        }
      }
      return rows;
    });

    if (inserted.length === 0) {
      const [existing] = await this.db
        .select(messageColumns)
        .from(messages)
        .innerJoin(users, eq(users.id, messages.senderId))
        .where(and(eq(messages.senderId, actor.id), eq(messages.clientId, input.clientId)))
        .limit(1);
      if (!existing || existing.conversationId !== conversationId) throw badRequest('clientId already used');
      const [dto] = await this.withFiles([existing]);
      if (!dto) throw new Error('message vanished');
      return dto;
    }

    await this.db
      .update(conversations)
      .set({ lastMessageAt: now })
      .where(eq(conversations.id, conversationId));
    await this.db
      .update(conversationMembers)
      .set({ lastReadMessageId: id, lastReadAt: now })
      .where(
        and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.userId, actor.id)),
      );

    const files = fileIds.length ? await attachmentsFor(this.db, this.ctx.fileLinks, [id]) : new Map();
    const dto = toMessageDto(
      {
        id,
        conversationId,
        senderId: actor.id,
        senderName: actor.name,
        body: input.body,
        clientId: input.clientId,
        createdAt: now,
        editedAt: null,
      },
      files.get(id),
    );

    this.realtime.toUsers(await this.memberIds(conversationId), 'message.created', dto);
    const skipUserIds = await this.realtime.focusedUserIds(conversationId);
    await this.ctx.notifyQueue.add('message.created', {
      kind: 'message.created',
      messageId: id,
      skipUserIds,
    });
    return dto;
  }

  async markRead(actor: Actor, conversationId: string, messageId: string): Promise<void> {
    await this.get(actor, conversationId);
    const [message] = await this.db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.conversationId, conversationId)))
      .limit(1);
    if (!message) throw notFound('Message not found');

    const updated = await this.db
      .update(conversationMembers)
      .set({ lastReadMessageId: messageId, lastReadAt: new Date() })
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          eq(conversationMembers.userId, actor.id),
          or(
            isNull(conversationMembers.lastReadMessageId),
            lt(conversationMembers.lastReadMessageId, messageId),
          ),
        ),
      )
      .returning({ userId: conversationMembers.userId });

    if (updated.length) {
      this.realtime.toUsers(await this.memberIds(conversationId), 'conversation.read', {
        conversationId,
        userId: actor.id,
        messageId,
      });
    }
  }

  async mute(actor: Actor, conversationId: string, mutedUntil: string | null): Promise<void> {
    await this.get(actor, conversationId);
    await this.db
      .update(conversationMembers)
      .set({ mutedUntil: mutedUntil ? new Date(mutedUntil) : null })
      .where(
        and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.userId, actor.id)),
      );
  }

  /** Gets or creates the single private chat between the actor and another person. */
  async openDirect(actor: Actor, otherUserId: string): Promise<ConversationDto> {
    if (otherUserId === actor.id) throw badRequest("You can't message yourself");
    const [other] = await this.db
      .select({ id: users.id, status: users.status })
      .from(users)
      .where(eq(users.id, otherUserId))
      .limit(1);
    if (!other || other.status === 'disabled') throw notFound('Person not found');

    const directKey = [actor.id, otherUserId].sort().join(':');
    await this.db
      .insert(conversations)
      .values({ id: newId(), kind: 'direct', directKey, createdBy: actor.id })
      .onConflictDoNothing();
    const [conversation] = await this.db
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.directKey, directKey))
      .limit(1);
    if (!conversation) throw new Error('direct conversation missing after upsert');
    await this.db
      .insert(conversationMembers)
      .values([
        { conversationId: conversation.id, userId: actor.id },
        { conversationId: conversation.id, userId: otherUserId },
      ])
      .onConflictDoNothing();
    return this.get(actor, conversation.id);
  }

  async createGroup(actor: Actor, input: CreateGroupRequest): Promise<ConversationDto> {
    if (actor.scopeOf('chat.manage') === 'none') throw forbidden();
    const memberIds = [...new Set([actor.id, ...input.memberIds])];
    const found = await this.db
      .select({ id: users.id })
      .from(users)
      .where(and(inArray(users.id, memberIds), sql`${users.status} <> 'disabled'`));
    if (found.length !== memberIds.length) throw badRequest('One or more members were not found');

    const id = newId();
    await this.db.insert(conversations).values({
      id,
      kind: 'group',
      title: input.title,
      onlyAdminsPost: input.onlyAdminsPost,
      createdBy: actor.id,
    });
    await this.db
      .insert(conversationMembers)
      .values(memberIds.map((userId) => ({ conversationId: id, userId })));
    this.realtime.toUsers(memberIds, 'conversation.updated', { conversationId: id });
    return this.get(actor, id);
  }

  /** Full-text search across the actor's own chats. */
  async search(actor: Actor, q: string, limit: number): Promise<MessageDto[]> {
    const rows = await this.db
      .select(messageColumns)
      .from(messages)
      .innerJoin(users, eq(users.id, messages.senderId))
      .innerJoin(
        conversationMembers,
        and(
          eq(conversationMembers.conversationId, messages.conversationId),
          eq(conversationMembers.userId, actor.id),
        ),
      )
      .where(
        and(isNull(messages.deletedAt), sql`${messages.search} @@ websearch_to_tsquery('english', ${q})`),
      )
      .orderBy(desc(messages.id))
      .limit(limit);
    return this.withFiles(rows);
  }
}
