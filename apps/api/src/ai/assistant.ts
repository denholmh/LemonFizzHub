import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { RULE_KINDS } from '@lemonfizz/shared';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { HttpError } from '../lib/errors';

/**
 * The AI assistant for rostering. It only ever sees references (P1, B1, S1), times, hours and
 * rule text: never contact details, agreements, notes or documents. Everything it returns is a
 * suggestion an admin checks; nothing is saved or published by it.
 */

export const RuleDraftSchema = z.object({
  rules: z.array(
    z.object({
      appliesTo: z
        .string()
        .describe('A person reference like P1, a business reference like B1, or "everyone"'),
      shop: z.string().describe('A shop reference like S1, or "all" for every shop'),
      kind: z.enum(RULE_KINDS),
      value: z.number().int(),
      reason: z.string().nullable().describe('The reason, if the admin gave one'),
    }),
  ),
  questions: z.array(z.string()).describe('Anything ambiguous to ask the admin'),
  notCovered: z.array(z.string()).describe('Parts that are not one of the rule kinds'),
});
export type RuleDraft = z.infer<typeof RuleDraftSchema>;

export interface InterpretInput {
  /** The admin's words, with names already replaced by references. */
  text: string;
  /** "S1 = Mount Barker (this roster)", one per shop. */
  shops: string[];
}

export interface ExplainInput {
  /** The draft's figures, with business names replaced by references. */
  facts: string;
}

export interface RosterAssistant {
  interpretRules(input: InterpretInput): Promise<RuleDraft>;
  explainRun(input: ExplainInput): Promise<string>;
}

const RULES_PROMPT = `You turn an admin's description of rostering restrictions into structured rules for Lemon Fizz Hub, the rostering app for a collective of makers' shops in South Australia.

People are given as references (P1, P2), businesses as B1, B2, and shops as S1, S2. Use only references that appear in the admin's text or the shop list. Never invent people or businesses.

Rule kinds and value units:
- max_shift: longest shift, in minutes (e.g. "2-hour shifts at most" = 120)
- min_shift: shortest shift, in minutes
- max_shifts_per_week: most shifts in a Monday-to-Sunday week (a count; 0 means no shifts)
- max_hours_per_week: most hours in a week, in minutes (e.g. "no more than 8 hours a week" = 480)
- rest_days: clear days needed between shifts, counted across every shop (e.g. "a full day between shifts" = 1)
- earliest_start: earliest start time, in minutes after midnight (e.g. "not before 10am" = 600)
- latest_finish: latest finish time, in minutes after midnight (e.g. "finish by 3pm" = 900; midnight = 1440)

Preferences, which the roster keeps when it can but may break to cover the shop:
- avoid_day: a day of the week they'd rather not work, 1 = Monday to 7 = Sunday (e.g. "fewer Saturdays", "rather not do Sundays" = 7). One rule per day.
- prefer_day: a day of the week they like working, 1 = Monday to 7 = Sunday. One rule per day.
- avoid_start_before: they'd rather not start before this time, minutes after midnight (e.g. "prefers to start after 10" = 600)
- avoid_finish_after: they'd rather not finish after this time, minutes after midnight
- prefer_hours_per_week: the hours a week they'd like to work, in minutes (e.g. "would like about 6 hours a week" = 360). The roster aims for it but the business's hours come first.

Use a preference when the admin says "prefer", "rather", "if possible", "fewer" or "likes"; use a hard rule when they say "can't", "never", "must" or "only".

Lengths and weekly hours go in half hours; start and finish times in quarter hours.

Who: appliesTo is the person (P), the business (B, which covers everyone in it), or "everyone".
Where: shop is "all" when the admin says the rule applies everywhere or across shops, or names no shop and the restriction is clearly about the person (such as health or other commitments); otherwise the shop they name, or the roster's own shop.

If something is ambiguous (which days count as school days, which of two people is meant, a number that isn't given), ask about it in questions instead of guessing. If part of the description is a kind of rule not listed (preferred shops, particular dates, only school holidays), put it in notCovered in plain words. Keep questions and notCovered short, and refer to people and businesses by their references.`;

const EXPLAIN_PROMPT = `You explain an automatic roster draft to a shop admin at Lemon Fizz Hub, a collective of makers' shops in South Australia. Write in plain Australian English for someone reading on a phone.

You get the draft's figures: coverage, gaps, and each business (as a reference like B1) with its fair share of hours for the dates, the hours it was given, and flags. Each business's share is its required hours scaled by how many hours the block needs, less what it already has, spread over the rest of the block.

Write 3 to 6 short sentences or bullet points:
- whether the opening hours are covered, and where the gaps are;
- which businesses are noticeably under or over their share, and the reason from the flags (limited availability: its people offered fewer hours; coverage trade-off: the hours were needed elsewhere or didn't divide into whole shifts; low demand: everyone gets proportionally less);
- anything the admin may want to do: fill or open the empty shifts, ask a business for more availability, or lock shifts they want to keep before drafting again.

Use only the figures given; don't invent numbers or reasons. Refer to businesses by their references exactly as given (B1, B2). No headings, no preamble.`;

const unavailable = () =>
  new HttpError(
    503,
    'ai_unavailable',
    "The AI assistant isn't available right now. Please use the form instead.",
  );
const unclear = () =>
  new HttpError(
    422,
    'ai_unclear',
    "The assistant couldn't turn that into rules. Try rewording it, or use the form instead.",
  );

/** The assistant on the Claude API. */
export function claudeAssistant(apiKey: string, model: string, log: FastifyBaseLogger): RosterAssistant {
  const client = new Anthropic({ apiKey });
  const record = (what: string, usage: Anthropic.Usage) =>
    log.info(
      {
        ai: what,
        input: usage.input_tokens,
        output: usage.output_tokens,
        cacheRead: usage.cache_read_input_tokens,
      },
      'ai request',
    );

  async function call<T>(what: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (err instanceof HttpError) throw err;
      if (err instanceof Anthropic.APIError) {
        log.warn({ ai: what, status: err.status }, 'ai request failed');
        throw unavailable();
      }
      throw err;
    }
  }

  return {
    interpretRules: (input) =>
      call('rules', async () => {
        const response = await client.messages.parse({
          model,
          max_tokens: 16000,
          system: [{ type: 'text', text: RULES_PROMPT, cache_control: { type: 'ephemeral' } }],
          messages: [
            {
              role: 'user',
              content: `Shops:\n${input.shops.join('\n')}\n\nThe admin wrote:\n${input.text}`,
            },
          ],
          output_config: { effort: 'medium', format: zodOutputFormat(RuleDraftSchema) },
        });
        record('rules', response.usage);
        if (response.stop_reason === 'refusal' || !response.parsed_output) throw unclear();
        return response.parsed_output;
      }),

    explainRun: (input) =>
      call('explain', async () => {
        const response = await client.messages.create({
          model,
          max_tokens: 16000,
          system: [{ type: 'text', text: EXPLAIN_PROMPT, cache_control: { type: 'ephemeral' } }],
          messages: [{ role: 'user', content: input.facts }],
          output_config: { effort: 'medium' },
        });
        record('explain', response.usage);
        if (response.stop_reason === 'refusal') throw unavailable();
        const text = response.content
          .flatMap((block) => (block.type === 'text' ? [block.text] : []))
          .join('\n')
          .trim();
        if (!text) throw unavailable();
        return text;
      }),
  };
}
