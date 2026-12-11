import type {
  AuthResponse,
  FeaturesDto,
  RosterDto,
  RosterRunDto,
  RuleInterpretationDto,
  ShopSummary,
} from '@lemonfizz/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ExplainInput, InterpretInput, RosterAssistant, RuleDraft } from '../src/ai/assistant';
import { Pseudonyms } from '../src/ai/pseudonyms';
import { rosterRuns } from '../src/db/schema';
import { newId } from '../src/lib/ids';
import { api, signIn, startTestEnv, type TestEnv } from './helpers';

/** Records what it was sent and replies with whatever the test set. */
class FakeAssistant implements RosterAssistant {
  interpretCalls: InterpretInput[] = [];
  explainCalls: ExplainInput[] = [];
  draft: RuleDraft = { rules: [], questions: [], notCovered: [] };
  explanation = '';
  async interpretRules(input: InterpretInput) {
    this.interpretCalls.push(input);
    return this.draft;
  }
  async explainRun(input: ExplainInput) {
    this.explainCalls.push(input);
    return this.explanation;
  }
}

describe('pseudonyms', () => {
  it('hides full names, unique first names and businesses, and puts them back', () => {
    const names = new Pseudonyms();
    const people = [
      { id: 'u1', name: 'Maya Thompson' },
      { id: 'u2', name: 'Sam Whitlock' },
      { id: 'u3', name: 'Sam Lee' },
    ];
    const businesses = [{ id: 'b1', name: 'Hills Honey Co' }];
    const hidden = names.hide(
      "Maya can't do more than 2 hours; Sam Lee needs a day off between shifts; Hills Honey Co only at Blackwood. Sam is fine.",
      people,
      businesses,
    );
    expect(hidden).toBe(
      "P1 can't do more than 2 hours; P2 needs a day off between shifts; B1 only at Blackwood. Sam is fine.",
    );
    expect(names.lookup('p1')?.id).toBe('u1');
    expect(names.reveal('P2 and B1')).toBe('Sam Lee and Hills Honey Co');
    // Not inside other words.
    expect(names.hide('Mayan pottery', people, businesses)).toBe('Mayan pottery');
  });
});

describe('AI assistant', () => {
  let env: TestEnv;
  let claire: AuthResponse;
  let jane: AuthResponse;
  let shops: ShopSummary[];
  let rosters: RosterDto[];
  const fake = new FakeAssistant();
  const as = (who: AuthResponse) => ({ token: who.accessToken });
  const shopId = (name: string) => shops.find((s) => s.name === name)?.id ?? '';
  const interpret = (who: AuthResponse, shop: string, text: string) =>
    api<RuleInterpretationDto & { error?: string }>(env, 'POST', '/rules/interpret', {
      ...as(who),
      body: { shopId: shopId(shop), text },
    });

  beforeAll(async () => {
    env = await startTestEnv();
    [claire, jane] = await Promise.all([signIn(env, 'claire@example.com'), signIn(env, 'jane@example.com')]);
    shops = (await api<ShopSummary[]>(env, 'GET', '/shops', as(claire))).body;
    rosters = (await api<RosterDto[]>(env, 'GET', '/rosters', as(claire))).body;
  });
  afterAll(async () => {
    await env.close();
  });

  it('is off without a Claude API key', async () => {
    expect((await api<FeaturesDto>(env, 'GET', '/features', as(claire))).body).toEqual({
      ai: false,
      fizz: false,
    });
    const res = await interpret(claire, 'Blackwood', 'Maya can only do 2 hour shifts');
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('ai_unavailable');
    env.ctx.assistant = fake;
    expect((await api<FeaturesDto>(env, 'GET', '/features', as(claire))).body).toEqual({
      ai: true,
      fizz: false,
    });
  });

  it('turns a description into rule suggestions without sending names', async () => {
    fake.draft = {
      rules: [
        { appliesTo: 'P1', shop: 'S1', kind: 'max_shift', value: 120, reason: 'P1 has a back injury' },
        { appliesTo: 'everyone', shop: 'all', kind: 'rest_days', value: 1, reason: null },
        { appliesTo: 'P9', shop: 'S1', kind: 'max_shift', value: 120, reason: null },
        { appliesTo: 'P1', shop: 'S1', kind: 'max_shift', value: 25, reason: null },
      ],
      questions: ['Which days count as school days for P1?'],
      notCovered: ['P1 prefers mornings'],
    };
    const res = await interpret(
      claire,
      'Blackwood',
      'Maya Thompson can only do 2 hour shifts at Blackwood, back injury.',
    );
    expect(res.status).toBe(200);
    const sent = fake.interpretCalls.at(-1);
    expect(sent?.text).not.toMatch(/Maya|Thompson/);
    expect(sent?.text).toContain('P1');
    expect(sent?.shops.join('\n')).toContain("Blackwood (this roster's shop)");

    const [first, second] = res.body.suggestions;
    expect(res.body.suggestions).toHaveLength(2);
    expect(first?.who).toBe('Maya Thompson');
    expect(first?.where).toBe('Blackwood');
    expect(first?.description).toBe('Shifts of 2h at most');
    expect(first?.rule.reason).toBe('Maya Thompson has a back injury');
    expect(second?.who).toBe('Everyone');
    expect(second?.where).toBe('Every shop');
    expect(res.body.questions).toEqual(['Which days count as school days for Maya Thompson?']);
    expect(res.body.notCovered).toContain('Maya Thompson prefers mornings');
    expect(res.body.notCovered.some((n) => n.includes('choose who'))).toBe(true);
    expect(res.body.notCovered.some((n) => n.includes("isn't allowed"))).toBe(true);

    // Saving a suggestion is an ordinary rule.
    const saved = await api(env, 'POST', '/rules', { ...as(claire), body: first?.rule });
    expect(saved.status).toBe(201);
  });

  it('keeps rules within the shops the admin manages', async () => {
    fake.draft = {
      rules: [{ appliesTo: 'everyone', shop: 'all', kind: 'rest_days', value: 1, reason: null }],
      questions: [],
      notCovered: [],
    };
    expect((await interpret(jane, 'Mount Barker', 'Everyone needs a day off')).status).toBe(403);
    const res = await interpret(jane, 'Blackwood', 'Everyone needs a day off between shifts');
    expect(res.body.suggestions[0]?.where).toBe('Blackwood');
    expect(res.body.questions[0]).toMatch(/this shop only/);
  });

  it('explains a draft once, with business names put back', async () => {
    const roster = rosters.find((r) => r.name === 'Mount Barker');
    const business = { id: newId(), name: 'Hills Honey Co' };
    const runId = newId();
    const summary: Omit<RosterRunDto, 'id' | 'rosterId' | 'from' | 'to' | 'createdBy' | 'createdAt'> = {
      explanation: null,
      status: 'optimal',
      seconds: 1,
      minShiftMinutes: 180,
      maxShiftMinutes: 270,
      filled: 14,
      empty: 1,
      replaced: 0,
      kept: 0,
      neededMinutes: 3720,
      coveredMinutes: 3690,
      demandRatio: 0.8,
      gaps: [{ date: '2027-01-06', start: '16:30', end: '17:00', missing: 1 }],
      businesses: [
        {
          business,
          requiredMinutes: 1800,
          blockTargetMinutes: 1440,
          priorMinutes: 300,
          targetMinutes: 600,
          assignedMinutes: 420,
          capacityMinutes: 420,
          flags: ['low_demand', 'limited_availability'],
        },
      ],
    };
    await env.ctx.db.insert(rosterRuns).values({
      id: runId,
      rosterId: roster?.id ?? '',
      from: '2027-01-04',
      to: '2027-01-10',
      summary: summary as unknown as Record<string, unknown>,
      createdBy: claire.user.id,
    });
    fake.explanation =
      'Nearly everything is covered. B1 is under its share because its people offered fewer hours.';
    const path = `/rosters/${roster?.id}/runs/${runId}/explain`;
    expect((await api(env, 'POST', path, as(jane))).status).toBe(403);
    const res = await api<{ explanation: string }>(env, 'POST', path, as(claire));
    expect(res.status).toBe(200);
    expect(res.body.explanation).toBe(
      'Nearly everything is covered. B1 is under its share because its people offered fewer hours.'.replace(
        'B1',
        'Hills Honey Co',
      ),
    );
    const facts = fake.explainCalls.at(-1)?.facts ?? '';
    expect(facts).not.toContain('Hills Honey');
    expect(facts).toContain('B1: share 10h; given 7h (70%)');
    expect(facts).toContain('Limited availability');

    // Kept with the draft, and not asked for again.
    const again = await api<{ explanation: string }>(env, 'POST', path, as(claire));
    expect(again.body.explanation).toBe(res.body.explanation);
    expect(fake.explainCalls).toHaveLength(1);
    const runs = await api<RosterRunDto[]>(env, 'GET', `/rosters/${roster?.id}/runs`, as(claire));
    expect(runs.body.find((r) => r.id === runId)?.explanation).toBe(res.body.explanation);
  });
});
