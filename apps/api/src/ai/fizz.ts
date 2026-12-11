import Anthropic from '@anthropic-ai/sdk';
import {
  type AnnouncementDto,
  type AvailabilityDto,
  addDays,
  buildTodo,
  type CoverCandidateDto,
  type CoverListDto,
  DEFAULT_TIMEZONE,
  dayLabel,
  type FizzActionDto,
  type FizzCardDto,
  type FizzMessage,
  type FizzReplyDto,
  fizzRequestSchema,
  hoursLabel,
  type MyAvailabilityRequestDto,
  type MyBusinessDto,
  type MyFormDto,
  type MyRenewalDto,
  type MyTaskDto,
  type OpenShiftDto,
  type ShiftDto,
  timeRangeLabel,
  todayIn,
  WEEKDAY_NAMES,
  weekdayOf,
} from '@lemonfizz/shared';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import { HttpError, parse, unauthorized } from '../lib/errors';

/**
 * Fizz, the assistant in the app. It answers from what the person could already see: its tools
 * call the app's own endpoints with the person's own sign-in, so every permission check applies.
 * Anything that would change something comes back as a proposal the person confirms with a
 * button; Fizz itself changes nothing. Other people's names never go to the model: who could cover
 * a shift is shown on screen as a card. Conversations aren't stored.
 */

export type FizzBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown };
export type FizzToolResult = {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
  is_error?: boolean;
};
export type FizzTurn =
  | { role: 'user'; content: string | FizzToolResult[] }
  /** The model's own blocks, passed back unchanged. */
  | { role: 'assistant'; content: string | unknown[] };
export interface FizzToolDef {
  name: string;
  description: string;
  input_schema: {
    type: 'object';
    properties: Record<string, unknown>;
    required: string[];
    additionalProperties: false;
  };
}
export interface FizzStep {
  stopReason: string | null;
  content: FizzBlock[];
  /** The response's blocks as the model sent them, to send back on the next step. */
  raw: unknown[];
}
/** One call to the model; the loop is ours. Swapped for a script in tests. */
export interface FizzModel {
  step(input: {
    system: string;
    context: string;
    turns: FizzTurn[];
    tools: FizzToolDef[];
  }): Promise<FizzStep>;
}

const unavailable = () =>
  new HttpError(503, 'ai_unavailable', "Fizz isn't available right now. Please try again in a minute.");

/** Fizz on the Claude API. */
export function claudeFizz(apiKey: string, model: string, log: FastifyBaseLogger): FizzModel {
  const client = new Anthropic({ apiKey });
  return {
    async step({ system, context, turns, tools }) {
      try {
        const response = await client.messages.create({
          model,
          max_tokens: 4000,
          system: [
            { type: 'text', text: system, cache_control: { type: 'ephemeral' } },
            { type: 'text', text: context },
          ],
          tools: tools.map((t) => ({ ...t, strict: true })),
          messages: turns as Anthropic.MessageParam[],
          output_config: { effort: 'low' },
        });
        log.info(
          {
            ai: 'fizz',
            input: response.usage.input_tokens,
            output: response.usage.output_tokens,
            cacheRead: response.usage.cache_read_input_tokens,
          },
          'ai request',
        );
        const content: FizzBlock[] = response.content.flatMap((b): FizzBlock[] =>
          b.type === 'text'
            ? [{ type: 'text', text: b.text }]
            : b.type === 'tool_use'
              ? [{ type: 'tool_use', id: b.id, name: b.name, input: b.input }]
              : [],
        );
        return { stopReason: response.stop_reason, content, raw: response.content };
      } catch (err) {
        if (err instanceof Anthropic.APIError) {
          log.warn({ ai: 'fizz', status: err.status }, 'ai request failed');
          throw unavailable();
        }
        throw err;
      }
    },
  };
}

export const FIZZ_SYSTEM = `You are Fizz, the helper inside Lemon Fizz Hub, the app for the Lemon Fizz Collective: makers' shops in South Australia (Mount Barker, Blackwood and Christies Beach) where small businesses sell their work and take turns working shifts in the shop.

You help the person you're talking to with their own shifts, hours, availability and things to do. Write in plain, friendly Australian English for someone reading on a phone: short answers, a few sentences or a short list. No headings. Use the person's own words for dates when you can ("this Saturday").

Use the tools for every fact: never guess shifts, hours, dates or who can cover. Times are the shop's local time. If a tool says something isn't possible, explain why simply.

You can't change anything yourself. To block out days, take an open shift, or say they can't work a shift, use the matching propose_ tool: the person then sees a button to confirm. Say what will happen when they tap it. Only propose what they asked for.

You don't see other people's details. When asked who could cover a shift, use cover_options: the names appear on their screen, and you can say how many there are.

If they ask about something you can't help with (rent, agreements, disputes, anything about other people), suggest they message the Lemon Fizz team in Messages. Never make promises on Lemon Fizz's behalf.`;

const NULLABLE_DATE = { type: ['string', 'null'], description: 'A date as YYYY-MM-DD, or null' };
export const FIZZ_TOOLS: FizzToolDef[] = [
  {
    name: 'my_shifts',
    description:
      "The person's published shifts between two dates, with whether they've confirmed each. Both null means from today for four weeks.",
    input_schema: {
      type: 'object',
      properties: { from: NULLABLE_DATE, to: NULLABLE_DATE },
      required: ['from', 'to'],
      additionalProperties: false,
    },
  },
  {
    name: 'open_shifts',
    description: 'Shifts nobody is on yet that the person could take, and whether each fits them.',
    input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'my_hours',
    description:
      "Their business's hours this block at each shop: required, worked so far, and rostered ahead.",
    input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'things_to_do',
    description:
      'What is waiting on them in the app: shifts to confirm, cover to answer, forms, tasks, updates to read, availability to check.',
    input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'my_availability',
    description: 'Their usual weekly availability and the days they have blocked out or changed.',
    input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'cover_options',
    description:
      "How many people could cover one of the person's shifts. Their names are shown to the person on screen, not to you.",
    input_schema: {
      type: 'object',
      properties: { shiftId: { type: 'string', description: 'The shift id from my_shifts' } },
      required: ['shiftId'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_block_out',
    description:
      'Suggest marking whole days as unavailable. Nothing changes until the person taps to confirm.',
    input_schema: {
      type: 'object',
      properties: {
        dates: { type: 'array', items: { type: 'string', description: 'YYYY-MM-DD' } },
        note: { type: ['string', 'null'], description: 'Why, if they said' },
      },
      required: ['dates', 'note'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_claim',
    description: 'Suggest taking an open shift. Nothing changes until the person taps to confirm.',
    input_schema: {
      type: 'object',
      properties: { shiftId: { type: 'string', description: 'The shift id from open_shifts' } },
      required: ['shiftId'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_cant_work',
    description:
      "Suggest telling Lemon Fizz they can't work one of their shifts; they then choose how it gets covered. Nothing changes until they tap to confirm.",
    input_schema: {
      type: 'object',
      properties: { shiftId: { type: 'string', description: 'The shift id from my_shifts' } },
      required: ['shiftId'],
      additionalProperties: false,
    },
  },
];

const MAX_STEPS = 6;
const shiftWords = (s: Pick<ShiftDto, 'date' | 'start' | 'end' | 'shop' | 'roster'>) =>
  `${dayLabel(s.date)}, ${timeRangeLabel(s.start, s.end)} at ${s.shop?.name ?? s.roster.name}`;

/** Runs one message: the model asks for tools, we run them as the person, until it answers. */
export async function runFizz(
  app: FastifyInstance,
  model: FizzModel,
  authorization: string,
  messages: FizzMessage[],
  now = new Date(),
): Promise<FizzReplyDto> {
  const today = todayIn(DEFAULT_TIMEZONE, now);
  const actions: FizzActionDto[] = [];
  const cards: FizzCardDto[] = [];

  async function get<T>(url: string): Promise<{ ok: true; body: T } | { ok: false; message: string }> {
    const res = await app.inject({ method: 'GET', url, headers: { authorization } });
    const body = res.body ? JSON.parse(res.body) : undefined;
    if (res.statusCode >= 400) return { ok: false, message: body?.message ?? 'That isn’t available.' };
    return { ok: true, body: body as T };
  }

  const tools: Record<string, (input: Record<string, unknown>) => Promise<unknown>> = {
    async my_shifts(input) {
      const from = typeof input.from === 'string' ? input.from : today;
      const to = typeof input.to === 'string' ? input.to : addDays(from, 28);
      const res = await get<ShiftDto[]>(`/me/shifts?from=${from}&to=${to}`);
      if (!res.ok) return { error: res.message };
      return res.body.slice(0, 40).map((s) => ({
        shiftId: s.id,
        when: shiftWords(s),
        date: s.date,
        confirmed: !!s.assignee?.acknowledgedAt,
        started: Date.parse(s.startsAt) <= now.getTime(),
        othersOnAtTheSameTime: s.coworkers?.length ?? 0,
      }));
    },
    async open_shifts() {
      const res = await get<OpenShiftDto[]>('/me/open-shifts');
      if (!res.ok) return { error: res.message };
      return res.body.slice(0, 20).map((s) => ({
        shiftId: s.id,
        when: shiftWords(s),
        fitsTheirAvailability: s.fit,
        canTake: !s.clash && s.rules.length === 0,
        why: s.clash ? 'They already have a shift then' : s.rules.length ? s.rules.join('; ') : null,
      }));
    },
    async my_hours() {
      const res = await get<MyBusinessDto[]>('/me/businesses');
      if (!res.ok) return { error: res.message };
      const rows = res.body.flatMap((b) =>
        b.hours.map((h) => ({
          business: b.name,
          shop: h.shop.name,
          block: `${h.block.name}, ${dayLabel(h.block.startsOn)} to ${dayLabel(h.block.endsOn)}`,
          required: h.requiredMinutes === null ? 'not set' : hoursLabel(h.requiredMinutes),
          worked: hoursLabel(h.completedMinutes),
          rosteredAhead: hoursLabel(h.allocatedMinutes),
        })),
      );
      return rows.length
        ? rows
        : { note: 'No hours to show: not part of a business trading in a block now.' };
    },
    async things_to_do() {
      const [shifts, cover, forms, tasks, announcements, availability, renewals, businesses] =
        await Promise.all([
          get<ShiftDto[]>(`/me/shifts?from=${today}&to=${addDays(today, 28)}`),
          get<CoverListDto>('/cover'),
          get<MyFormDto[]>('/forms/mine'),
          get<MyTaskDto[]>('/tasks/mine'),
          get<AnnouncementDto[]>('/announcements'),
          get<MyAvailabilityRequestDto[]>('/me/availability-requests'),
          get<MyRenewalDto[]>('/me/renewals'),
          get<MyBusinessDto[]>('/me/businesses'),
        ]);
      const ok = <T>(r: { ok: true; body: T } | { ok: false }) => (r.ok ? r.body : undefined);
      const items = buildTodo(
        {
          shifts: ok(shifts),
          cover: ok(cover),
          forms: ok(forms),
          tasks: ok(tasks),
          announcements: ok(announcements),
          availability: ok(availability),
          renewals: ok(renewals),
          documents: ok(businesses)?.flatMap((b) => b.documents),
        },
        now.getTime(),
      );
      return items.length
        ? items.map((i) => ({ what: i.title, detail: i.detail, due: i.dueAt, soon: i.urgent }))
        : { note: 'Nothing waiting.' };
    },
    async my_availability() {
      const res = await get<AvailabilityDto>('/me/availability');
      if (!res.ok) return { error: res.message };
      const a = res.body;
      if (!a.updatedAt)
        return { note: "They haven't entered their availability yet: they're treated as free any time." };
      return {
        weekly: a.weekly.map((d) => ({
          day: WEEKDAY_NAMES[d.weekday - 1],
          available:
            d.mode === 'any'
              ? 'any time'
              : d.mode === 'none'
                ? 'not available'
                : timeRangeLabel(d.start ?? '', d.end ?? ''),
        })),
        changedDays: a.exceptions.slice(0, 40).map((e) => ({
          date: e.date,
          day: WEEKDAY_NAMES[weekdayOf(e.date) - 1],
          available:
            e.mode === 'any'
              ? 'any time'
              : e.mode === 'none'
                ? 'not available'
                : timeRangeLabel(e.start ?? '', e.end ?? ''),
          note: e.note,
        })),
      };
    },
    async cover_options(input) {
      const shiftId = String(input.shiftId ?? '');
      const mine = await get<ShiftDto[]>(`/me/shifts?from=${today}&to=${addDays(today, 60)}`);
      const shift = mine.ok ? mine.body.find((s) => s.id === shiftId) : undefined;
      if (!shift) return { error: "That isn't one of their upcoming shifts." };
      const res = await get<CoverCandidateDto[]>(`/shifts/${shiftId}/cover-candidates`);
      if (!res.ok) return { error: res.message };
      cards.push({
        kind: 'cover_options',
        shift: shiftWords(shift),
        people: res.body.map((c) => ({
          name: c.user.name,
          businesses: c.businesses.map((b) => b.name),
          fit: c.fit,
        })),
      });
      return {
        shownOnScreen: true,
        people: res.body.length,
        available: res.body.filter((c) => c.fit === 'available').length,
      };
    },
    async propose_block_out(input) {
      const dates = (Array.isArray(input.dates) ? input.dates : [])
        .map(String)
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
      const upcoming = [...new Set(dates)].filter((d) => d >= today && d <= addDays(today, 366)).sort();
      if (upcoming.length === 0) return { error: 'Those days are in the past or not real dates.' };
      if (upcoming.length > 60) return { error: 'That’s too many days at once; 60 at most.' };
      const note =
        typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 200) : null;
      actions.push({
        kind: 'block_out',
        dates: upcoming,
        note,
        label:
          upcoming.length === 1
            ? `Block out ${dayLabel(upcoming[0] ?? today)}`
            : `Block out ${upcoming.length} days, ${dayLabel(upcoming[0] ?? today)} to ${dayLabel(upcoming[upcoming.length - 1] ?? today)}`,
      });
      return { proposed: true, days: upcoming.length, note: 'The person sees a button to confirm.' };
    },
    async propose_claim(input) {
      const shiftId = String(input.shiftId ?? '');
      const open = await get<OpenShiftDto[]>('/me/open-shifts');
      const shift = open.ok ? open.body.find((s) => s.id === shiftId) : undefined;
      if (!shift) return { error: "That shift isn't open to them any more." };
      if (shift.clash) return { error: 'They already have a shift at that time.' };
      if (shift.rules.length) return { error: `They can't take it: ${shift.rules.join('; ')}` };
      actions.push({ kind: 'claim', shiftId, label: `Take ${shiftWords(shift)}` });
      return { proposed: true, note: 'The person sees a button to confirm.' };
    },
    async propose_cant_work(input) {
      const shiftId = String(input.shiftId ?? '');
      const mine = await get<ShiftDto[]>(`/me/shifts?from=${today}&to=${addDays(today, 60)}`);
      const shift = mine.ok ? mine.body.find((s) => s.id === shiftId) : undefined;
      if (!shift) return { error: "That isn't one of their upcoming shifts." };
      actions.push({ kind: 'cant_work', shiftId, label: `Can't work ${shiftWords(shift)}` });
      return { proposed: true, note: 'The person sees a button that opens the cover options.' };
    },
  };

  const context = `Today is ${WEEKDAY_NAMES[weekdayOf(today) - 1]} ${today} (${dayLabel(today)}), Adelaide time.`;
  const turns: FizzTurn[] = messages.map((m) => ({ role: m.role, content: m.text }));
  for (let step = 0; step < MAX_STEPS; step++) {
    const res = await model.step({ system: FIZZ_SYSTEM, context, turns, tools: FIZZ_TOOLS });
    const calls = res.content.filter(
      (b): b is Extract<FizzBlock, { type: 'tool_use' }> => b.type === 'tool_use',
    );
    if (res.stopReason === 'refusal') {
      return {
        text: "Sorry, I can't help with that one. The Lemon Fizz team can, in Messages.",
        actions: [],
        cards: [],
      };
    }
    if (res.stopReason !== 'tool_use' || calls.length === 0) {
      const text = res.content
        .flatMap((b) => (b.type === 'text' ? [b.text] : []))
        .join('\n')
        .trim();
      return { text: text || 'Done.', actions, cards };
    }
    turns.push({ role: 'assistant', content: res.raw });
    const results: FizzToolResult[] = [];
    for (const call of calls) {
      const run = tools[call.name];
      const input = (call.input && typeof call.input === 'object' ? call.input : {}) as Record<
        string,
        unknown
      >;
      try {
        const out = run ? await run(input) : { error: `No tool called ${call.name}` };
        const error = out && typeof out === 'object' && 'error' in out;
        results.push({
          type: 'tool_result',
          tool_use_id: call.id,
          content: JSON.stringify(out),
          ...(error ? { is_error: true } : {}),
        });
      } catch (err) {
        app.log.warn({ err, tool: call.name }, 'fizz tool failed');
        results.push({
          type: 'tool_result',
          tool_use_id: call.id,
          content: 'Something went wrong looking that up.',
          is_error: true,
        });
      }
    }
    turns.push({ role: 'user', content: results });
  }
  return {
    text: 'Sorry, that took me too many steps. Could you ask it a simpler way?',
    actions,
    cards,
  };
}

export function fizzRoutes(app: FastifyInstance, ctx: AppContext) {
  app.post(
    '/fizz',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req: FastifyRequest): Promise<FizzReplyDto> => {
      requireActor(req);
      if (!ctx.fizz) throw new HttpError(503, 'ai_unavailable', "Fizz isn't switched on.");
      const { messages } = parse(fizzRequestSchema, req.body);
      const authorization = req.headers.authorization;
      if (!authorization) throw unauthorized();
      return runFizz(app, ctx.fizz, authorization, messages);
    },
  );
}
