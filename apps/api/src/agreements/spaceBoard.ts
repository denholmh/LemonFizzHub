import {
  DEFAULT_TIMEZONE,
  floorPlanSchema,
  type SpaceBoardDto,
  type SpaceState,
  spaceBoxSchema,
  todayIn,
} from '@lemonfizz/shared';
import { and, asc, desc, eq, gte, isNotNull, isNull, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit/log';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import type { DbOrTx } from '../db/client';
import {
  agreements,
  agreementTypes,
  applications,
  attachments,
  blocks,
  businesses,
  renewalDecisions,
  shops,
  spaces,
} from '../db/schema';
import { attachmentsOf, removeStored, setAttachments } from '../files/routes';
import type { FileLinks } from '../files/sign';
import { toCsv } from '../lib/csv';
import { badRequest, forbidden, notFound, parse } from '../lib/errors';
import { blockOn } from '../rostering/hours';

const idParams = z.object({ id: z.uuid() });
const boardQuery = z.object({ blockId: z.uuid().optional() });

/** In force, or as good as: active, or a draft the business has been asked to sign. */
const counted = or(
  eq(agreements.status, 'active'),
  and(eq(agreements.status, 'draft'), isNotNull(agreements.signatureRequestedAt)),
);

export async function spaceBoard(
  db: DbOrTx,
  links: FileLinks,
  shopId: string,
  blockId?: string,
): Promise<SpaceBoardDto> {
  const [shop] = await db.select({ id: shops.id, name: shops.name }).from(shops).where(eq(shops.id, shopId));
  if (!shop) throw notFound('Shop not found');
  const today = todayIn(DEFAULT_TIMEZONE);
  const allBlocks = await db
    .select()
    .from(blocks)
    .where(eq(blocks.shopId, shopId))
    .orderBy(desc(blocks.startsOn))
    .limit(12);
  const block = blockId
    ? allBlocks.find((b) => b.id === blockId)
    : ((await blockOn(db, shopId, today)) ?? allBlocks.find((b) => b.startsOn > today));
  if (blockId && !block) throw notFound('Block not found');

  const rows = await db
    .select({ a: agreements, businessName: businesses.name, type: agreementTypes.name, space: spaces.label })
    .from(agreements)
    .innerJoin(businesses, eq(businesses.id, agreements.businessId))
    .innerJoin(agreementTypes, eq(agreementTypes.id, agreements.typeId))
    .leftJoin(spaces, eq(spaces.id, agreements.spaceId))
    .where(
      and(
        eq(agreements.shopId, shopId),
        counted,
        or(isNull(agreements.endsOn), gte(agreements.endsOn, today)),
      ),
    )
    .orderBy(asc(agreements.startsOn));
  const leavers = block
    ? await db
        .select({
          agreementId: renewalDecisions.agreementId,
          decision: renewalDecisions.decision,
          note: renewalDecisions.note,
        })
        .from(renewalDecisions)
        .where(eq(renewalDecisions.blockId, block.id))
    : [];
  const leaving = new Set(leavers.filter((l) => l.decision === 'leave').map((l) => l.agreementId));

  const spaceRows = await db
    .select()
    .from(spaces)
    .where(eq(spaces.shopId, shopId))
    .orderBy(asc(spaces.label));
  const board: SpaceBoardDto['spaces'] = spaceRows.map((s) => {
    const here = rows.filter((r) => r.a.spaceId === s.id);
    const now = here.find((r) => r.a.status === 'active' && r.a.startsOn <= today);
    const later = here.find((r) => r.a.startsOn > today);
    const endsInBlock = !!(now?.a.endsOn && block && now.a.endsOn <= block.endsOn);
    const state: SpaceState = s.outOfUse
      ? 'out_of_use'
      : now && (leaving.has(now.a.id) || endsInBlock)
        ? 'leaving'
        : now
          ? 'held'
          : later
            ? 'booked'
            : 'free';
    return {
      id: s.id,
      label: s.label,
      kind: s.kind,
      size: s.size,
      state,
      box:
        s.planX !== null && s.planY !== null && s.planW !== null && s.planH !== null
          ? { x: s.planX, y: s.planY, w: s.planW, h: s.planH }
          : null,
      holder: now
        ? { business: { id: now.a.businessId, name: now.businessName }, endsOn: now.a.endsOn }
        : null,
      next: later
        ? { business: { id: later.a.businessId, name: later.businessName }, startsOn: later.a.startsOn }
        : null,
    };
  });

  const within = (d: string | null) => !!(d && block && d >= block.startsOn && d <= block.endsOn);
  const named = (r: (typeof rows)[number]) => ({ id: r.a.businessId, name: r.businessName });
  const bumpIn = rows
    .filter((r) => within(r.a.startsOn))
    .map((r) => ({
      business: named(r),
      type: r.type,
      space: r.space,
      startsOn: r.a.startsOn,
      signed: !!r.a.signedOn,
    }));
  const bumpOut = rows
    .filter((r) => r.a.status === 'active' && (within(r.a.endsOn) || leaving.has(r.a.id)))
    .map((r) => ({
      business: named(r),
      type: r.type,
      space: r.space,
      endsOn: within(r.a.endsOn) ? (r.a.endsOn as string) : (block?.endsOn ?? today),
      leaving: leaving.has(r.a.id),
    }))
    .sort((a, b) => a.endsOn.localeCompare(b.endsOn));
  const changeIds = new Map(
    leavers.filter((l) => l.decision === 'change').map((l) => [l.agreementId, l.note]),
  );
  const changes = rows
    .filter((r) => changeIds.has(r.a.id))
    .map((r) => ({ business: named(r), type: r.type, space: r.space, note: changeIds.get(r.a.id) ?? null }));

  const waitingRows = await db
    .select({ app: applications, type: agreementTypes.name })
    .from(applications)
    .leftJoin(agreementTypes, eq(agreementTypes.id, applications.agreementTypeId))
    .where(eq(applications.status, 'waiting'))
    .orderBy(asc(applications.createdAt));
  const waiting = waitingRows
    .filter(({ app }) => app.shopIds.length === 0 || app.shopIds.includes(shopId))
    .map(({ app, type }) => ({
      id: app.id,
      businessName: app.businessName,
      contactName: app.contactName,
      email: app.email,
      type,
      since: app.createdAt.toISOString(),
    }));

  return {
    shop,
    block: block
      ? {
          id: block.id,
          name: block.name,
          startsOn: block.startsOn,
          endsOn: block.endsOn,
          renewalDeadline: block.renewalDeadline,
        }
      : null,
    blocks: allBlocks.map((b) => ({ id: b.id, name: b.name, startsOn: b.startsOn, endsOn: b.endsOn })),
    plan: (await attachmentsOf(db, links, 'shopPlanId', [shopId])).get(shopId)?.[0] ?? null,
    spaces: board,
    bumpIn,
    bumpOut,
    changes,
    waiting,
  };
}

export function spaceBoardRoutes(app: FastifyInstance, ctx: AppContext) {
  const db = ctx.db;
  const sees = (actor: ReturnType<typeof requireActor>, shopId: string) =>
    actor.can('agreements.manage', shopId) || actor.can('people.view_confidential', shopId);

  app.get('/shops/:id/space-board', async (req): Promise<SpaceBoardDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const { blockId } = parse(boardQuery, req.query);
    if (!sees(actor, id)) throw forbidden();
    return spaceBoard(db, ctx.fileLinks, id, blockId);
  });

  /** A picture of the shop's floor, to place the spaces on. Replacing it keeps where they are. */
  app.put('/shops/:id/floor-plan', async (req): Promise<SpaceBoardDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const { attachmentId } = parse(floorPlanSchema, req.body);
    if (!actor.can('settings.manage', null)) throw forbidden();
    const [shop] = await db.select({ id: shops.id }).from(shops).where(eq(shops.id, id));
    if (!shop) throw notFound('Shop not found');
    if (attachmentId) {
      const [file] = await db.select().from(attachments).where(eq(attachments.id, attachmentId));
      if (!file?.contentType.startsWith('image/')) throw badRequest('Choose a picture (PNG, JPEG or WebP)');
    }
    const dropped = await db.transaction((tx) =>
      setAttachments(tx, actor.id, { column: 'shopPlanId', id }, attachmentId ? [attachmentId] : []),
    );
    await removeStored(ctx.files, dropped);
    return spaceBoard(db, ctx.fileLinks, id);
  });

  /** Where a space sits on the plan; null takes it off. */
  app.put('/spaces/:id/box', async (req): Promise<{ ok: true }> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const { box } = parse(spaceBoxSchema, req.body);
    if (!actor.can('settings.manage', null)) throw forbidden();
    const updated = await db
      .update(spaces)
      .set({ planX: box?.x ?? null, planY: box?.y ?? null, planW: box?.w ?? null, planH: box?.h ?? null })
      .where(eq(spaces.id, id))
      .returning({ id: spaces.id });
    if (updated.length === 0) throw notFound('Space not found');
    return { ok: true };
  });

  /** Bump-in and bump-out for a block, for the shop floor. */
  app.get('/shops/:id/space-board/export', async (req) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const { blockId } = parse(boardQuery, req.query);
    if (!sees(actor, id)) throw forbidden();
    const board = await spaceBoard(db, ctx.fileLinks, id, blockId);
    const rows: string[][] = [
      ['Moving', 'Date', 'Business', 'Agreement', 'Space', 'Notes'],
      ...board.bumpIn.map((b) => [
        'In',
        b.startsOn,
        b.business.name,
        b.type,
        b.space ?? '',
        b.signed ? '' : 'Not signed yet',
      ]),
      ...board.bumpOut.map((b) => [
        'Out',
        b.endsOn,
        b.business.name,
        b.type,
        b.space ?? '',
        b.leaving ? 'Leaving after the block' : '',
      ]),
      ...board.changes.map((c) => ['Change', '', c.business.name, c.type, c.space ?? '', c.note ?? '']),
    ];
    const label = `${board.shop.name}${board.block ? ` ${board.block.name}` : ''}`;
    await audit(
      db,
      actor,
      {
        action: 'export.spaces',
        summary: `Exported bump-in and bump-out for ${label}`,
        target: { type: 'shop', id, name: board.shop.name },
      },
      req,
    );
    const slug = label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');
    return { fileName: `bump-in-out-${slug}.csv`, csv: toCsv(rows) };
  });
}
