import {
  addDays,
  dayLabel,
  type MyRenewalDto,
  type RenewalAnswerDto,
  type RenewalsDto,
  renewalSchema,
  todayIn,
  utcToZoned,
} from '@lemonfizz/shared';
import { and, eq, gt, gte, inArray, isNotNull, isNull, lte, ne, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { audit } from '../audit/log';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import type { DbOrTx } from '../db/client';
import { agreements, blocks, businessMembers, renewalDecisions, shops, users } from '../db/schema';
import { conflict, forbidden, notFound, parse } from '../lib/errors';
import { newId } from '../lib/ids';
import type { NotifyQueue } from '../notifications/queue';
import { notifyUsers, tzOr, usersWithPermission } from '../rostering/common';
import { loadAgreements } from './routes';

const idParams = z.object({ id: z.uuid() });
const answerBody = z.intersection(renewalSchema, z.object({ blockId: z.uuid() }));
type Block = typeof blocks.$inferSelect;
/** The question shows from this many days before the deadline. */
const ASK_FROM_DAYS = 28;
/** The reminder goes this many days before it, from 9am shop time. */
const REMIND_DAYS = 7;

/** Active agreements at the block's shop that run past its end: the ones that would roll over. */
const rollingOver = (db: DbOrTx, block: Block, businessIds?: string[]) =>
  loadAgreements(
    db,
    and(
      eq(agreements.shopId, block.shopId),
      eq(agreements.status, 'active'),
      lte(agreements.startsOn, block.endsOn),
      or(isNull(agreements.endsOn), gt(agreements.endsOn, block.endsOn)),
      businessIds ? inArray(agreements.businessId, businessIds) : undefined,
    ),
  );

/** Answers for a block, by agreement. */
async function answers(db: DbOrTx, blockId: string, agreementIds: string[]) {
  if (agreementIds.length === 0) return new Map<string, RenewalAnswerDto>();
  const rows = await db
    .select({ d: renewalDecisions, name: users.name })
    .from(renewalDecisions)
    .leftJoin(users, eq(users.id, renewalDecisions.decidedBy))
    .where(and(eq(renewalDecisions.blockId, blockId), inArray(renewalDecisions.agreementId, agreementIds)));
  return new Map(
    rows.map(({ d, name }) => [
      d.agreementId,
      {
        decision: d.decision,
        note: d.note,
        decidedBy: d.decidedBy ? { id: d.decidedBy, name: name ?? '' } : null,
        decidedAt: d.decidedAt.toISOString(),
      },
    ]),
  );
}

/** Blocks whose renewal deadline is coming up (from four weeks before it, to the day itself). */
async function askingBlocks(db: DbOrTx, shopIds?: string[]) {
  const today = todayIn(tzOr(null));
  return db
    .select({ block: blocks, shopName: shops.name })
    .from(blocks)
    .innerJoin(shops, eq(shops.id, blocks.shopId))
    .where(
      and(
        isNotNull(blocks.renewalDeadline),
        gte(blocks.renewalDeadline, today),
        lte(blocks.renewalDeadline, addDays(today, ASK_FROM_DAYS)),
        shopIds ? inArray(blocks.shopId, shopIds) : undefined,
      ),
    );
}

/** For the dashboard: blocks asking for renewal answers at these shops, with the answers so far. */
export async function renewalCounts(db: DbOrTx, shopIds: string[]) {
  if (shopIds.length === 0) return [];
  const out = [];
  for (const { block, shopName } of await askingBlocks(db, shopIds)) {
    const rows = await rollingOver(db, block);
    if (rows.length === 0) continue;
    const answered = await answers(
      db,
      block.id,
      rows.map((r) => r.a.id),
    );
    const decided = rows.map((r) => answered.get(r.a.id)?.decision ?? null);
    out.push({
      shop: { id: block.shopId, name: shopName },
      block: { id: block.id, name: block.name },
      deadline: block.renewalDeadline ?? '',
      leaving: decided.filter((d) => d === 'leave').length,
      change: decided.filter((d) => d === 'change').length,
      waiting: decided.filter((d) => d === null).length,
    });
  }
  return out.sort((a, b) => a.deadline.localeCompare(b.deadline));
}

/**
 * A week before a block's renewal deadline (from 9am shop time), businesses with agreements that
 * would roll over and no answer yet are asked whether they're staying. Once per block.
 */
export async function remindRenewals(
  deps: { db: DbOrTx; notifyQueue: NotifyQueue },
  now = new Date(),
): Promise<number> {
  const due = await deps.db
    .select({ block: blocks, shopName: shops.name, timezone: shops.timezone })
    .from(blocks)
    .innerJoin(shops, eq(shops.id, blocks.shopId))
    .where(and(isNotNull(blocks.renewalDeadline), isNull(blocks.renewalRemindedAt)));
  let told = 0;
  for (const { block, shopName, timezone } of due) {
    const local = utcToZoned(now, tzOr(timezone));
    const deadline = block.renewalDeadline ?? '';
    if (local.date > deadline || local.date < addDays(deadline, -REMIND_DAYS) || local.time < '09:00')
      continue;
    const claimed = await deps.db
      .update(blocks)
      .set({ renewalRemindedAt: now })
      .where(and(eq(blocks.id, block.id), isNull(blocks.renewalRemindedAt)))
      .returning({ id: blocks.id });
    if (claimed.length === 0) continue;
    const rows = await rollingOver(deps.db, block);
    const answered = await answers(
      deps.db,
      block.id,
      rows.map((r) => r.a.id),
    );
    const waiting = [...new Set(rows.filter((r) => !answered.has(r.a.id)).map((r) => r.a.businessId))];
    if (waiting.length === 0) continue;
    const people = await deps.db
      .select({ userId: businessMembers.userId })
      .from(businessMembers)
      .innerJoin(users, eq(users.id, businessMembers.userId))
      .where(and(inArray(businessMembers.businessId, waiting), ne(users.status, 'disabled')));
    await notifyUsers(
      deps,
      people.map((p) => p.userId),
      {
        type: 'renewal.requested',
        title: `Staying at ${shopName} next block?`,
        body: `Let us know by ${dayLabel(deadline)}: stay, leave or change, for each of your agreements. If we don't hear, you stay.`,
        data: { renewalBlockId: block.id },
      },
    );
    told += people.length;
  }
  return told;
}

export function renewalRoutes(app: FastifyInstance, ctx: AppContext) {
  const db = ctx.db;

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

  /** For a vendor: blocks whose renewal deadline is coming up at shops where they have agreements. */
  app.get('/me/renewals', async (req): Promise<MyRenewalDto[]> => {
    const actor = requireActor(req);
    if (actor.businessIds.length === 0) return [];
    const out: MyRenewalDto[] = [];
    for (const { block, shopName } of await askingBlocks(db)) {
      const rows = await rollingOver(db, block, actor.businessIds);
      if (rows.length === 0) continue;
      const answered = await answers(
        db,
        block.id,
        rows.map((r) => r.a.id),
      );
      out.push({
        block: { id: block.id, name: block.name, startsOn: block.startsOn, endsOn: block.endsOn },
        shop: { id: block.shopId, name: shopName },
        deadline: block.renewalDeadline ?? block.endsOn,
        agreements: rows.map((r) => ({
          id: r.a.id,
          type: r.type.name,
          space: r.spaceLabel,
          answer: answered.get(r.a.id) ?? null,
        })),
      });
    }
    return out.sort((a, b) => a.deadline.localeCompare(b.deadline));
  });

  /**
   * Stay, leave or change, for one agreement at the end of a block. The business's own logins can
   * answer until the deadline; admins who manage agreements, any time. Leaving or wanting a change
   * tells those admins.
   */
  app.put('/agreements/:id/renewal', async (req): Promise<RenewalAnswerDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(answerBody, req.body);
    const [row] = await loadAgreements(db, eq(agreements.id, id));
    if (!row) throw notFound('Agreement not found');
    const { block, shopName } = await loadBlock(input.blockId);
    if (block.shopId !== row.a.shopId) throw notFound('That block is at another shop');
    const isAdmin = actor.can('agreements.manage', row.a.shopId);
    const isTheirs = actor.businessIds.includes(row.a.businessId);
    if (!isAdmin && !isTheirs) throw forbidden();
    if (!isAdmin && (!block.renewalDeadline || block.renewalDeadline < todayIn(tzOr(null)))) {
      throw conflict('The deadline has passed. Please message Lemon Fizz.');
    }
    const now = new Date();
    await db
      .insert(renewalDecisions)
      .values({
        id: newId(),
        agreementId: id,
        blockId: block.id,
        decision: input.decision,
        note: input.note,
        decidedBy: actor.id,
      })
      .onConflictDoUpdate({
        target: [renewalDecisions.agreementId, renewalDecisions.blockId],
        set: { decision: input.decision, note: input.note, decidedBy: actor.id, decidedAt: now },
      });
    if (input.decision !== 'stay' && !isAdmin) {
      const admins = await usersWithPermission(db, 'agreements.manage', row.a.shopId);
      await notifyUsers(ctx, admins, {
        type: 'renewal.answered',
        title:
          input.decision === 'leave'
            ? `${row.businessName} is leaving ${shopName}`
            : `${row.businessName} wants a change at ${shopName}`,
        body: `${row.type.name}${row.spaceLabel ? `, ${row.spaceLabel}` : ''}, after ${block.name}.${input.note ? ` "${input.note}"` : ''}`,
        data: { renewalBlockId: block.id },
      });
    }
    const [answer] = (await answers(db, block.id, [id])).values();
    if (!answer) throw new Error('answer vanished');
    return answer;
  });

  async function renewalsFor(blockId: string): Promise<RenewalsDto> {
    const { block, shopName } = await loadBlock(blockId);
    const rows = await rollingOver(db, block);
    const answered = await answers(
      db,
      block.id,
      rows.map((r) => r.a.id),
    );
    return {
      block: { id: block.id, name: block.name, startsOn: block.startsOn, endsOn: block.endsOn },
      shop: { id: block.shopId, name: shopName },
      deadline: block.renewalDeadline,
      rows: rows
        .map((r) => ({
          agreementId: r.a.id,
          business: { id: r.a.businessId, name: r.businessName },
          type: r.type.name,
          space: r.spaceLabel,
          endsOn: r.a.endsOn,
          answer: answered.get(r.a.id) ?? null,
        }))
        .sort((a, b) => a.business.name.localeCompare(b.business.name)),
    };
  }

  /** For admins: each agreement that would roll over past the block, and its answer. */
  app.get('/blocks/:id/renewals', async (req): Promise<RenewalsDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const { block } = await loadBlock(id);
    if (
      !actor.can('agreements.manage', block.shopId) &&
      !actor.can('people.view_confidential', block.shopId)
    ) {
      throw forbidden();
    }
    return renewalsFor(id);
  });

  /** Ends the agreements of those leaving on the block's last day. */
  app.post('/blocks/:id/renewals/end-leavers', async (req): Promise<RenewalsDto & { ended: number }> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const { block, shopName } = await loadBlock(id);
    if (!actor.can('agreements.manage', block.shopId)) throw forbidden();
    const before = await renewalsFor(id);
    const leaving = before.rows.filter((r) => r.answer?.decision === 'leave').map((r) => r.agreementId);
    if (leaving.length) {
      await db
        .update(agreements)
        .set({ endsOn: block.endsOn, updatedAt: new Date() })
        .where(inArray(agreements.id, leaving));
      await audit(
        db,
        actor,
        {
          action: 'agreement.changed',
          summary: `Ended ${leaving.length} agreement${leaving.length === 1 ? '' : 's'} at ${shopName} on ${block.endsOn}, for businesses leaving after ${block.name}`,
          target: { type: 'block', id: block.id, name: `${shopName}, ${block.name}` },
          details: { agreementIds: leaving },
        },
        req,
      );
    }
    return { ...(await renewalsFor(id)), ended: leaving.length };
  });
}
