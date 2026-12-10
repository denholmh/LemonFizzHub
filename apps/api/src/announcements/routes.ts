import {
  type AnnouncementDto,
  type AnnouncementState,
  type AudienceDto,
  type AudienceKind,
  announcementSchema,
  type ReceiptDto,
  type SentAnnouncementDto,
} from '@lemonfizz/shared';
import { and, desc, eq, gt, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Actor } from '../access/actor';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import type { DbOrTx } from '../db/client';
import {
  announcementReceipts,
  announcements,
  announcementTargets,
  businesses,
  businessMembers,
  businessShops,
  groupMembers,
  groups,
  shops,
  users,
} from '../db/schema';
import { attachmentsOf, removeStored, setAttachments, storageKeysOf } from '../files/routes';
import { badRequest, conflict, forbidden, notFound, parse } from '../lib/errors';
import { newId } from '../lib/ids';
import type { NotifyQueue } from '../notifications/queue';
import { notifyUsers } from '../rostering/common';

const idParams = z.object({ id: z.uuid() });
type Target = { kind: AudienceKind; id: string | null };
type AnnouncementRow = typeof announcements.$inferSelect;

const PUBLISH = 'announcements.publish' as const;

/**
 * Whether the actor may send to every target. Shops and businesses need the permission at that
 * shop (for a business, at a shop it trades at); everyone, groups and single people need it
 * at every shop.
 */
async function mayTarget(db: DbOrTx, actor: Actor, audience: Target[]): Promise<boolean> {
  if (actor.can(PUBLISH, null)) return true;
  for (const t of audience) {
    if (t.kind === 'shop') {
      if (!actor.can(PUBLISH, t.id)) return false;
    } else if (t.kind === 'business') {
      const trading = await db
        .select({ shopId: businessShops.shopId })
        .from(businessShops)
        .where(eq(businessShops.businessId, t.id ?? ''));
      if (!trading.some((s) => actor.can(PUBLISH, s.shopId))) return false;
    } else {
      return false;
    }
  }
  return true;
}

/** Everyone an audience reaches, leaving out anyone whose sign-in is turned off. */
export async function recipientsOf(db: DbOrTx, audience: Target[]): Promise<Set<string>> {
  const out = new Set<string>();
  const ids = (kind: AudienceKind) => audience.filter((t) => t.kind === kind).map((t) => t.id ?? '');
  if (audience.some((t) => t.kind === 'everyone')) {
    for (const u of await db.select({ id: users.id }).from(users).where(ne(users.status, 'disabled')))
      out.add(u.id);
    return out;
  }
  const add = (rows: { id: string }[]) => {
    for (const r of rows) out.add(r.id);
  };
  if (ids('shop').length) {
    add(
      await db
        .selectDistinct({ id: businessMembers.userId })
        .from(businessShops)
        .innerJoin(businessMembers, eq(businessMembers.businessId, businessShops.businessId))
        .innerJoin(businesses, eq(businesses.id, businessShops.businessId))
        .where(and(inArray(businessShops.shopId, ids('shop')), ne(businesses.status, 'former'))),
    );
  }
  if (ids('business').length) {
    add(
      await db
        .select({ id: businessMembers.userId })
        .from(businessMembers)
        .where(inArray(businessMembers.businessId, ids('business'))),
    );
  }
  if (ids('group').length) {
    add(
      await db
        .select({ id: groupMembers.userId })
        .from(groupMembers)
        .where(inArray(groupMembers.groupId, ids('group'))),
    );
  }
  for (const id of ids('person')) out.add(id);
  if (out.size === 0) return out;
  const active = await db
    .select({ id: users.id })
    .from(users)
    .where(and(inArray(users.id, [...out]), ne(users.status, 'disabled')));
  return new Set(active.map((u) => u.id));
}

const preview = (body: string) => (body.length > 160 ? `${body.slice(0, 157).trimEnd()}…` : body);

/**
 * Sends announcements whose time has come: one receipt per recipient and a notification each.
 * Safe to run from several places at once; each announcement is sent once.
 */
export async function sendDueAnnouncements(
  deps: { db: DbOrTx; notifyQueue: NotifyQueue },
  now = new Date(),
): Promise<number> {
  const due = await deps.db
    .select()
    .from(announcements)
    .where(
      and(
        isNull(announcements.sentAt),
        isNotNull(announcements.publishAt),
        lte(announcements.publishAt, now),
      ),
    );
  let sent = 0;
  for (const a of due) {
    const claimed = await deps.db
      .update(announcements)
      .set({ sentAt: now })
      .where(and(eq(announcements.id, a.id), isNull(announcements.sentAt)))
      .returning({ id: announcements.id });
    if (claimed.length === 0) continue;
    const targets = await deps.db
      .select({ kind: announcementTargets.kind, id: announcementTargets.targetId })
      .from(announcementTargets)
      .where(eq(announcementTargets.announcementId, a.id));
    const recipients = [...(await recipientsOf(deps.db, targets))].filter((id) => id !== a.authorId);
    if (recipients.length) {
      await deps.db
        .insert(announcementReceipts)
        .values(recipients.map((userId) => ({ announcementId: a.id, userId })))
        .onConflictDoNothing();
      await notifyUsers(deps, recipients, {
        type: a.requiresAck ? 'announcement.acknowledge_required' : 'announcement.published',
        title: a.title,
        body: a.requiresAck ? `Please read and acknowledge. ${preview(a.body)}` : preview(a.body),
        data: { announcementId: a.id },
      });
    }
    sent++;
  }
  return sent;
}

export function announcementRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;

  const audienceOf = async (ids: string[]) => {
    if (ids.length === 0) return new Map<string, Target[]>();
    const rows = await db
      .select({
        announcementId: announcementTargets.announcementId,
        kind: announcementTargets.kind,
        id: announcementTargets.targetId,
      })
      .from(announcementTargets)
      .where(inArray(announcementTargets.announcementId, ids));
    const out = new Map<string, Target[]>();
    for (const r of rows)
      out.set(r.announcementId, [...(out.get(r.announcementId) ?? []), { kind: r.kind, id: r.id }]);
    return out;
  };

  /** Names for audience targets, looked up across the four kinds. */
  const namesOf = async (targets: Target[]) => {
    const byKind = (k: AudienceKind) => [
      ...new Set(targets.filter((t) => t.kind === k && t.id).map((t) => t.id ?? '')),
    ];
    const names = new Map<string, string>();
    const load = async (rows: Promise<{ id: string; name: string }[]>) => {
      for (const r of await rows) names.set(r.id, r.name);
    };
    if (byKind('shop').length)
      await load(
        db
          .select({ id: shops.id, name: shops.name })
          .from(shops)
          .where(inArray(shops.id, byKind('shop'))),
      );
    if (byKind('group').length)
      await load(
        db
          .select({ id: groups.id, name: groups.name })
          .from(groups)
          .where(inArray(groups.id, byKind('group'))),
      );
    if (byKind('business').length)
      await load(
        db
          .select({ id: businesses.id, name: businesses.name })
          .from(businesses)
          .where(inArray(businesses.id, byKind('business'))),
      );
    if (byKind('person').length)
      await load(
        db
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(inArray(users.id, byKind('person'))),
      );
    return names;
  };

  async function sentDtos(actor: Actor, rows: AnnouncementRow[]): Promise<SentAnnouncementDto[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const audiences = await audienceOf(ids);
    const names = await namesOf([...audiences.values()].flat());
    const counts = await db
      .select({
        id: announcementReceipts.announcementId,
        recipients: sql<number>`count(*)::int`,
        read: sql<number>`count(${announcementReceipts.readAt})::int`,
        acknowledged: sql<number>`count(${announcementReceipts.acknowledgedAt})::int`,
      })
      .from(announcementReceipts)
      .where(inArray(announcementReceipts.announcementId, ids))
      .groupBy(announcementReceipts.announcementId);
    const authors = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(
        inArray(
          users.id,
          rows.map((r) => r.authorId).filter((v): v is string => !!v),
        ),
      );
    const files = await attachmentsOf(db, ctx.fileLinks, 'announcementId', ids);
    const out: SentAnnouncementDto[] = [];
    for (const a of rows) {
      const audience = audiences.get(a.id) ?? [];
      const c = counts.find((x) => x.id === a.id);
      const state: AnnouncementState = a.sentAt ? 'sent' : a.publishAt ? 'scheduled' : 'draft';
      out.push({
        id: a.id,
        title: a.title,
        body: a.body,
        author: authors.find((u) => u.id === a.authorId) ?? null,
        state,
        publishAt: (a.sentAt ?? a.publishAt)?.toISOString() ?? null,
        expiresAt: a.expiresAt?.toISOString() ?? null,
        requiresAck: a.requiresAck,
        pinned: a.pinned,
        audience: audience.map(
          (t): AudienceDto => ({
            kind: t.kind,
            target: t.id ? { id: t.id, name: names.get(t.id) ?? 'Removed' } : null,
          }),
        ),
        recipients: c?.recipients ?? 0,
        read: c?.read ?? 0,
        acknowledged: c?.acknowledged ?? 0,
        canEdit: a.authorId === actor.id || (await mayTarget(db, actor, audience)),
        createdAt: a.createdAt.toISOString(),
        attachments: files.get(a.id) ?? [],
      });
    }
    return out;
  }

  async function loadOwn(actor: Actor, id: string): Promise<{ row: AnnouncementRow; audience: Target[] }> {
    const [row] = await db.select().from(announcements).where(eq(announcements.id, id));
    if (!row) throw notFound('Announcement not found');
    const audience = (await audienceOf([id])).get(id) ?? [];
    if (row.authorId !== actor.id && !(await mayTarget(db, actor, audience))) throw forbidden();
    return { row, audience };
  }

  // ─── Everyone ──────────────────────────────────────────────────────────

  /** What the viewer has been sent and that hasn't expired: pinned first, then newest. */
  app.get('/announcements', async (req): Promise<AnnouncementDto[]> => {
    const actor = requireActor(req);
    const rows = await db
      .select({ a: announcements, r: announcementReceipts, authorName: users.name })
      .from(announcementReceipts)
      .innerJoin(announcements, eq(announcements.id, announcementReceipts.announcementId))
      .leftJoin(users, eq(users.id, announcements.authorId))
      .where(
        and(
          eq(announcementReceipts.userId, actor.id),
          isNotNull(announcements.sentAt),
          or(isNull(announcements.expiresAt), gt(announcements.expiresAt, new Date())),
        ),
      )
      .orderBy(desc(announcements.pinned), desc(announcements.sentAt))
      .limit(100);
    const files = await attachmentsOf(
      db,
      ctx.fileLinks,
      'announcementId',
      rows.map(({ a }) => a.id),
    );
    return rows.map(({ a, r, authorName }) => ({
      id: a.id,
      title: a.title,
      body: a.body,
      author: a.authorId ? { id: a.authorId, name: authorName ?? '' } : null,
      publishedAt: (a.sentAt ?? a.createdAt).toISOString(),
      expiresAt: a.expiresAt?.toISOString() ?? null,
      requiresAck: a.requiresAck,
      pinned: a.pinned,
      readAt: r.readAt?.toISOString() ?? null,
      acknowledgedAt: r.acknowledgedAt?.toISOString() ?? null,
      attachments: files.get(a.id) ?? [],
    }));
  });

  const markReceipt =
    (field: 'readAt' | 'acknowledgedAt') => async (req: FastifyRequest, reply: FastifyReply) => {
      const actor = requireActor(req);
      const { id } = parse(idParams, req.params);
      const now = new Date();
      const set =
        field === 'acknowledgedAt'
          ? { acknowledgedAt: now, readAt: sql`coalesce(${announcementReceipts.readAt}, now())` }
          : { readAt: now };
      const done = await db
        .update(announcementReceipts)
        .set(set)
        .where(
          and(
            eq(announcementReceipts.announcementId, id),
            eq(announcementReceipts.userId, actor.id),
            isNull(announcementReceipts[field]),
          ),
        )
        .returning({ id: announcementReceipts.announcementId });
      if (done.length === 0) {
        const [exists] = await db
          .select({ id: announcementReceipts.announcementId })
          .from(announcementReceipts)
          .where(and(eq(announcementReceipts.announcementId, id), eq(announcementReceipts.userId, actor.id)));
        if (!exists) throw notFound('Announcement not found');
      }
      return reply.code(204).send();
    };
  app.post('/announcements/:id/read', markReceipt('readAt'));
  app.post('/announcements/:id/acknowledge', markReceipt('acknowledgedAt'));

  // ─── Publishers ────────────────────────────────────────────────────────

  /** Drafts, scheduled and sent announcements the viewer wrote or could have sent. */
  app.get('/announcements/sent', async (req): Promise<SentAnnouncementDto[]> => {
    const actor = requireActor(req);
    if (actor.scopeOf(PUBLISH) === 'none') throw forbidden();
    const rows = await db.select().from(announcements).orderBy(desc(announcements.createdAt)).limit(200);
    return (await sentDtos(actor, rows)).filter((a) => a.canEdit);
  });

  app.post('/announcements', async (req, reply) => {
    const actor = requireActor(req);
    if (actor.scopeOf(PUBLISH) === 'none') throw forbidden();
    const input = parse(announcementSchema, req.body);
    if (!(await mayTarget(db, actor, input.audience))) {
      throw forbidden(
        'You can only send announcements to shops, and businesses at shops, where you publish them',
      );
    }
    const id = newId();
    const dropped = await db.transaction(async (tx) => {
      await tx.insert(announcements).values({
        id,
        title: input.title,
        body: input.body,
        authorId: actor.id,
        publishAt:
          input.send === 'draft' ? null : input.send === 'now' ? new Date() : new Date(input.publishAt ?? ''),
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
        requiresAck: input.requiresAck,
        pinned: input.pinned,
      });
      await tx
        .insert(announcementTargets)
        .values(
          input.audience.map((t) => ({ id: newId(), announcementId: id, kind: t.kind, targetId: t.id })),
        );
      return setAttachments(tx, actor.id, { column: 'announcementId', id }, input.attachmentIds);
    });
    await removeStored(ctx.files, dropped);
    if (input.send === 'now') await sendDueAnnouncements(ctx);
    const [row] = await db.select().from(announcements).where(eq(announcements.id, id));
    const [dto] = await sentDtos(actor, row ? [row] : []);
    return reply.code(201).send(dto);
  });

  /** Change a draft or scheduled announcement. Sent ones are final; delete and send again. */
  app.put('/announcements/:id', async (req): Promise<SentAnnouncementDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(announcementSchema, req.body);
    const { row } = await loadOwn(actor, id);
    if (row.sentAt) throw conflict("It's already been sent. Delete it and send a new one instead.");
    if (!(await mayTarget(db, actor, input.audience))) throw forbidden();
    const dropped = await db.transaction(async (tx) => {
      await tx
        .update(announcements)
        .set({
          title: input.title,
          body: input.body,
          publishAt:
            input.send === 'draft'
              ? null
              : input.send === 'now'
                ? new Date()
                : new Date(input.publishAt ?? ''),
          expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
          requiresAck: input.requiresAck,
          pinned: input.pinned,
          updatedAt: new Date(),
        })
        .where(eq(announcements.id, id));
      await tx.delete(announcementTargets).where(eq(announcementTargets.announcementId, id));
      await tx
        .insert(announcementTargets)
        .values(
          input.audience.map((t) => ({ id: newId(), announcementId: id, kind: t.kind, targetId: t.id })),
        );
      return setAttachments(tx, actor.id, { column: 'announcementId', id }, input.attachmentIds);
    });
    await removeStored(ctx.files, dropped);
    if (input.send === 'now') await sendDueAnnouncements(ctx);
    const [fresh] = await db.select().from(announcements).where(eq(announcements.id, id));
    const [dto] = await sentDtos(actor, fresh ? [fresh] : []);
    if (!dto) throw notFound();
    return dto;
  });

  /** Removes it, from everyone's list too. */
  app.delete('/announcements/:id', async (req, reply) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    await loadOwn(actor, id);
    const keys = await storageKeysOf(db, 'announcementId', id);
    await db.delete(announcements).where(eq(announcements.id, id));
    await removeStored(ctx.files, keys);
    return reply.code(204).send();
  });

  /** Who it went to, and who has read and acknowledged it. */
  app.get('/announcements/:id/receipts', async (req): Promise<ReceiptDto[]> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const { row } = await loadOwn(actor, id);
    if (!row.sentAt) throw badRequest("It hasn't been sent yet");
    const rows = await db
      .select({ r: announcementReceipts, name: users.name })
      .from(announcementReceipts)
      .innerJoin(users, eq(users.id, announcementReceipts.userId))
      .where(eq(announcementReceipts.announcementId, id))
      .orderBy(users.name);
    return rows.map(({ r, name }) => ({
      user: { id: r.userId, name },
      readAt: r.readAt?.toISOString() ?? null,
      acknowledgedAt: r.acknowledgedAt?.toISOString() ?? null,
    }));
  });
}
