import {
  type AgreementDto,
  type AgreementHoursDto,
  type AgreementTypeDto,
  agreementSchema,
  agreementTypeSchema,
  applyAgreementHoursSchema,
  minutesOwed,
  type RentDto,
  rentDue,
  type SpaceDto,
  spaceSchema,
  todayIn,
} from '@lemonfizz/shared';
import { and, asc, eq, gte, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';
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
  blocks,
  businesses,
  businessShops,
  hourCommitments,
  shops,
  spaces,
} from '../db/schema';
import { toCsv } from '../lib/csv';
import { badRequest, conflict, forbidden, notFound, parse } from '../lib/errors';
import { newId } from '../lib/ids';
import { tzOr } from '../rostering/common';

const idParams = z.object({ id: z.uuid() });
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
    })
    .from(agreements)
    .innerJoin(agreementTypes, eq(agreementTypes.id, agreements.typeId))
    .innerJoin(shops, eq(shops.id, agreements.shopId))
    .innerJoin(businesses, eq(businesses.id, agreements.businessId))
    .leftJoin(spaces, eq(spaces.id, agreements.spaceId))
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
  };
}

export function agreementRoutes(app: FastifyInstance, ctx: AppContext, realtime: RealtimeApi) {
  const db = ctx.db;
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
    return visible.map((r) => agreementDto(r, may.money(actor, r.a.shopId)));
  });

  app.post('/businesses/:id/agreements', async (req, reply) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(agreementSchema, req.body);
    if (!may.manage(actor, input.shopId)) throw forbidden();
    const business = await loadBusiness(id);
    await check(input, null, true);
    const agreementId = newId();
    await db.insert(agreements).values({ id: agreementId, businessId: id, ...input, createdBy: actor.id });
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
    return reply.code(201).send(agreementDto(row, true));
  });

  app.put('/agreements/:id', async (req): Promise<AgreementDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(agreementSchema, req.body);
    const before = await loadOne(id);
    if (!may.manage(actor, before.a.shopId) || !may.manage(actor, input.shopId)) throw forbidden();
    await check(input, id, input.typeId !== before.a.typeId);
    await db
      .update(agreements)
      .set({ ...input, updatedAt: new Date() })
      .where(eq(agreements.id, id));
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
    return agreementDto(row, true);
  });

  /** Drafts can go; agreements that were in force are ended instead, so history stays. */
  app.delete('/agreements/:id', async (req, reply) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const row = await loadOne(id);
    if (!may.manage(actor, row.a.shopId)) throw forbidden();
    if (row.a.status !== 'draft') throw conflict('Only drafts can be deleted. End this agreement instead.');
    await db.delete(agreements).where(eq(agreements.id, id));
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
  /** Active agreements at the block's shop that overlap it. */
  const inBlock = (block: typeof blocks.$inferSelect) =>
    loadAgreements(
      db,
      and(
        eq(agreements.shopId, block.shopId),
        eq(agreements.status, 'active'),
        lte(agreements.startsOn, block.endsOn),
        or(isNull(agreements.endsOn), gte(agreements.endsOn, block.startsOn)),
      ),
    );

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

  async function rentFor(id: string): Promise<RentDto> {
    const { block, shopName } = await loadBlock(id);
    const rows = await inBlock(block);
    const byBusiness = new Map<string, RentDto['rows'][number]>();
    for (const r of rows) {
      const e = effective(r.a, r.type);
      const due = rentDue(e, block.startsOn, block.endsOn);
      const row = byBusiness.get(r.a.businessId) ?? {
        business: { id: r.a.businessId, name: r.businessName },
        agreements: [],
        dueCents: 0,
      };
      row.agreements.push({
        id: r.a.id,
        type: r.type.name,
        space: r.spaceLabel,
        frequency: e.frequency,
        dueCents: due,
      });
      row.dueCents += due;
      byBusiness.set(r.a.businessId, row);
    }
    const list = [...byBusiness.values()].sort((a, b) => a.business.name.localeCompare(b.business.name));
    return {
      block: { id: block.id, name: block.name, startsOn: block.startsOn, endsOn: block.endsOn },
      shop: { id: block.shopId, name: shopName },
      rows: list,
      totalCents: list.reduce((sum, r) => sum + r.dueCents, 0),
    };
  }

  /** Rent the block's agreements bring in, per business. Financial. */
  app.get('/blocks/:id/rent', async (req): Promise<RentDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const { block } = await loadBlock(id);
    if (!may.money(actor, block.shopId)) throw forbidden();
    return rentFor(id);
  });

  app.get('/blocks/:id/rent/export', async (req) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const { block } = await loadBlock(id);
    if (!may.money(actor, block.shopId)) throw forbidden();
    const rent = await rentFor(id);
    const dollars = (cents: number) => (cents / 100).toFixed(2);
    const rows: (string | number)[][] = [
      ['Business', 'Agreement', 'Space', 'Charged', 'Due this block ($)'],
      ...rent.rows.flatMap((r) =>
        r.agreements.map((a) => [r.business.name, a.type, a.space ?? '', a.frequency, dollars(a.dueCents)]),
      ),
      ['Total', '', '', '', dollars(rent.totalCents)],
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

/** A vendor's own agreements, with prices: theirs to see. */
export async function agreementsForBusinesses(db: DbOrTx, businessIds: string[]): Promise<AgreementDto[]> {
  if (businessIds.length === 0) return [];
  const rows = await loadAgreements(
    db,
    and(inArray(agreements.businessId, businessIds), ne(agreements.status, 'draft')),
  );
  return rows.map((r) => agreementDto(r, true));
}
