import {
  describeRule,
  type MyLimitsDto,
  myLimitsSchema,
  type RosterRuleDto,
  type RuleKind,
  ruleSchema,
} from '@lemonfizz/shared';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Actor } from '../access/actor';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import type { DbOrTx } from '../db/client';
import { businesses, rosterRules, shops, users } from '../db/schema';
import { badRequest, conflict, forbidden, notFound, parse } from '../lib/errors';
import { newId } from '../lib/ids';

const idParams = z.object({ id: z.uuid() });
const listQuery = z.object({ shopId: z.uuid() });

type RuleRow = typeof rosterRules.$inferSelect;

/** A rule for every shop needs roster permission everywhere; one shop's rule, at that shop. */
const canManageAt = (actor: Actor, shopId: string | null) => actor.can('roster.manage', shopId);

/** The rules that apply to one person at one shop, combined to the strictest. */
export interface PersonRules {
  maxShift?: number;
  minShift?: number;
  maxShiftsPerWeek?: number;
  maxMinutesPerWeek?: number;
  restDays?: number;
  earliestStart?: number;
  latestFinish?: number;
  /** Preferences, kept when possible. Days are 1 (Monday) to 7 (Sunday). */
  avoidDays?: number[];
  preferDays?: number[];
  softStart?: number;
  softFinish?: number;
  /** Hours they'd like a week, in minutes: drafts aim for it. */
  preferMinutesPerWeek?: number;
}

type HardKey = Exclude<keyof PersonRules, 'avoidDays' | 'preferDays'>;

const STRICTEST: Record<
  Exclude<RuleKind, 'avoid_day' | 'prefer_day'>,
  [HardKey, (a: number, b: number) => number]
> = {
  max_shift: ['maxShift', Math.min],
  min_shift: ['minShift', Math.max],
  max_shifts_per_week: ['maxShiftsPerWeek', Math.min],
  max_hours_per_week: ['maxMinutesPerWeek', Math.min],
  rest_days: ['restDays', Math.max],
  earliest_start: ['earliestStart', Math.max],
  latest_finish: ['latestFinish', Math.min],
  avoid_start_before: ['softStart', Math.max],
  avoid_finish_after: ['softFinish', Math.min],
  prefer_hours_per_week: ['preferMinutesPerWeek', Math.min],
};

/**
 * Rules for each person at a shop: their own, their business's and everyone's, for this shop
 * or every shop. Several rules of a kind combine to the strictest.
 */
export async function rulesFor(
  db: DbOrTx,
  shopId: string,
  people: { id: string; businessId: string | null }[],
): Promise<Map<string, PersonRules>> {
  const rows = await db
    .select()
    .from(rosterRules)
    .where(or(isNull(rosterRules.shopId), eq(rosterRules.shopId, shopId)));
  const out = new Map<string, PersonRules>();
  for (const p of people) {
    const mine = combineRules(rows, p, shopId);
    if (Object.keys(mine).length) out.set(p.id, mine);
  }
  return out;
}

/** The rules among `rows` for one person at a shop (null: off-site), combined to the strictest. */
export function combineRules(
  rows: RuleRow[],
  person: { id: string; businessId: string | null },
  shopId: string | null,
): PersonRules {
  const mine: PersonRules = {};
  for (const r of rows) {
    if (r.shopId && r.shopId !== shopId) continue;
    const applies = r.userId
      ? r.userId === person.id
      : r.businessId
        ? r.businessId === person.businessId
        : true;
    if (!applies) continue;
    if (r.kind === 'avoid_day' || r.kind === 'prefer_day') {
      const key = r.kind === 'avoid_day' ? 'avoidDays' : 'preferDays';
      mine[key] = [...new Set([...(mine[key] ?? []), r.value])].sort();
      continue;
    }
    const [key, pick] = STRICTEST[r.kind];
    const current = mine[key];
    mine[key] = current === undefined ? r.value : pick(current, r.value);
  }
  return mine;
}

export type { RuleRow };

const updatedByUser = alias(users, 'rule_updated_by');
const ruleUser = alias(users, 'rule_user');

async function listRules(db: DbOrTx, where: ReturnType<typeof and>): Promise<RosterRuleDto[]> {
  const rows = await db
    .select({
      rule: rosterRules,
      userName: ruleUser.name,
      businessName: businesses.name,
      shopName: shops.name,
      updatedByName: updatedByUser.name,
    })
    .from(rosterRules)
    .leftJoin(ruleUser, eq(ruleUser.id, rosterRules.userId))
    .leftJoin(businesses, eq(businesses.id, rosterRules.businessId))
    .leftJoin(shops, eq(shops.id, rosterRules.shopId))
    .leftJoin(updatedByUser, eq(updatedByUser.id, rosterRules.updatedBy))
    .where(where)
    .orderBy(desc(rosterRules.updatedAt));
  return rows.map(({ rule, userName, businessName, shopName, updatedByName }) => ({
    id: rule.id,
    kind: rule.kind,
    value: rule.value,
    user: rule.userId ? { id: rule.userId, name: userName ?? '' } : null,
    business: rule.businessId ? { id: rule.businessId, name: businessName ?? '' } : null,
    shop: rule.shopId ? { id: rule.shopId, name: shopName ?? '' } : null,
    reason: rule.reason,
    updatedBy: rule.updatedBy ? { id: rule.updatedBy, name: updatedByName ?? '' } : null,
    updatedAt: rule.updatedAt.toISOString(),
    self: rule.self,
  }));
}

async function checkTargets(db: DbOrTx, input: z.output<typeof ruleSchema>) {
  if (input.userId) {
    const [u] = await db.select({ id: users.id }).from(users).where(eq(users.id, input.userId));
    if (!u) throw badRequest('Unknown person');
  }
  if (input.businessId) {
    const [b] = await db
      .select({ id: businesses.id })
      .from(businesses)
      .where(eq(businesses.id, input.businessId));
    if (!b) throw badRequest('Unknown business');
  }
  if (input.shopId) {
    const [s] = await db.select({ id: shops.id }).from(shops).where(eq(shops.id, input.shopId));
    if (!s) throw badRequest('Unknown shop');
  }
}

async function loadRule(db: DbOrTx, id: string): Promise<RuleRow> {
  const [rule] = await db.select().from(rosterRules).where(eq(rosterRules.id, id));
  if (!rule) throw notFound('Rule not found');
  return rule;
}

export function ruleRoutes(app: FastifyInstance, ctx: AppContext) {
  /** Rules that apply at a shop: its own and every-shop rules. */
  app.get('/rules', async (req): Promise<RosterRuleDto[]> => {
    const actor = requireActor(req);
    const { shopId } = parse(listQuery, req.query);
    if (!canManageAt(actor, shopId)) throw forbidden();
    return listRules(ctx.db, and(or(isNull(rosterRules.shopId), eq(rosterRules.shopId, shopId))));
  });

  app.post('/rules', async (req, reply) => {
    const actor = requireActor(req);
    const input = parse(ruleSchema, req.body);
    if (!canManageAt(actor, input.shopId)) {
      throw forbidden(
        input.shopId
          ? 'You do not have permission to set rules at that shop'
          : 'Rules for every shop need roster permission at every shop. Choose a shop instead.',
      );
    }
    await checkTargets(ctx.db, input);
    const id = newId();
    await ctx.db.insert(rosterRules).values({ id, ...input, updatedBy: actor.id });
    const [dto] = await listRules(ctx.db, and(eq(rosterRules.id, id)));
    return reply.code(201).send(dto);
  });

  app.put('/rules/:id', async (req): Promise<RosterRuleDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const input = parse(ruleSchema, req.body);
    const rule = await loadRule(ctx.db, id);
    if (rule.self) throw conflict(SELF_SET);
    if (!canManageAt(actor, rule.shopId) || !canManageAt(actor, input.shopId)) throw forbidden();
    await checkTargets(ctx.db, input);
    await ctx.db
      .update(rosterRules)
      .set({ ...input, updatedBy: actor.id, updatedAt: new Date() })
      .where(eq(rosterRules.id, id));
    const [dto] = await listRules(ctx.db, and(eq(rosterRules.id, id)));
    if (!dto) throw notFound('Rule not found');
    return dto;
  });

  app.delete('/rules/:id', async (req, reply) => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    const rule = await loadRule(ctx.db, id);
    if (rule.self) throw conflict(SELF_SET);
    if (!canManageAt(actor, rule.shopId)) throw forbidden();
    await ctx.db.delete(rosterRules).where(eq(rosterRules.id, id));
    return reply.code(204).send();
  });

  /** What someone has said about themselves, and what Lemon Fizz has set for them as well. */
  app.get('/me/limits', async (req): Promise<MyLimitsDto> => myLimits(requireActor(req)));

  /**
   * Their own limits and the hours they'd like, saved as rules that only they change. The firm
   * ones hold for drafts and for hand-made changes; the hours they'd like are what drafts aim for.
   */
  app.put('/me/limits', async (req): Promise<MyLimitsDto> => {
    const actor = requireActor(req);
    const input = parse(myLimitsSchema, req.body);
    const wanted: [RuleKind, number | null][] = [
      ['max_shift', input.maxShiftMinutes],
      ['max_hours_per_week', input.maxWeeklyMinutes],
      ['prefer_hours_per_week', input.preferredWeeklyMinutes],
    ];
    await ctx.db.transaction(async (tx) => {
      for (const [kind, value] of wanted) {
        const mine = and(
          eq(rosterRules.userId, actor.id),
          eq(rosterRules.kind, kind),
          eq(rosterRules.self, true),
        );
        if (value === null) {
          await tx.delete(rosterRules).where(mine);
          continue;
        }
        await tx
          .insert(rosterRules)
          .values({
            id: newId(),
            kind,
            value,
            userId: actor.id,
            self: true,
            reason: 'Set by them on their availability',
            updatedBy: actor.id,
          })
          .onConflictDoUpdate({
            target: [rosterRules.userId, rosterRules.kind],
            targetWhere: eq(rosterRules.self, true),
            set: { value, updatedBy: actor.id, updatedAt: new Date() },
          });
      }
    });
    return myLimits(actor);
  });

  async function myLimits(actor: Actor): Promise<MyLimitsDto> {
    const rows = await ctx.db
      .select({ rule: rosterRules, shopName: shops.name })
      .from(rosterRules)
      .leftJoin(shops, eq(shops.id, rosterRules.shopId))
      .where(
        or(
          eq(rosterRules.userId, actor.id),
          actor.businessIds.length ? inArray(rosterRules.businessId, actor.businessIds) : undefined,
          and(isNull(rosterRules.userId), isNull(rosterRules.businessId)),
        ),
      );
    const own = (kind: RuleKind) => rows.find((r) => r.rule.self && r.rule.kind === kind)?.rule.value ?? null;
    return {
      maxShiftMinutes: own('max_shift'),
      maxWeeklyMinutes: own('max_hours_per_week'),
      preferredWeeklyMinutes: own('prefer_hours_per_week'),
      fromLemonFizz: rows
        .filter((r) => !r.rule.self)
        .map((r) => `${describeRule(r.rule.kind, r.rule.value)}${r.shopName ? ` at ${r.shopName}` : ''}`),
    };
  }
}

const SELF_SET =
  'They set this themselves on their availability, so only they can change it. Add your own rule if you need a stricter one.';
