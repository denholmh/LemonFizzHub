import {
  dayLabel,
  describeRule,
  type FeaturesDto,
  hoursLabel,
  interpretRuleSchema,
  type RosterRunDto,
  RUN_FLAG_LABELS,
  type RuleInterpretationDto,
  type RuleSuggestionDto,
  ruleSchema,
  timeRangeLabel,
} from '@lemonfizz/shared';
import { and, asc, eq, ne, notInArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import { businesses, businessMembers, rosterRuns, shops, users } from '../db/schema';
import { forbidden, HttpError, notFound, parse } from '../lib/errors';
import { loadRoster } from '../rostering/settings';
import { Pseudonyms } from './pseudonyms';

const runParams = z.object({ id: z.uuid(), runId: z.uuid() });
const limited = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

const switchedOff = () =>
  new HttpError(503, 'ai_unavailable', "The AI assistant isn't switched on. Please use the form instead.");

export function aiRoutes(app: FastifyInstance, ctx: AppContext) {
  app.get('/features', async (req): Promise<FeaturesDto> => {
    requireActor(req);
    return { ai: !!ctx.assistant, fizz: !!ctx.fizz };
  });

  /**
   * Reads rules from an admin's plain-English description. Returns suggestions to check and
   * save; saves nothing.
   */
  app.post('/rules/interpret', limited, async (req): Promise<RuleInterpretationDto> => {
    const actor = requireActor(req);
    const input = parse(interpretRuleSchema, req.body);
    if (!actor.can('roster.manage', input.shopId)) throw forbidden();
    const assistant = ctx.assistant;
    if (!assistant) throw switchedOff();

    const businessRows = await ctx.db
      .select({ id: businesses.id, name: businesses.name })
      .from(businesses)
      .where(notInArray(businesses.status, ['former']));
    const people = await ctx.db
      .selectDistinct({ id: users.id, name: users.name })
      .from(users)
      .innerJoin(businessMembers, eq(businessMembers.userId, users.id))
      .where(ne(users.status, 'disabled'));
    const shopRows = await ctx.db
      .select({ id: shops.id, name: shops.name })
      .from(shops)
      .where(eq(shops.active, true))
      .orderBy(asc(shops.name));
    const shopRefs = shopRows.map((s, i) => ({ ref: `S${i + 1}`, shop: s }));

    const names = new Pseudonyms();
    const draft = await assistant.interpretRules({
      text: names.hide(input.text, people, businessRows),
      shops: shopRefs.map(
        ({ ref, shop }) => `${ref} = ${shop.name}${shop.id === input.shopId ? " (this roster's shop)" : ''}`,
      ),
    });

    const questions = draft.questions.map((q) => names.reveal(q));
    const notCovered = draft.notCovered.map((n) => names.reveal(n));
    const suggestions: RuleSuggestionDto[] = [];
    const everywhereAllowed = actor.can('roster.manage', null);
    for (const r of draft.rules) {
      let userId: string | null = null;
      let businessId: string | null = null;
      let who = 'Everyone';
      if (r.appliesTo.trim().toLowerCase() !== 'everyone') {
        const ref = names.lookup(r.appliesTo);
        if (!ref) {
          notCovered.push(
            `${describeRule(r.kind, r.value)} for "${names.reveal(r.appliesTo)}": choose who in the form`,
          );
          continue;
        }
        if (ref.kind === 'person') userId = ref.id;
        else businessId = ref.id;
        who = ref.kind === 'business' ? `${ref.name} (business)` : ref.name;
      }
      const where = r.shop.trim().toLowerCase();
      let shopId: string | null =
        where === 'all'
          ? null
          : (shopRefs.find((s) => s.ref.toLowerCase() === where)?.shop.id ?? input.shopId);
      if ((shopId === null && !everywhereAllowed) || (shopId && !actor.can('roster.manage', shopId))) {
        shopId = input.shopId;
        questions.push(
          `${describeRule(r.kind, r.value)} for ${who} is set for this shop only: you can only set rules where you manage rosters.`,
        );
      }
      const parsed = ruleSchema.safeParse({
        kind: r.kind,
        value: r.value,
        userId,
        businessId,
        shopId,
        reason: r.reason ? names.reveal(r.reason) : null,
      });
      if (!parsed.success) {
        notCovered.push(`${describeRule(r.kind, r.value)} for ${who}: that value isn't allowed`);
        continue;
      }
      suggestions.push({
        rule: parsed.data,
        who,
        where: shopId ? (shopRows.find((s) => s.id === shopId)?.name ?? '') : 'Every shop',
        description: describeRule(parsed.data.kind, parsed.data.value),
      });
    }
    return { suggestions, questions, notCovered };
  });

  /** A plain-English summary of an automatic draft. Made once and kept with the draft. */
  app.post('/rosters/:id/runs/:runId/explain', limited, async (req) => {
    const actor = requireActor(req);
    const { id, runId } = parse(runParams, req.params);
    const roster = await loadRoster(ctx.db, id);
    if (!actor.can('roster.manage', roster.shopId)) throw forbidden();
    const [run] = await ctx.db
      .select()
      .from(rosterRuns)
      .where(and(eq(rosterRuns.id, runId), eq(rosterRuns.rosterId, id)));
    if (!run) throw notFound('Draft not found');
    const summary = run.summary as unknown as RosterRunDto;
    if (summary.explanation) return { explanation: summary.explanation };
    const assistant = ctx.assistant;
    if (!assistant) throw switchedOff();

    const names = new Pseudonyms();
    const text = await assistant.explainRun({ facts: runFacts(run.from, run.to, summary, names) });
    const explanation = names.reveal(text);
    await ctx.db
      .update(rosterRuns)
      .set({ summary: sql`${rosterRuns.summary} || ${JSON.stringify({ explanation })}::jsonb` })
      .where(eq(rosterRuns.id, runId));
    return { explanation };
  });
}

/** The draft's figures as text, with businesses as references. */
export function runFacts(from: string, to: string, run: RosterRunDto, names: Pseudonyms): string {
  const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : 100);
  const lines = [
    `Dates: ${dayLabel(from)} to ${dayLabel(to)}.`,
    `Covered ${hoursLabel(run.coveredMinutes)} of the ${hoursLabel(run.neededMinutes)} the opening hours need (${pct(run.coveredMinutes, run.neededMinutes)}%).`,
    `Shifts drafted: ${run.filled}. Empty shifts left where nobody could work: ${run.empty}. Published or locked shifts kept: ${run.kept}.`,
    run.gaps.length
      ? `Gaps: ${run.gaps
          .map(
            (g) =>
              `${dayLabel(g.date)} ${timeRangeLabel(g.start, g.end)}${g.missing > 1 ? ` (${g.missing} short)` : ''}`,
          )
          .join('; ')}.`
      : 'Gaps: none.',
    run.demandRatio === null
      ? 'No required hours are set for this block.'
      : `The block needs ${Math.round(run.demandRatio * 100)}% of the hours businesses are required to do, so each fair share is that percentage of the requirement.`,
    'Businesses (share for these dates; given; block required, fair share and already had; flags):',
    ...run.businesses.map((b) => {
      const ref = names.ref('business', b.business);
      const flags = b.flags.length ? b.flags.map((f) => RUN_FLAG_LABELS[f]).join(', ') : 'none';
      return b.requiredMinutes === null
        ? `- ${ref}: no required hours; given ${hoursLabel(b.assignedMinutes)}; flags: ${flags}`
        : `- ${ref}: share ${hoursLabel(b.targetMinutes)}; given ${hoursLabel(b.assignedMinutes)} (${pct(b.assignedMinutes, b.targetMinutes)}%); block ${hoursLabel(b.requiredMinutes)} required, ${hoursLabel(b.blockTargetMinutes ?? 0)} fair share, ${hoursLabel(b.priorMinutes)} already; flags: ${flags}`;
    }),
  ];
  return lines.join('\n');
}
