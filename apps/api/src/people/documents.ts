import {
  addDays,
  BUSINESS_DOCUMENT_LABELS,
  type BusinessDocumentDto,
  businessDocumentSchema,
  DEFAULT_TIMEZONE,
  DOCUMENT_WARNING_DAYS,
  dayLabel,
  documentName,
  documentStatus,
  todayIn,
  utcToZoned,
} from '@lemonfizz/shared';
import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Actor } from '../access/actor';
import { audit } from '../audit/log';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import type { DbOrTx } from '../db/client';
import { businessDocuments, businesses, businessMembers, businessShops, users } from '../db/schema';
import { attachmentsOf, removeStored, setAttachments, storageKeysOf } from '../files/routes';
import type { FileLinks } from '../files/sign';
import { forbidden, notFound, parse } from '../lib/errors';
import { newId } from '../lib/ids';
import type { NotifyQueue } from '../notifications/queue';
import { notifyUsers, usersWithPermission } from '../rostering/common';

const idParams = z.object({ id: z.uuid() });
const SEE = 'people.view_confidential' as const;
const MANAGE = 'people.manage' as const;

async function shopIdsOf(db: DbOrTx, businessId: string): Promise<string[]> {
  const rows = await db
    .select({ id: businessShops.shopId })
    .from(businessShops)
    .where(eq(businessShops.businessId, businessId));
  return rows.map((r) => r.id);
}

/** Admins who see confidential records at any shop the business trades at (or everywhere). */
const adminSees = (actor: Actor, shopIds: string[]) =>
  actor.can(SEE, null) || shopIds.some((s) => actor.can(SEE, s) || actor.can('agreements.manage', s));
/** Admins who manage the business: people.manage at any of its shops (or everywhere). */
function adminManages(actor: Actor, shopIds: string[]) {
  const scope = actor.scopeOf(MANAGE);
  if (scope === 'all') return true;
  if (scope === 'none') return false;
  return shopIds.some((s) => scope.includes(s));
}

/** The admins to tell about a business's documents: those who see its confidential records. */
async function adminsFor(db: DbOrTx, businessId: string): Promise<string[]> {
  const shopIds = await shopIdsOf(db, businessId);
  const found = new Set<string>();
  for (const shopId of shopIds.length ? shopIds : [null]) {
    for (const id of await usersWithPermission(db, SEE, shopId)) found.add(id);
  }
  return [...found];
}

async function membersOf(db: DbOrTx, businessId: string): Promise<string[]> {
  const rows = await db
    .select({ id: businessMembers.userId })
    .from(businessMembers)
    .innerJoin(users, eq(users.id, businessMembers.userId))
    .where(and(eq(businessMembers.businessId, businessId), ne(users.status, 'disabled')));
  return rows.map((r) => r.id);
}

/** Documents of these businesses, soonest to run out first, with signed links to the files. */
export async function documentsFor(
  db: DbOrTx,
  links: FileLinks,
  businessIds: string[],
  today = todayIn(DEFAULT_TIMEZONE),
): Promise<BusinessDocumentDto[]> {
  if (businessIds.length === 0) return [];
  const rows = await db
    .select({ d: businessDocuments, businessName: businesses.name, uploader: users.name })
    .from(businessDocuments)
    .innerJoin(businesses, eq(businesses.id, businessDocuments.businessId))
    .leftJoin(users, eq(users.id, businessDocuments.uploadedBy))
    .where(inArray(businessDocuments.businessId, businessIds))
    .orderBy(asc(businessDocuments.expiresOn), asc(businessDocuments.createdAt));
  const files = await attachmentsOf(
    db,
    links,
    'businessDocumentId',
    rows.map((r) => r.d.id),
  );
  return rows.map(({ d, businessName, uploader }) => ({
    id: d.id,
    business: { id: d.businessId, name: businessName },
    kind: d.kind,
    title: d.title,
    expiresOn: d.expiresOn,
    status: documentStatus(d.expiresOn, today),
    files: files.get(d.id) ?? [],
    uploadedBy: d.uploadedBy ? { id: d.uploadedBy, name: uploader ?? '' } : null,
    updatedAt: d.updatedAt.toISOString(),
  }));
}

/**
 * Reminders, from 9am: a month before a document runs out, its business is asked for the new one;
 * once it has run out, the business and the admins who see its records are told. Each happens once
 * per expiry date; renewing a document (a new date) starts them again. Run by the worker.
 */
export async function remindDocuments(deps: { db: DbOrTx; notifyQueue: NotifyQueue }, now = new Date()) {
  const local = utcToZoned(now, DEFAULT_TIMEZONE);
  if (local.time < '09:00') return 0;
  const today = local.date;
  let told = 0;

  const soon = await deps.db
    .update(businessDocuments)
    .set({ remindedAt: now })
    .where(
      and(
        isNull(businessDocuments.remindedAt),
        isNotNull(businessDocuments.expiresOn),
        lte(businessDocuments.expiresOn, addDays(today, DOCUMENT_WARNING_DAYS)),
        // Already run out: the expired notice covers it.
        isNull(businessDocuments.expiredNoticeAt),
      ),
    )
    .returning();
  for (const d of soon) {
    if (!d.expiresOn || d.expiresOn < today) continue;
    await notifyUsers(deps, await membersOf(deps.db, d.businessId), {
      type: 'document.expiring',
      title: `Your ${documentName(d).toLowerCase()} runs out ${dayLabel(d.expiresOn)}`,
      body: 'Upload the new one on My business so Lemon Fizz has it on file.',
      data: { businessId: d.businessId, documentId: d.id },
    });
    told++;
  }

  const expired = await deps.db
    .update(businessDocuments)
    .set({ expiredNoticeAt: now, remindedAt: now })
    .where(
      and(
        isNull(businessDocuments.expiredNoticeAt),
        isNotNull(businessDocuments.expiresOn),
        lt(businessDocuments.expiresOn, today),
      ),
    )
    .returning();
  for (const d of expired) {
    const [business] = await deps.db
      .select({ name: businesses.name, status: businesses.status })
      .from(businesses)
      .where(eq(businesses.id, d.businessId));
    if (!business || business.status === 'former') continue;
    const name = documentName(d);
    await notifyUsers(deps, await membersOf(deps.db, d.businessId), {
      type: 'document.expired',
      title: `Your ${name.toLowerCase()} has run out`,
      body: 'Upload the new one on My business.',
      data: { businessId: d.businessId, documentId: d.id },
    });
    await notifyUsers(deps, await adminsFor(deps.db, d.businessId), {
      type: 'document.expired',
      title: `${business.name}: ${name.toLowerCase()} has run out`,
      body: `It ran out ${dayLabel(d.expiresOn ?? today)}. They've been asked for the new one.`,
      data: { businessId: d.businessId, documentId: d.id, forAdmins: true },
    });
    told++;
  }
  return told;
}

export function businessDocumentRoutes(app: FastifyInstance, ctx: AppContext) {
  const db = ctx.db;

  /** Who may see and change a business's documents: its own people, and admins in scope. */
  async function access(actor: Actor, businessId: string) {
    const member = actor.businessIds.includes(businessId);
    const shopIds = await shopIdsOf(db, businessId);
    return {
      member,
      see: member || adminSees(actor, shopIds),
      change: member || adminManages(actor, shopIds),
    };
  }

  async function loadOne(id: string) {
    const [row] = await db
      .select({ d: businessDocuments, businessName: businesses.name })
      .from(businessDocuments)
      .innerJoin(businesses, eq(businesses.id, businessDocuments.businessId))
      .where(eq(businessDocuments.id, id))
      .limit(1);
    if (!row) throw notFound('Document not found');
    return row;
  }
  const dtoOf = async (id: string, businessId: string) =>
    (await documentsFor(db, ctx.fileLinks, [businessId])).find((d) => d.id === id);

  /** Tells the admins when the business itself adds or renews a document. */
  async function tellAdmins(
    actor: Actor,
    businessId: string,
    businessName: string,
    text: string,
    id: string,
  ) {
    if (!actor.businessIds.includes(businessId)) return;
    await notifyUsers(ctx, await adminsFor(db, businessId), {
      type: 'document.added',
      title: `${businessName} ${text}`,
      body: 'See it on their business page.',
      data: { businessId, documentId: id },
    });
  }

  app.get('/businesses/:id/documents', async (req): Promise<BusinessDocumentDto[]> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const [business] = await db.select({ id: businesses.id }).from(businesses).where(eq(businesses.id, id));
    if (!business) throw notFound('Business not found');
    if (!(await access(actor, id)).see) throw forbidden();
    return documentsFor(db, ctx.fileLinks, [id]);
  });

  app.post('/businesses/:id/documents', async (req, reply) => {
    const actor = requireActor(req);
    const { id: businessId } = parse(idParams, req.params);
    const input = parse(businessDocumentSchema, req.body);
    const [business] = await db
      .select({ name: businesses.name })
      .from(businesses)
      .where(eq(businesses.id, businessId));
    if (!business) throw notFound('Business not found');
    if (!(await access(actor, businessId)).change) throw forbidden();
    const id = newId();
    const { attachmentIds, ...fields } = input;
    const dropped = await db.transaction(async (tx) => {
      await tx.insert(businessDocuments).values({ id, businessId, ...fields, uploadedBy: actor.id });
      return setAttachments(tx, actor.id, { column: 'businessDocumentId', id }, attachmentIds);
    });
    await removeStored(ctx.files, dropped);
    const name = documentName(input);
    await tellAdmins(actor, businessId, business.name, `added their ${name.toLowerCase()}`, id);
    if (!actor.businessIds.includes(businessId)) {
      await audit(
        db,
        actor,
        {
          action: 'document.changed',
          summary: `Added ${business.name}'s ${name.toLowerCase()}`,
          target: { type: 'business', id: businessId, name: business.name },
          details: { documentId: id, kind: input.kind, expiresOn: input.expiresOn },
        },
        req,
      );
    }
    return reply.code(201).send(await dtoOf(id, businessId));
  });

  app.put('/business-documents/:id', async (req): Promise<BusinessDocumentDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(businessDocumentSchema, req.body);
    const before = await loadOne(id);
    const businessId = before.d.businessId;
    if (!(await access(actor, businessId)).change) throw forbidden();
    const { attachmentIds, ...fields } = input;
    // A new date (a renewal) starts the reminders again.
    const renewed = fields.expiresOn !== before.d.expiresOn;
    const dropped = await db.transaction(async (tx) => {
      await tx
        .update(businessDocuments)
        .set({
          ...fields,
          uploadedBy: actor.id,
          updatedAt: new Date(),
          ...(renewed ? { remindedAt: null, expiredNoticeAt: null } : {}),
        })
        .where(eq(businessDocuments.id, id));
      return setAttachments(tx, actor.id, { column: 'businessDocumentId', id }, attachmentIds);
    });
    await removeStored(ctx.files, dropped);
    const name = documentName(input);
    if (renewed) {
      await tellAdmins(
        actor,
        businessId,
        before.businessName,
        `updated their ${name.toLowerCase()}${input.expiresOn ? `, now to ${dayLabel(input.expiresOn)}` : ''}`,
        id,
      );
    }
    if (!actor.businessIds.includes(businessId)) {
      await audit(
        db,
        actor,
        {
          action: 'document.changed',
          summary: `Changed ${before.businessName}'s ${name.toLowerCase()}`,
          target: { type: 'business', id: businessId, name: before.businessName },
          details: { documentId: id, expiresOn: { from: before.d.expiresOn, to: input.expiresOn } },
        },
        req,
      );
    }
    const dto = await dtoOf(id, businessId);
    if (!dto) throw notFound('Document not found');
    return dto;
  });

  app.delete('/business-documents/:id', async (req, reply) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const row = await loadOne(id);
    if (!(await access(actor, row.d.businessId)).change) throw forbidden();
    const keys = await storageKeysOf(db, 'businessDocumentId', id);
    await db.delete(businessDocuments).where(eq(businessDocuments.id, id));
    await removeStored(ctx.files, keys);
    if (!actor.businessIds.includes(row.d.businessId)) {
      await audit(
        db,
        actor,
        {
          action: 'document.deleted',
          summary: `Removed ${row.businessName}'s ${documentName(row.d).toLowerCase()}`,
          target: { type: 'business', id: row.d.businessId, name: row.businessName },
          details: { documentId: id, kind: row.d.kind, label: BUSINESS_DOCUMENT_LABELS[row.d.kind] },
        },
        req,
      );
    }
    return reply.code(204).send();
  });
}
