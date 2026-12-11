import {
  type AgreementDto,
  type AgreementHoursDto,
  type AgreementTypeDto,
  agreementSchema,
  agreementTypeSchema,
  applyAgreementHoursSchema,
  type MyRentDto,
  minutesOwed,
  moneyLabel,
  type NamedRef,
  RENT_STATUS_LABELS,
  type RentDto,
  rentDue,
  rentRecordSchema,
  rentStatus,
  rentUpliftSchema,
  type SpaceDto,
  signAgreementSchema,
  spaceSchema,
  todayIn,
  upliftOn,
} from '@lemonfizz/shared';
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Actor } from '../access/actor';
import { audit } from '../audit/log';
import { requireActor } from '../auth/plugin';
import { syncAllDerivedConversations } from '../chat/membership';
import type { AppContext, RealtimeApi } from '../context';
import type { DbOrTx } from '../db/client';
import {
  agreements,
  agreementTypes,
  attachments,
  blockRent,
  blocks,
  businesses,
  businessMembers,
  businessShops,
  hourCommitments,
  shops,
  spaces,
  users,
} from '../db/schema';
import { attachmentsOf, removeStored, setAttachments, storageKeysOf } from '../files/routes';
import type { FileLinks } from '../files/sign';
import { toCsv } from '../lib/csv';
import { badRequest, conflict, forbidden, notFound, parse } from '../lib/errors';
import { newId } from '../lib/ids';
import { notifyUsers, tzOr, usersWithPermission } from '../rostering/common';
import { addLateJoiners } from '../tasks/routes';

const idParams = z.object({ id: z.uuid() });
const blockBusinessParams = z.object({ id: z.uuid(), businessId: z.uuid() });
const signer = alias(users, 'signer');
type AgreementRow = typeof agreements.$inferSelect;
type TypeRow = typeof agreementTypes.$inferSelect;

/** Who may do what. Agreements are confidential; prices are financial. */
const may = {
  settings: (a: Actor) => a.can('settings.manage', null),
  manage: (a: Actor, shopId: string) => a.can('agreements.manage', shopId),
  see: (a: Actor, shopId: string) =>
    a.can('agreements.manage', shopId) || a.can('people.view_confidential', shopId),
  money: (a: Actor, shopId: string) => a.can('agreements.manage', shopId) || a.can('finance.view', shopId),
};

/** An agreement's effective terms: its own, or its type's. */
export function effective(a: AgreementRow, t: Pick<TypeRow, 'priceCents' | 'frequency' | 'minutesPerWeek'>) {
  const base = a.priceCents ?? t.priceCents ?? 0;
  return {
    startsOn: a.startsOn,
    endsOn: a.endsOn,
    status: a.status,
    frequency: a.frequency ?? t.frequency,
    minutesPerWeek: a.minutesPerWeek ?? t.minutesPerWeek ?? 0,
    priceCents: Math.round((base * (100 - a.discountPercent)) / 100),
  };
}

/** Agreements with what's needed to show them, in date order. */
export async function loadAgreements(db: DbOrTx, where: ReturnType<typeof and>) {
  return db
    .select({
      a: agreements,
      type: agreementTypes,
      shopName: shops.name,
      spaceLabel: spaces.label,
      businessName: businesses.name,
      signerName: signer.name,
    })
    .from(agreements)
    .innerJoin(agreementTypes, eq(agreementTypes.id, agreements.typeId))
    .innerJoin(shops, eq(shops.id, agreements.shopId))
    .innerJoin(businesses, eq(businesses.id, agreements.businessId))
    .leftJoin(spaces, eq(spaces.id, agreements.spaceId))
    .leftJoin(signer, eq(signer.id, agreements.signedBy))
    .where(where)
    .orderBy(asc(agreements.startsOn), asc(shops.name));
}
type Loaded = Awaited<ReturnType<typeof loadAgreements>>[number];

export function agreementDto(r: Loaded, showMoney: boolean): AgreementDto {
  const e = effective(r.a, r.type);
  return {
    id: r.a.id,
    business: { id: r.a.businessId, name: r.businessName },
    shop: { id: r.a.shopId, name: r.shopName },
    space: r.a.spaceId ? { id: r.a.spaceId, name: r.spaceLabel ?? '' } : null,
    type: { id: r.type.id, name: r.type.name },
    startsOn: r.a.startsOn,
    endsOn: r.a.endsOn,
    status: r.a.status,
    frequency: e.frequency,
    minutesPerWeek: e.minutesPerWeek,
    discountPercent: r.a.discountPercent,
    priceCents: showMoney ? e.priceCents : null,
    ...(showMoney && { ownPriceCents: r.a.priceCents }),
    ownMinutesPerWeek: r.a.minutesPerWeek,
    ownFrequency: r.a.frequency,
    signedOn: r.a.signedOn,
    notes: r.a.notes,
    updatedAt: r.a.updatedAt.toISOString(),
    documents: [],
    signature: {
      requestedAt: r.a.signatureRequestedAt?.toISOString() ?? null,
      signedBy: r.a.signedBy ? { id: r.a.signedBy, name: r.signerName ?? '' } : null,
      signedName: r.a.signedName,
      signedAt: r.a.signedAt?.toISOString() ?? null,
    },
  };
}

/** Fills in each agreement's documents, with signed links. */
export async function withDocuments(
  db: DbOrTx,
  links: FileLinks,
  dtos: AgreementDto[],
): Promise<AgreementDto[]> {
  const docs = await attachmentsOf(
    db,
    links,
    'agreementId',
    dtos.map((d) => d.id),
  );
  return dtos.map((d) => ({ ...d, documents: docs.get(d.id) ?? [] }));
}

/** Changes to these undo a signature: what was signed is no longer what's agreed. */
const TERMS = [
  'shopId',
  'spaceId',
  'typeId',
  'startsOn',
  'endsOn',
  'priceCents',
  'frequency',
  'minutesPerWeek',
  'discountPercent',
] as const;

export function agreementRoutes(app: FastifyInstance, ctx: AppContext, realtime: RealtimeApi) {
  const db = ctx.db;
  /** Onboarding tasks that follow agreement types go out as soon as an agreement makes someone eligible. */
  const onboard = () => addLateJoiners({ db, notifyQueue: ctx.notifyQueue }, { onlyAgreementTypes: true });
  const resyncChats = async () => {
    for (const change of await syncAllDerivedConversations(db)) {
      realtime.toUsers([...change.added, ...change.removed], 'conversation.updated', {
        conversationId: change.conversationId,
      });
    }
  };

  // ─── Agreement types ─────────────────────────────────────────────────────

  async function typeDtos(where?: ReturnType<typeof eq>): Promise<AgreementTypeDto[]> {
    const rows = await db
      .select({ t: agreementTypes, n: sql<number>`count(${agreements.id})::int` })
      .from(agreementTypes)
      .leftJoin(agreements, eq(agreements.typeId, agreementTypes.id))
      .where(where)
      .groupBy(agreementTypes.id)
      .orderBy(asc(agreementTypes.name));
    return rows.map(({ t, n }) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      priceCents: t.priceCents,
      frequency: t.frequency,
      minutesPerWeek: t.minutesPerWeek,
      active: t.active,
      agreements: n,
    }));
  }
  const canListTypes = (a: Actor) =>
    may.settings(a) ||
    a.scopeOf('agreements.manage') !== 'none' ||
    a.scopeOf('people.view_confidential') !== 'none';
  const nameTaken = (err: unknown) =>
    (err as { code?: string; cause?: { code?: string } }).code === '23505' ||
    (err as { cause?: { code?: string } }).cause?.code === '23505';

  /** Just the names, for choosing who forms and tasks go to; no prices. */
  app.get('/agreement-types/names', async (req): Promise<NamedRef[]> => {
    const actor = requireActor(req);
    if (!canListTypes(actor) && !actor.can('forms.manage', null)) throw forbidden();
    return db
      .select({ id: agreementTypes.id, name: agreementTypes.name })
      .from(agreementTypes)
      .where(eq(agreementTypes.active, true))
      .orderBy(asc(agreementTypes.name));
  });

  app.get('/agreement-types', async (req): Promise<AgreementTypeDto[]> => {
    if (!canListTypes(requireActor(req))) throw forbidden();
    return typeDtos();
  });

  app.post('/agreement-types', async (req, reply) => {
    const actor = requireActor(req);
    if (!may.settings(actor)) throw forbidden();
    const input = parse(agreementTypeSchema, req.body);
    const id = newId();
    try {
      await db.insert(agreementTypes).values({ id, ...input });
    } catch (err) {
      if (nameTaken(err)) throw conflict(`There's already a type called ${input.name}`);
      throw err;
    }
    const [dto] = await typeDtos(eq(agreementTypes.id, id));
    return reply.code(201).send(dto);
  });

  app.patch('/agreement-types/:id', async (req): Promise<AgreementTypeDto> => {
    const actor = requireActor(req);
    if (!may.settings(actor)) throw forbidden();
    const { id } = parse(idParams, req.params);
    const input = parse(agreementTypeSchema, req.body);
    try {
      const updated = await db
        .update(agreementTypes)
        .set({ ...input, updatedAt: new Date() })
        .where(eq(agreementTypes.id, id))
        .returning({ id: agreementTypes.id });
      if (updated.length === 0) throw notFound('Agreement type not found');
    } catch (err) {
      if (nameTaken(err)) throw conflict(`There's already a type called ${input.name}`);
      throw err;
    }
    const [dto] = await typeDtos(eq(agreementTypes.id, id));
    if (!dto) throw notFound('Agreement type not found');
    return dto;
  });

  /** Only a type nothing uses can go; otherwise turn it off. */
  app.delete('/agreement-types/:id', async (req, reply) => {
    const actor = requireActor(req);
    if (!may.settings(actor)) throw forbidden();
    const { id } = parse(idParams, req.params);
    const [used] = await db
      .select({ id: agreements.id })
      .from(agreements)
      .where(eq(agreements.typeId, id))
      .limit(1);
    if (used)
      throw conflict('Agreements use this type. Turn it off instead, so it can’t be chosen for new ones.');
    const removed = await db
      .delete(agreementTypes)
      .where(eq(agreementTypes.id, id))
      .returning({ id: agreementTypes.id });
    if (removed.length === 0) throw notFound('Agreement type not found');
    return reply.code(204).send();
  });

  // ─── Spaces ──────────────────────────────────────────────────────────────

  async function spaceDtos(shopId: string, only?: string): Promise<SpaceDto[]> {
    const [shop] = await db.select().from(shops).where(eq(shops.id, shopId)).limit(1);
    const today = todayIn(tzOr(shop?.timezone));
    const rows = await db
      .select()
      .from(spaces)
      .where(and(eq(spaces.shopId, shopId), only ? eq(spaces.id, only) : undefined))
      .orderBy(asc(spaces.label));
    const held = await db
      .select({ spaceId: agreements.spaceId, id: businesses.id, name: businesses.name })
      .from(agreements)
      .innerJoin(businesses, eq(businesses.id, agreements.businessId))
      .where(
        and(
          eq(agreements.shopId, shopId),
          eq(agreements.status, 'active'),
          lte(agreements.startsOn, today),
          or(isNull(agreements.endsOn), gte(agreements.endsOn, today)),
        ),
      );
    return rows.map((s) => {
      const h = held.find((x) => x.spaceId === s.id);
      return {
        id: s.id,
        shopId: s.shopId,
        label: s.label,
        kind: s.kind,
        size: s.size,
        notes: s.notes,
        outOfUse: s.outOfUse,
        heldBy: h ? { id: h.id, name: h.name } : null,
      };
    });
  }
  async function loadSpace(id: string) {
    const [s] = await db.select().from(spaces).where(eq(spaces.id, id)).limit(1);
    if (!s) throw notFound('Space not found');
    return s;
  }

  app.get('/shops/:id/spaces', async (req): Promise<SpaceDto[]> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    if (!may.settings(actor) && !may.see(actor, id)) throw forbidden();
    return spaceDtos(id);
  });

  app.post('/shops/:id/spaces', async (req, reply) => {
    const actor = requireActor(req);
    if (!may.settings(actor)) throw forbidden();
    const { id } = parse(idParams, req.params);
    const input = parse(spaceSchema, req.body);
    const [shop] = await db.select({ id: shops.id }).from(shops).where(eq(shops.id, id)).limit(1);
    if (!shop) throw notFound('Shop not found');
    const spaceId = newId();
    try {
      await db.insert(spaces).values({ id: spaceId, shopId: id, ...input });
    } catch (err) {
      if (nameTaken(err)) throw conflict(`This shop already has a space called ${input.label}`);
      throw err;
    }
    const [dto] = await spaceDtos(id, spaceId);
    return reply.code(201).send(dto);
  });

  app.patch('/spaces/:id', async (req): Promise<SpaceDto> => {
    const actor = requireActor(req);
    if (!may.settings(actor)) throw forbidden();
    const { id } = parse(idParams, req.params);
    const input = parse(spaceSchema, req.body);
    const space = await loadSpace(id);
    try {
      await db
        .update(spaces)
        .set({ ...input, updatedAt: new Date() })
        .where(eq(spaces.id, id));
    } catch (err) {
      if (nameTaken(err)) throw conflict(`This shop already has a space called ${input.label}`);
      throw err;
    }
    const [dto] = await spaceDtos(space.shopId, id);
    if (!dto) throw notFound('Space not found');
    return dto;
  });

  /** Only a space no agreement has used can go; otherwise mark it out of use. */
  app.delete('/spaces/:id', async (req, reply) => {
    const actor = requireActor(req);
    if (!may.settings(actor)) throw forbidden();
    const { id } = parse(idParams, req.params);
    await loadSpace(id);
    const [used] = await db
      .select({ id: agreements.id })
      .from(agreements)
      .where(eq(agreements.spaceId, id))
      .limit(1);
    if (used) throw conflict('Agreements have used this space. Mark it out of use instead.');
    await db.delete(spaces).where(eq(spaces.id, id));
    return reply.code(204).send();
  });

  // ─── Agreements ──────────────────────────────────────────────────────────

  async function loadBusiness(id: string) {
    const [b] = await db.select().from(businesses).where(eq(businesses.id, id)).limit(1);
    if (!b) throw notFound('Business not found');
    return b;
  }
  async function loadOne(id: string) {
    const [row] = await loadAgreements(db, eq(agreements.id, id));
    if (!row) throw notFound('Agreement not found');
    return row;
  }

  /** The shop, space and type make sense, and the space isn't already held then. */
  async function check(
    input: z.output<typeof agreementSchema>,
    exceptId: string | null,
    typeChanged: boolean,
  ) {
    const [shop] = await db.select({ id: shops.id }).from(shops).where(eq(shops.id, input.shopId)).limit(1);
    if (!shop) throw badRequest('Unknown shop');
    const [type] = await db.select().from(agreementTypes).where(eq(agreementTypes.id, input.typeId)).limit(1);
    if (!type) throw badRequest('Unknown agreement type');
    if (!type.active && typeChanged) throw badRequest(`${type.name} is turned off`);
    if (!input.spaceId) return;
    const space = await loadSpace(input.spaceId);
    if (space.shopId !== input.shopId) throw badRequest('That space is in another shop');
    if (input.status !== 'active') return;
    if (space.outOfUse) throw badRequest(`${space.label} is out of use`);
    const clash = await loadAgreements(
      db,
      and(
        eq(agreements.spaceId, input.spaceId),
        eq(agreements.status, 'active'),
        exceptId ? ne(agreements.id, exceptId) : undefined,
        input.endsOn ? lte(agreements.startsOn, input.endsOn) : undefined,
        or(isNull(agreements.endsOn), gte(agreements.endsOn, input.startsOn)),
      ),
    );
    const other = clash[0];
    if (other) {
      throw conflict(
        `${space.label} is held by ${other.businessName} from ${other.a.startsOn}${other.a.endsOn ? ` to ${other.a.endsOn}` : ''}`,
      );
    }
  }

  /** An active agreement at a shop means the business trades there. */
  async function linkShop(businessId: string, shopId: string, status: string) {
    if (status !== 'active') return;
    const added = await db
      .insert(businessShops)
      .values({ businessId, shopId })
      .onConflictDoNothing()
      .returning({ shopId: businessShops.shopId });
    if (added.length) await resyncChats();
  }

  app.get('/businesses/:id/agreements', async (req): Promise<AgreementDto[]> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    await loadBusiness(id);
    const rows = await loadAgreements(db, eq(agreements.businessId, id));
    const visible = rows.filter((r) => may.see(actor, r.a.shopId));
    if (rows.length && visible.length === 0) throw forbidden();
    if (
      rows.length === 0 &&
      actor.scopeOf('agreements.manage') === 'none' &&
      actor.scopeOf('people.view_confidential') === 'none'
    )
      throw forbidden();
    return withDocuments(
      db,
      ctx.fileLinks,
      visible.map((r) => agreementDto(r, may.money(actor, r.a.shopId))),
    );
  });

  app.post('/businesses/:id/agreements', async (req, reply) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(agreementSchema, req.body);
    if (!may.manage(actor, input.shopId)) throw forbidden();
    const business = await loadBusiness(id);
    await check(input, null, true);
    const agreementId = newId();
    const { attachmentIds, ...terms } = input;
    const dropped = await db.transaction(async (tx) => {
      await tx.insert(agreements).values({ id: agreementId, businessId: id, ...terms, createdBy: actor.id });
      return setAttachments(tx, actor.id, { column: 'agreementId', id: agreementId }, attachmentIds);
    });
    await removeStored(ctx.files, dropped);
    await linkShop(id, input.shopId, input.status);
    const row = await loadOne(agreementId);
    await audit(
      db,
      actor,
      {
        action: 'agreement.created',
        summary: `Added ${business.name}'s ${row.type.name} agreement at ${row.shopName}${row.spaceLabel ? ` (${row.spaceLabel})` : ''}`,
        target: { type: 'business', id, name: business.name },
        details: { agreementId },
      },
      req,
    );
    await onboard();
    const [dto] = await withDocuments(db, ctx.fileLinks, [agreementDto(row, true)]);
    return reply.code(201).send(dto);
  });

  app.put('/agreements/:id', async (req): Promise<AgreementDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(agreementSchema, req.body);
    const before = await loadOne(id);
    if (!may.manage(actor, before.a.shopId) || !may.manage(actor, input.shopId)) throw forbidden();
    await check(input, id, input.typeId !== before.a.typeId);
    const { attachmentIds, ...terms } = input;
    const heldDocs = await db
      .select({ id: attachments.id })
      .from(attachments)
      .where(eq(attachments.agreementId, id));
    const docsChanged =
      heldDocs.length !== new Set(attachmentIds).size || heldDocs.some((d) => !attachmentIds.includes(d.id));
    const termsChanged = docsChanged || TERMS.some((k) => (terms[k] ?? null) !== (before.a[k] ?? null));
    const unsign =
      termsChanged && (before.a.signedAt || before.a.signatureRequestedAt)
        ? {
            signatureRequestedAt: null,
            signedBy: null,
            signedName: null,
            signedAt: null,
            signedIp: null,
            ...(before.a.signedAt ? { signedOn: null } : {}),
          }
        : {};
    const dropped = await db.transaction(async (tx) => {
      await tx
        .update(agreements)
        .set({ ...terms, ...unsign, updatedAt: new Date() })
        .where(eq(agreements.id, id));
      return setAttachments(tx, actor.id, { column: 'agreementId', id }, attachmentIds);
    });
    await removeStored(ctx.files, dropped);
    await linkShop(before.a.businessId, input.shopId, input.status);
    const row = await loadOne(id);
    await audit(
      db,
      actor,
      {
        action: 'agreement.changed',
        summary: `Changed ${row.businessName}'s ${row.type.name} agreement at ${row.shopName}${
          before.a.status !== row.a.status ? ` (now ${row.a.status})` : ''
        }`,
        target: { type: 'business', id: row.a.businessId, name: row.businessName },
        details: { agreementId: id },
      },
      req,
    );
    await onboard();
    const [dto] = await withDocuments(db, ctx.fileLinks, [agreementDto(row, true)]);
    if (!dto) throw notFound('Agreement not found');
    return dto;
  });

  /** Asks the business to read and sign the agreement in the app. */
  app.post('/agreements/:id/request-signature', async (req): Promise<AgreementDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const row = await loadOne(id);
    if (!may.manage(actor, row.a.shopId)) throw forbidden();
    if (row.a.status === 'ended') throw conflict('This agreement has ended');
    if (row.a.signedAt) throw conflict(`${row.signerName ?? 'Someone'} has already signed it`);
    await db
      .update(agreements)
      .set({ signatureRequestedAt: new Date(), updatedAt: new Date() })
      .where(eq(agreements.id, id));
    const people = await db
      .select({ userId: businessMembers.userId })
      .from(businessMembers)
      .innerJoin(users, eq(users.id, businessMembers.userId))
      .where(and(eq(businessMembers.businessId, row.a.businessId), ne(users.status, 'disabled')));
    await notifyUsers(
      ctx,
      people.map((p) => p.userId),
      {
        type: 'agreement.sign_requested',
        title: `Please sign your ${row.type.name} agreement`,
        body: `For ${row.shopName}${row.spaceLabel ? `, ${row.spaceLabel}` : ''}. Read it on My business and sign it there.`,
        data: { agreementId: id },
      },
    );
    await audit(
      db,
      actor,
      {
        action: 'agreement.signature_requested',
        summary: `Asked ${row.businessName} to sign their ${row.type.name} agreement at ${row.shopName}`,
        target: { type: 'business', id: row.a.businessId, name: row.businessName },
        details: { agreementId: id },
      },
      req,
    );
    await onboard();
    const [dto] = await withDocuments(db, ctx.fileLinks, [agreementDto(await loadOne(id), true)]);
    if (!dto) throw notFound('Agreement not found');
    return dto;
  });

  /**
   * One of the business's people signs it: they've read it, tick that they agree and type their
   * name. Who, as whom, when and from where are kept; the admins are told.
   */
  app.post('/agreements/:id/sign', async (req): Promise<AgreementDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(signAgreementSchema, req.body);
    const row = await loadOne(id);
    if (!actor.businessIds.includes(row.a.businessId)) throw forbidden();
    if (!row.a.signatureRequestedAt) throw conflict("Lemon Fizz hasn't asked for this to be signed");
    if (row.a.signedAt) throw conflict('It has already been signed');
    if (row.a.status === 'ended') throw conflict('This agreement has ended');
    const now = new Date();
    await db
      .update(agreements)
      .set({
        signedBy: actor.id,
        signedName: input.name,
        signedAt: now,
        signedIp: req.ip,
        signedOn: todayIn(tzOr(null)),
        updatedAt: now,
      })
      .where(eq(agreements.id, id));
    const admins = await usersWithPermission(db, 'agreements.manage', row.a.shopId);
    await notifyUsers(ctx, admins, {
      type: 'agreement.signed',
      title: `${row.businessName} signed their ${row.type.name} agreement`,
      body: `${input.name}, for ${row.shopName}${row.spaceLabel ? `, ${row.spaceLabel}` : ''}.`,
      data: { agreementId: id, businessId: row.a.businessId },
    });
    await audit(
      db,
      actor,
      {
        action: 'agreement.signed',
        summary: `${input.name} signed ${row.businessName}'s ${row.type.name} agreement at ${row.shopName}`,
        target: { type: 'business', id: row.a.businessId, name: row.businessName },
        details: { agreementId: id },
      },
      req,
    );
    const [dto] = await withDocuments(db, ctx.fileLinks, [agreementDto(await loadOne(id), true)]);
    if (!dto) throw notFound('Agreement not found');
    return dto;
  });

  /** Drafts can go; agreements that were in force are ended instead, so history stays. */
  app.delete('/agreements/:id', async (req, reply) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const row = await loadOne(id);
    if (!may.manage(actor, row.a.shopId)) throw forbidden();
    if (row.a.status !== 'draft') throw conflict('Only drafts can be deleted. End this agreement instead.');
    const keys = await storageKeysOf(db, 'agreementId', id);
    await db.delete(agreements).where(eq(agreements.id, id));
    await removeStored(ctx.files, keys);
    await audit(
      db,
      actor,
      {
        action: 'agreement.deleted',
        summary: `Deleted a draft ${row.type.name} agreement for ${row.businessName}`,
        target: { type: 'business', id: row.a.businessId, name: row.businessName },
      },
      req,
    );
    return reply.code(204).send();
  });

  // ─── A block: hours and rent from agreements ─────────────────────────────

  async function loadBlock(id: string) {
    const [row] = await db
      .select({ block: blocks, shopName: shops.name })
      .from(blocks)
      .innerJoin(shops, eq(shops.id, blocks.shopId))
      .where(eq(blocks.id, id))
      .limit(1);
    if (!row) throw notFound('Block not found');
    return row;
  }
  const inBlock = (block: typeof blocks.$inferSelect) => agreementsInBlock(db, block);

  async function hoursFor(id: string): Promise<AgreementHoursDto> {
    const { block, shopName } = await loadBlock(id);
    const rows = await inBlock(block);
    const current = await db
      .select({
        businessId: hourCommitments.businessId,
        minutes: hourCommitments.requiredMinutes,
        name: businesses.name,
      })
      .from(hourCommitments)
      .innerJoin(businesses, eq(businesses.id, hourCommitments.businessId))
      .where(eq(hourCommitments.blockId, block.id));
    const byBusiness = new Map<string, AgreementHoursDto['rows'][number]>();
    for (const r of rows) {
      const e = effective(r.a, r.type);
      const row = byBusiness.get(r.a.businessId) ?? {
        business: { id: r.a.businessId, name: r.businessName },
        currentMinutes: null,
        calculatedMinutes: 0,
        agreements: 0,
      };
      row.calculatedMinutes += minutesOwed(e, block.startsOn, block.endsOn);
      row.agreements += 1;
      byBusiness.set(r.a.businessId, row);
    }
    for (const c of current) {
      const row = byBusiness.get(c.businessId) ?? {
        business: { id: c.businessId, name: c.name },
        currentMinutes: null,
        calculatedMinutes: 0,
        agreements: 0,
      };
      row.currentMinutes = c.minutes;
      byBusiness.set(c.businessId, row);
    }
    return {
      block: { id: block.id, name: block.name, startsOn: block.startsOn, endsOn: block.endsOn },
      shop: { id: block.shopId, name: shopName },
      rows: [...byBusiness.values()].sort((a, b) => a.business.name.localeCompare(b.business.name)),
    };
  }

  /** Required hours for a block as its agreements would make them, beside what's set now. */
  app.get('/blocks/:id/agreement-hours', async (req): Promise<AgreementHoursDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const { block } = await loadBlock(id);
    if (!actor.can('hours.manage', block.shopId)) throw forbidden();
    return hoursFor(id);
  });

  /**
   * Sets required hours from agreements, for the businesses given (or every one that differs).
   * Businesses with no agreements keep theirs; the figures stay adjustable by hand afterwards.
   */
  app.post('/blocks/:id/agreement-hours', async (req): Promise<AgreementHoursDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(applyAgreementHoursSchema, req.body);
    const { block, shopName } = await loadBlock(id);
    if (!actor.can('hours.manage', block.shopId)) throw forbidden();
    const report = await hoursFor(id);
    const chosen = report.rows.filter(
      (r) =>
        r.agreements > 0 &&
        r.currentMinutes !== r.calculatedMinutes &&
        (!input.businessIds || input.businessIds.includes(r.business.id)),
    );
    for (const r of chosen) {
      await db
        .insert(hourCommitments)
        .values({
          id: newId(),
          blockId: block.id,
          businessId: r.business.id,
          requiredMinutes: r.calculatedMinutes,
          note: 'From agreements',
          updatedBy: actor.id,
        })
        .onConflictDoUpdate({
          target: [hourCommitments.businessId, hourCommitments.blockId],
          set: {
            requiredMinutes: r.calculatedMinutes,
            note: 'From agreements',
            updatedBy: actor.id,
            updatedAt: new Date(),
          },
        });
    }
    if (chosen.length) {
      await audit(
        db,
        actor,
        {
          action: 'hours.required_changed',
          summary: `Set required hours from agreements for ${chosen.length} business${chosen.length === 1 ? '' : 'es'} at ${shopName}, ${block.name}`,
          target: { type: 'block', id: block.id, name: `${shopName}, ${block.name}` },
          details: { businessIds: chosen.map((r) => r.business.id) },
        },
        req,
      );
    }
    return hoursFor(id);
  });

  const rentFor = (id: string) => rentForBlock(db, id);

  /** Rent the block's agreements bring in, per business, with changes and payments. Financial. */
  app.get('/blocks/:id/rent', async (req): Promise<RentDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const { block } = await loadBlock(id);
    if (!may.money(actor, block.shopId)) throw forbidden();
    return rentFor(id);
  });

  /** The block's uplift on weekly, monthly and block rent, such as for Christmas. */
  app.put('/blocks/:id/rent/uplift', async (req): Promise<RentDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const { percent } = parse(rentUpliftSchema, req.body);
    const { block, shopName } = await loadBlock(id);
    if (!may.manage(actor, block.shopId)) throw forbidden();
    if (percent !== block.rentUpliftPercent) {
      await db.update(blocks).set({ rentUpliftPercent: percent }).where(eq(blocks.id, id));
      await audit(
        db,
        actor,
        {
          action: 'rent.uplift_changed',
          summary: `Set the rent uplift for ${shopName}, ${block.name} to ${percent}%`,
          target: { type: 'block', id, name: `${shopName}, ${block.name}` },
          details: { from: block.rentUpliftPercent, to: percent },
        },
        req,
      );
    }
    return rentFor(id);
  });

  /** A change to a business's rent for the block, and what it has paid. */
  app.put('/blocks/:id/rent/:businessId', async (req): Promise<RentDto> => {
    const actor = requireActor(req);
    const { id, businessId } = parse(blockBusinessParams, req.params);
    const input = parse(rentRecordSchema, req.body);
    const { block, shopName } = await loadBlock(id);
    if (!may.manage(actor, block.shopId)) throw forbidden();
    const [business] = await db
      .select({ name: businesses.name })
      .from(businesses)
      .where(eq(businesses.id, businessId))
      .limit(1);
    if (!business) throw notFound('Business not found');
    const [before] = await db
      .select()
      .from(blockRent)
      .where(and(eq(blockRent.blockId, id), eq(blockRent.businessId, businessId)))
      .limit(1);
    const values = { ...input, updatedBy: actor.id, updatedAt: new Date() };
    await db
      .insert(blockRent)
      .values({ blockId: id, businessId, ...values })
      .onConflictDoUpdate({ target: [blockRent.blockId, blockRent.businessId], set: values });
    const rent = await rentFor(id);
    const row = rent.rows.find((r) => r.business.id === businessId);
    const what = [
      input.adjustmentCents !== (before?.adjustmentCents ?? 0)
        ? `rent changed by ${input.adjustmentCents < 0 ? '−' : '+'}${moneyLabel(Math.abs(input.adjustmentCents))}`
        : null,
      input.paidCents !== (before?.paidCents ?? 0) ? `${moneyLabel(input.paidCents)} paid` : null,
    ].filter(Boolean);
    await audit(
      db,
      actor,
      {
        action: 'rent.changed',
        summary: `${business.name} at ${shopName}, ${block.name}: ${what.join(', ') || 'notes updated'}${
          row ? ` (${moneyLabel(row.outstandingCents)} still to pay)` : ''
        }`,
        target: { type: 'business', id: businessId, name: business.name },
        details: {
          blockId: id,
          before: before
            ? { adjustmentCents: before.adjustmentCents, paidCents: before.paidCents, paidOn: before.paidOn }
            : null,
          after: { adjustmentCents: input.adjustmentCents, paidCents: input.paidCents, paidOn: input.paidOn },
        },
      },
      req,
    );
    return rent;
  });

  app.get('/blocks/:id/rent/export', async (req) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const { block } = await loadBlock(id);
    if (!may.money(actor, block.shopId)) throw forbidden();
    const rent = await rentFor(id);
    const dollars = (cents: number) => (cents / 100).toFixed(2);
    const rows: (string | number)[][] = [
      [
        'Business',
        'Agreements',
        `From agreements ($)${rent.upliftPercent ? `, with ${rent.upliftPercent}% uplift` : ''}`,
        'Changed by hand ($)',
        'Why',
        'Due this block ($)',
        'Paid ($)',
        'Paid on',
        'Still to pay ($)',
        'Status',
      ],
      ...rent.rows.map((r) => [
        r.business.name,
        r.agreements.map((a) => `${a.type}${a.space ? ` (${a.space})` : ''}, ${a.frequency}`).join('; '),
        dollars(r.calculatedCents),
        dollars(r.adjustmentCents),
        r.adjustmentNote ?? '',
        dollars(r.dueCents),
        dollars(r.paidCents),
        r.paidOn ?? '',
        dollars(r.outstandingCents),
        RENT_STATUS_LABELS[r.status],
      ]),
      [
        'Total',
        '',
        '',
        '',
        '',
        dollars(rent.totalCents),
        dollars(rent.paidCents),
        '',
        dollars(rent.outstandingCents),
        '',
      ],
    ];
    await audit(
      db,
      actor,
      {
        action: 'export.rent',
        summary: `Exported rent for ${rent.shop.name}, ${rent.block.name}`,
        target: { type: 'block', id: block.id, name: `${rent.shop.name}, ${rent.block.name}` },
      },
      req,
    );
    const slug = `${rent.shop.name} ${rent.block.name}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    return { fileName: `rent-${slug}.csv`, csv: toCsv(rows) };
  });
}

/** Active agreements at the block's shop that overlap it. */
const agreementsInBlock = (db: DbOrTx, block: typeof blocks.$inferSelect) =>
  loadAgreements(
    db,
    and(
      eq(agreements.shopId, block.shopId),
      eq(agreements.status, 'active'),
      lte(agreements.startsOn, block.endsOn),
      or(isNull(agreements.endsOn), gte(agreements.endsOn, block.startsOn)),
    ),
  );

/**
 * A block's rent per business: what its agreements charge for the days they're in force, pro rata,
 * with the block's uplift on all but one-off charges; then any change made by hand, and what's
 * been paid. Businesses with a change or payment recorded are listed even without agreements now.
 */
export async function rentForBlock(db: DbOrTx, id: string): Promise<RentDto> {
  const [found] = await db
    .select({ block: blocks, shopName: shops.name })
    .from(blocks)
    .innerJoin(shops, eq(shops.id, blocks.shopId))
    .where(eq(blocks.id, id))
    .limit(1);
  if (!found) throw notFound('Block not found');
  const { block, shopName } = found;
  const uplift = block.rentUpliftPercent;
  const byBusiness = new Map<string, RentDto['rows'][number]>();
  const rowFor = (businessId: string, name: string) => {
    let row = byBusiness.get(businessId);
    if (!row) {
      row = {
        business: { id: businessId, name },
        agreements: [],
        calculatedCents: 0,
        adjustmentCents: 0,
        adjustmentNote: null,
        dueCents: 0,
        paidCents: 0,
        paidOn: null,
        paymentNote: null,
        outstandingCents: 0,
        status: 'nothing',
      };
      byBusiness.set(businessId, row);
    }
    return row;
  };
  for (const r of await agreementsInBlock(db, block)) {
    const e = effective(r.a, r.type);
    const base = rentDue(e, block.startsOn, block.endsOn);
    const extra = upliftOn(base, e.frequency, uplift);
    const row = rowFor(r.a.businessId, r.businessName);
    row.agreements.push({
      id: r.a.id,
      type: r.type.name,
      space: r.spaceLabel,
      frequency: e.frequency,
      dueCents: base + extra,
      upliftCents: extra,
    });
    row.calculatedCents += base + extra;
  }
  const records = await db
    .select({ r: blockRent, name: businesses.name })
    .from(blockRent)
    .innerJoin(businesses, eq(businesses.id, blockRent.businessId))
    .where(eq(blockRent.blockId, id));
  for (const { r, name } of records) {
    const row = rowFor(r.businessId, name);
    row.adjustmentCents = r.adjustmentCents;
    row.adjustmentNote = r.adjustmentNote;
    row.paidCents = r.paidCents;
    row.paidOn = r.paidOn;
    row.paymentNote = r.paymentNote;
  }
  const rows = [...byBusiness.values()].sort((a, b) => a.business.name.localeCompare(b.business.name));
  for (const row of rows) {
    row.dueCents = Math.max(0, row.calculatedCents + row.adjustmentCents);
    row.outstandingCents = Math.max(0, row.dueCents - row.paidCents);
    row.status = rentStatus(row.dueCents, row.paidCents);
  }
  const sum = (pick: (r: RentDto['rows'][number]) => number) => rows.reduce((n, r) => n + pick(r), 0);
  return {
    block: { id: block.id, name: block.name, startsOn: block.startsOn, endsOn: block.endsOn },
    shop: { id: block.shopId, name: shopName },
    upliftPercent: uplift,
    rows,
    totalCents: sum((r) => r.dueCents),
    paidCents: sum((r) => r.paidCents),
    outstandingCents: sum((r) => r.outstandingCents),
  };
}

/** A vendor's rent at each shop's current block, where there's something to show. */
export async function rentForBusinesses(
  db: DbOrTx,
  current: { business: NamedRef; shop: NamedRef; block: { id: string } }[],
): Promise<MyRentDto[]> {
  const cache = new Map<string, RentDto>();
  const out: MyRentDto[] = [];
  for (const c of current) {
    let rent = cache.get(c.block.id);
    if (!rent) {
      rent = await rentForBlock(db, c.block.id);
      cache.set(c.block.id, rent);
    }
    const row = rent.rows.find((r) => r.business.id === c.business.id);
    if (!row || (row.dueCents === 0 && row.paidCents === 0)) continue;
    out.push({
      business: c.business,
      shop: c.shop,
      block: rent.block,
      upliftPercent: rent.upliftPercent,
      dueCents: row.dueCents,
      paidCents: row.paidCents,
      outstandingCents: row.outstandingCents,
      status: row.status,
    });
  }
  return out;
}

/** A vendor's own agreements, with prices and documents: theirs to see. Drafts only once they're asked to sign. */
export async function agreementsForBusinesses(
  db: DbOrTx,
  links: FileLinks,
  businessIds: string[],
): Promise<AgreementDto[]> {
  if (businessIds.length === 0) return [];
  const rows = await loadAgreements(
    db,
    and(
      inArray(agreements.businessId, businessIds),
      or(ne(agreements.status, 'draft'), isNotNull(agreements.signatureRequestedAt)),
    ),
  );
  return withDocuments(
    db,
    links,
    rows.map((r) => agreementDto(r, true)),
  );
}
