import multipart from '@fastify/multipart';
import { type AttachmentDto, attachmentKind } from '@lemonfizz/shared';
import { and, asc, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import type { Db, DbOrTx } from '../db/client';
import { attachments } from '../db/schema';
import { badRequest, HttpError, notFound, parse } from '../lib/errors';
import { newId } from '../lib/ids';
import type { FileLinks } from './sign';
import { cleanFileName, extensionFor, sniffContentType } from './sniff';
import { type FileStore, storageKeyFor } from './store';

/** Uploads someone can have waiting to be sent at once. */
const MAX_PENDING = 40;
/** What one person can upload in a day, so a slip of the finger can't fill the server's disk. */
const DAILY_BYTES = 1024 * 1024 * 1024;
/** Uploads never sent are removed after this long. */
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

type AttachmentRow = typeof attachments.$inferSelect;

/** Uploaded but not yet part of a message, announcement, article, agreement or business document. */
export const unowned = () =>
  and(
    isNull(attachments.messageId),
    isNull(attachments.announcementId),
    isNull(attachments.articleId),
    isNull(attachments.agreementId),
    isNull(attachments.businessDocumentId),
    isNull(attachments.shopPlanId),
  );

type OwnerColumn = 'announcementId' | 'articleId' | 'agreementId' | 'businessDocumentId' | 'shopPlanId';

export function toAttachmentDto(row: AttachmentRow, links: FileLinks): AttachmentDto {
  return {
    id: row.id,
    fileName: row.fileName,
    contentType: row.contentType,
    size: row.sizeBytes,
    kind: attachmentKind(row.contentType),
    width: row.width,
    height: row.height,
    url: links.url(row.id),
  };
}

/** Attachments for each message, in order. Callers have already checked the viewer may see the messages. */
export async function attachmentsFor(
  db: Db,
  links: FileLinks,
  messageIds: string[],
): Promise<Map<string, AttachmentDto[]>> {
  const byMessage = new Map<string, AttachmentDto[]>();
  if (messageIds.length === 0) return byMessage;
  const rows = await db
    .select()
    .from(attachments)
    .where(inArray(attachments.messageId, [...new Set(messageIds)]))
    .orderBy(asc(attachments.messageId), asc(attachments.position));
  for (const row of rows) {
    if (!row.messageId) continue;
    const list = byMessage.get(row.messageId) ?? [];
    list.push(toAttachmentDto(row, links));
    byMessage.set(row.messageId, list);
  }
  return byMessage;
}

/** Attachments of announcements or articles, in order, keyed by their owner. */
export async function attachmentsOf(
  db: DbOrTx,
  links: FileLinks,
  column: OwnerColumn,
  ids: string[],
): Promise<Map<string, AttachmentDto[]>> {
  const out = new Map<string, AttachmentDto[]>();
  if (ids.length === 0) return out;
  const rows = await db
    .select()
    .from(attachments)
    .where(inArray(attachments[column], [...new Set(ids)]))
    .orderBy(asc(attachments.position));
  for (const row of rows) {
    const owner = row[column];
    if (!owner) continue;
    out.set(owner, [...(out.get(owner) ?? []), toAttachmentDto(row, links)]);
  }
  return out;
}

/**
 * Makes an announcement's or article's files exactly these, in this order: new ones must be the
 * editor's own unsent uploads; files left out are deleted. Returns the storage keys to remove once
 * the transaction has committed.
 */
export async function setAttachments(
  tx: DbOrTx,
  uploaderId: string,
  owner: { column: OwnerColumn; id: string },
  ids: string[],
): Promise<string[]> {
  const wanted = [...new Set(ids)];
  const current = await tx.select().from(attachments).where(eq(attachments[owner.column], owner.id));
  const dropped = current.filter((a) => !wanted.includes(a.id));
  if (dropped.length) {
    await tx.delete(attachments).where(
      inArray(
        attachments.id,
        dropped.map((a) => a.id),
      ),
    );
  }
  const now = new Date();
  for (const [position, id] of wanted.entries()) {
    const kept = current.some((a) => a.id === id);
    const updated = await tx
      .update(attachments)
      .set(kept ? { position } : { [owner.column]: owner.id, position, attachedAt: now })
      .where(
        kept
          ? eq(attachments.id, id)
          : and(eq(attachments.id, id), eq(attachments.uploaderId, uploaderId), unowned()),
      )
      .returning({ id: attachments.id });
    if (updated.length === 0) {
      throw badRequest('One of the files is no longer available. Remove it and try again.');
    }
  }
  return dropped.map((a) => a.storageKey);
}

/** Storage keys of everything an announcement or article holds, to clean up after deleting it. */
export async function storageKeysOf(db: DbOrTx, column: OwnerColumn, id: string): Promise<string[]> {
  const rows = await db
    .select({ key: attachments.storageKey })
    .from(attachments)
    .where(eq(attachments[column], id));
  return rows.map((r) => r.key);
}

export async function removeStored(files: FileStore, keys: string[]) {
  for (const key of keys) await files.remove(key);
}

/** Removes uploads that were never sent. Run by the worker. */
export async function removeStaleUploads(
  ctx: { db: Db; files: FileStore },
  now = new Date(),
): Promise<number> {
  const stale = await ctx.db
    .delete(attachments)
    .where(and(unowned(), lt(attachments.createdAt, new Date(now.getTime() - STALE_AFTER_MS))))
    .returning({ storageKey: attachments.storageKey });
  for (const { storageKey } of stale) await ctx.files.remove(storageKey);
  return stale.length;
}

const idParams = z.object({ id: z.uuid() });
const linkQuery = z.object({ exp: z.coerce.number().int(), sig: z.string().min(1).max(100) });
const dimension = z.coerce.number().int().min(1).max(20_000).optional().catch(undefined);

/** RFC 6266 filename: a plain ASCII fallback and the real name encoded. */
function disposition(kind: 'inline' | 'attachment', fileName: string) {
  const fallback = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/** Parses a single "bytes=a-b" range. Multiple ranges aren't needed by any player we serve. */
function byteRange(header: string | undefined, size: number): { start: number; end: number } | 'bad' | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return 'bad';
  let start: number;
  let end: number;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (suffix === 0) return 'bad';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return 'bad';
  return { start, end };
}

export async function fileRoutes(app: FastifyInstance, ctx: AppContext) {
  const maxBytes = ctx.config.UPLOAD_MAX_MB * 1024 * 1024;
  await app.register(multipart, {
    limits: { fileSize: maxBytes, files: 1, fields: 4, fieldSize: 64, parts: 5 },
  });

  app.post('/files', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const actor = requireActor(req);
    if (!req.isMultipart()) throw badRequest('Send the file as multipart form data');

    const [usage] = await ctx.db
      .select({
        pending: sql<number>`count(*) filter (where ${attachments.messageId} is null and ${attachments.announcementId} is null and ${attachments.articleId} is null)::int`,
        bytes: sql<number>`coalesce(sum(${attachments.sizeBytes}), 0)::bigint`,
      })
      .from(attachments)
      .where(
        and(
          eq(attachments.uploaderId, actor.id),
          gt(attachments.createdAt, new Date(Date.now() - STALE_AFTER_MS)),
        ),
      );
    if ((usage?.pending ?? 0) >= MAX_PENDING) {
      throw new HttpError(429, 'too_many_files', 'Send or remove the files you have waiting first.');
    }
    if (Number(usage?.bytes ?? 0) >= DAILY_BYTES) {
      throw new HttpError(429, 'too_many_files', "You've shared a lot today. Try again tomorrow.");
    }

    const part = await req.file();
    if (!part) throw badRequest('Choose a file');

    const tooLarge = () =>
      new HttpError(413, 'too_large', `Files can be up to ${ctx.config.UPLOAD_MAX_MB} MB.`);
    let received: Awaited<ReturnType<typeof ctx.files.receive>>;
    try {
      received = await ctx.files.receive(part.file);
    } catch (err) {
      if ((err as { code?: string }).code === 'FST_REQ_FILE_TOO_LARGE') throw tooLarge();
      throw err;
    }
    // The upload stops at the limit and is marked cut short, rather than failing.
    if (part.file.truncated) {
      await ctx.files.discard(received.tempKey);
      throw tooLarge();
    }

    let fileName = cleanFileName(part.filename);
    const contentType = received.size > 0 ? sniffContentType(received.head, fileName) : null;
    if (!contentType) {
      await ctx.files.discard(received.tempKey);
      throw new HttpError(
        415,
        'unsupported_file',
        "That kind of file can't be shared here. Photos, videos, PDFs, Word, Excel, PowerPoint and text files can.",
      );
    }
    if (!fileName.includes('.')) fileName = `${fileName}.${extensionFor(contentType)}`;

    // Sizes the app measured, sent before the file. Only kept for images, only for layout.
    const field = (name: string) => {
      const f = part.fields[name];
      return f && !Array.isArray(f) && f.type === 'field' ? f.value : undefined;
    };
    const isImage = attachmentKind(contentType) === 'image';
    const width = isImage ? dimension.parse(field('width')) : undefined;
    const height = isImage ? dimension.parse(field('height')) : undefined;

    const id = newId();
    const storageKey = storageKeyFor(id);
    await ctx.files.keep(received.tempKey, storageKey);
    const [row] = await ctx.db
      .insert(attachments)
      .values({
        id,
        uploaderId: actor.id,
        storageKey,
        fileName,
        contentType,
        sizeBytes: received.size,
        width: width && height ? width : null,
        height: width && height ? height : null,
      })
      .returning();
    if (!row) throw new Error('attachment insert returned nothing');
    return reply.code(201).send(toAttachmentDto(row, ctx.fileLinks));
  });

  // Loaded by <img>, video players and downloads, so no sign-in token: the signed link is the pass.
  app.get(
    '/files/:id',
    { config: { rateLimit: { max: 1200, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { id } = parse(idParams, req.params);
      const { exp, sig } = parse(linkQuery, req.query);
      const left = ctx.fileLinks.check(id, exp, sig);
      if (left === null)
        throw new HttpError(403, 'link_expired', 'This link has run out. Open the message again.');

      const [row] = await ctx.db.select().from(attachments).where(eq(attachments.id, id)).limit(1);
      const size = row ? await ctx.files.size(row.storageKey) : null;
      if (!row || size === null) {
        if (row) req.log.warn({ attachmentId: id }, 'attachment file missing from storage');
        throw notFound('File not found');
      }

      const kind = attachmentKind(row.contentType);
      reply
        .header('content-type', row.contentType)
        .header(
          'content-disposition',
          // PDFs download and open in the device's viewer: browsers won't show one in a sandboxed page.
          disposition(kind === 'image' || kind === 'video' ? 'inline' : 'attachment', row.fileName),
        )
        // Never run as a page, whatever is inside.
        .header('content-security-policy', "default-src 'none'; img-src 'self'; media-src 'self'; sandbox")
        // The web app is on another origin; the signed link already limits who has it.
        .header('cross-origin-resource-policy', 'cross-origin')
        .header('cache-control', `private, max-age=${left}`)
        .header('etag', `"${row.id}"`)
        .header('accept-ranges', 'bytes');

      if (req.headers['if-none-match'] === `"${row.id}"`) return reply.code(304).send();

      const range = byteRange(req.headers.range, size);
      if (range === 'bad') {
        return reply.code(416).header('content-range', `bytes */${size}`).send();
      }
      if (range) {
        return reply
          .code(206)
          .header('content-range', `bytes ${range.start}-${range.end}/${size}`)
          .header('content-length', range.end - range.start + 1)
          .send(ctx.files.read(row.storageKey, range));
      }
      return reply.header('content-length', size).send(ctx.files.read(row.storageKey));
    },
  );

  // Takes back a file that was added to a message but not sent.
  app.delete('/files/:id', async (req, reply) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const [removed] = await ctx.db
      .delete(attachments)
      .where(and(eq(attachments.id, id), eq(attachments.uploaderId, actor.id), unowned()))
      .returning({ storageKey: attachments.storageKey });
    if (!removed) throw notFound('File not found');
    await ctx.files.remove(removed.storageKey);
    return reply.code(204).send();
  });
}
