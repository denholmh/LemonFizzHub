import {
  type AuthResponse,
  type AvailabilityDto,
  addDays,
  type FeaturesDto,
  type FizzReplyDto,
  type ShiftDto,
  todayIn,
} from '@lemonfizz/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FizzBlock, FizzModel, FizzStep, FizzTurn } from '../src/ai/fizz';
import { api, signIn, startTestEnv, type TestEnv } from './helpers';

const today = todayIn('Australia/Adelaide');
let env: TestEnv;
let maya: AuthResponse;
const as = (who: AuthResponse) => ({ token: who.accessToken });
const ask = (who: AuthResponse, text: string) =>
  api<FizzReplyDto & { message?: string }>(env, 'POST', '/fizz', {
    ...as(who),
    body: { messages: [{ role: 'user', text }] },
  });

/** Plays back a script: each step sees what the model would and returns its blocks. */
class ScriptedModel implements FizzModel {
  seen: FizzTurn[][] = [];
  constructor(private steps: ((turns: FizzTurn[]) => FizzBlock[])[]) {}
  async step({ turns }: { turns: FizzTurn[] }): Promise<FizzStep> {
    this.seen.push(structuredClone(turns));
    const next = this.steps.shift() ?? (() => [{ type: 'text' as const, text: 'Done.' }]);
    const content = next(turns);
    return {
      stopReason: content.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn',
      content,
      raw: content,
    };
  }
}
const tool = (name: string, input: unknown, id = `call-${name}`): FizzBlock => ({
  type: 'tool_use',
  id,
  name,
  input,
});
/** The latest tool results the model was given, parsed. */
function lastResults(turns: FizzTurn[]) {
  const last = turns[turns.length - 1];
  if (last?.role !== 'user' || typeof last.content === 'string') return [];
  return last.content.map((r) => ({ ...r, value: JSON.parse(r.content) }));
}

beforeAll(async () => {
  env = await startTestEnv();
  maya = await signIn(env, 'maya@example.com');
});
afterAll(async () => {
  await env.close();
});

describe('Fizz', () => {
  it('is off without a Claude API key, and says so', async () => {
    env.ctx.fizz = null;
    expect((await api<FeaturesDto>(env, 'GET', '/features', as(maya))).body.fizz).toBe(false);
    expect((await ask(maya, 'Hi')).status).toBe(503);
  });

  it('checks the conversation it is sent', async () => {
    env.ctx.fizz = new ScriptedModel([]);
    const lastIsMine = await api(env, 'POST', '/fizz', {
      ...as(maya),
      body: { messages: [{ role: 'assistant', text: 'Hi' }] },
    });
    expect(lastIsMine.status).toBe(400);
    const tooLong = await api(env, 'POST', '/fizz', {
      ...as(maya),
      body: { messages: Array.from({ length: 21 }, () => ({ role: 'user', text: 'Hi' })) },
    });
    expect(tooLong.status).toBe(400);
    expect((await api<FeaturesDto>(env, 'GET', '/features', as(maya))).body.fizz).toBe(true);
  });

  it("answers from the person's own shifts", async () => {
    const mine = (
      await api<ShiftDto[]>(env, 'GET', `/me/shifts?from=${today}&to=${addDays(today, 28)}`, as(maya))
    ).body;
    const model = new ScriptedModel([
      () => [{ type: 'text', text: 'Let me look.' }, tool('my_shifts', { from: null, to: null })],
      (turns) => {
        const [result] = lastResults(turns);
        const first = result?.value[0];
        return [{ type: 'text', text: first ? `Your next shift is ${first.when}.` : 'No shifts coming up.' }];
      },
    ]);
    env.ctx.fizz = model;
    const reply = await ask(maya, "When's my next shift?");
    expect(reply.status).toBe(200);
    expect(mine.length).toBeGreaterThan(0);
    expect(reply.body.text).toContain('Your next shift is');
    expect(reply.body.actions).toEqual([]);
    // The tool ran as Maya: her shifts, with ids the model can refer back to.
    const [result] = lastResults(model.seen[1] ?? []);
    expect(result?.value.map((s: { shiftId: string }) => s.shiftId)).toEqual(
      mine.slice(0, 40).map((s) => s.id),
    );
  });

  it('proposes blocking out days, and the button does it', async () => {
    const tomorrow = addDays(today, 1);
    env.ctx.fizz = new ScriptedModel([
      () => [tool('propose_block_out', { dates: [tomorrow, addDays(today, -3)], note: 'Market day' })],
      (turns) => {
        const [result] = lastResults(turns);
        expect(result?.value).toMatchObject({ proposed: true, days: 1 });
        return [{ type: 'text', text: 'Tap the button to block it out.' }];
      },
    ]);
    const reply = await ask(maya, 'Block out tomorrow, I have a market');
    expect(reply.body.actions).toEqual([
      expect.objectContaining({ kind: 'block_out', dates: [tomorrow], note: 'Market day' }),
    ]);
    // Nothing changed yet.
    const before = (await api<AvailabilityDto>(env, 'GET', '/me/availability', as(maya))).body;
    expect(before.exceptions.some((e) => e.date === tomorrow && e.mode === 'none')).toBe(false);
    const done = await api<AvailabilityDto>(env, 'POST', '/me/availability/block-out', {
      ...as(maya),
      body: { dates: [tomorrow], note: 'Market day' },
    });
    expect(done.status).toBe(200);
    expect(done.body.exceptions.find((e) => e.date === tomorrow)).toMatchObject({
      mode: 'none',
      note: 'Market day',
    });
    expect(
      (
        await api(env, 'POST', '/me/availability/block-out', {
          ...as(maya),
          body: { dates: [addDays(today, -1)] },
        })
      ).status,
    ).toBe(400);
  });

  it('shows who could cover on screen, without telling the model their names', async () => {
    const mine = (
      await api<ShiftDto[]>(env, 'GET', `/me/shifts?from=${today}&to=${addDays(today, 28)}`, as(maya))
    ).body;
    const shift = mine.find((s) => Date.parse(s.startsAt) > Date.now());
    if (!shift) throw new Error('Maya has no shifts coming up');
    const model = new ScriptedModel([
      () => [tool('cover_options', { shiftId: shift.id })],
      (turns) => {
        const [result] = lastResults(turns);
        return [
          { type: 'text', text: `${result?.value.people} people could cover it; they're on your screen.` },
        ];
      },
    ]);
    env.ctx.fizz = model;
    const reply = await ask(maya, 'Who could cover my next shift?');
    const [card] = reply.body.cards;
    expect(card?.kind).toBe('cover_options');
    expect(card?.people.length).toBeGreaterThan(0);
    const sent = JSON.stringify(model.seen);
    for (const person of card?.people ?? []) expect(sent).not.toContain(person.name);
  });

  it("won't propose what the person can't do", async () => {
    const model = new ScriptedModel([
      () => [tool('propose_claim', { shiftId: '00000000-0000-4000-8000-000000000000' })],
      (turns) => {
        const [result] = lastResults(turns);
        expect(result?.is_error).toBe(true);
        return [{ type: 'text', text: "That shift isn't open." }];
      },
    ]);
    env.ctx.fizz = model;
    const reply = await ask(maya, 'Take that shift');
    expect(reply.body.actions).toEqual([]);
  });

  it('stops after a few steps', async () => {
    env.ctx.fizz = new ScriptedModel(
      Array.from({ length: 10 }, (_, i) => () => [tool('my_hours', {}, `c${i}`)]),
    );
    const reply = await ask(maya, 'Hours?');
    expect(reply.body.text).toMatch(/too many steps/);
  });
});
