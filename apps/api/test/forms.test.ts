import type {
  AuthResponse,
  FormAssignmentDto,
  FormDto,
  FormRequest,
  FormResponsesDto,
  MyFormDto,
  ShopSummary,
} from '@lemonfizz/shared';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { businesses, businessMembers, businessShops, notifications, users } from '../src/db/schema';
import { remindDueForms, sendDueForms } from '../src/forms/routes';
import { toCsv } from '../src/lib/csv';
import { newId } from '../src/lib/ids';
import { api, signIn, startTestEnv, type TestEnv, waitFor } from './helpers';

let env: TestEnv;
let claire: AuthResponse; // owner
let jane: AuthResponse; // communications admin, without forms
let maya: AuthResponse; // Wattle & Clay: Mount Barker + Blackwood
let ollie: AuthResponse; // a second login for Wattle & Clay
let ravi: AuthResponse; // Christies Beach only
let shops: ShopSummary[];
const shop = (name: string) => {
  const s = shops.find((x) => x.name === name);
  if (!s) throw new Error(`no shop ${name}`);
  return s.id;
};

beforeAll(async () => {
  env = await startTestEnv();
  claire = await signIn(env, 'claire@example.com');
  jane = await signIn(env, 'jane@example.com');
  maya = await signIn(env, 'maya@example.com');
  ravi = await signIn(env, 'ravi@example.com');
  const [wattle] = await env.ctx.db.select().from(businesses).where(eq(businesses.name, 'Wattle & Clay'));
  const ollieId = newId();
  await env.ctx.db
    .insert(users)
    .values({ id: ollieId, email: 'ollie@example.com', name: 'Ollie', status: 'active' });
  await env.ctx.db
    .insert(businessMembers)
    .values({ businessId: wattle?.id ?? '', userId: ollieId, role: 'member' });
  ollie = await signIn(env, 'ollie@example.com');
  shops = (await api<ShopSummary[]>(env, 'GET', '/shops', { token: claire.accessToken })).body;
});
afterAll(async () => {
  await env.close();
});

const STOCKTAKE: FormRequest = {
  title: 'December stocktake',
  description: 'Tell us how your stock is going before the Christmas rush.',
  questions: [
    { id: 'q1count01', kind: 'number', label: 'How many items are on the shelf?', required: true },
    { id: 'q2restock', kind: 'yes_no', label: 'Will you restock before Christmas?', required: true },
    {
      id: 'q3colours',
      kind: 'choices',
      label: 'Which colours sell best?',
      options: ['Green', 'Blue', 'Ochre'],
    },
    { id: 'q4notes01', kind: 'long_text', label: 'Anything else?' },
  ],
};

const as = <T>(auth: AuthResponse, method: string, path: string, body?: unknown) =>
  api<T & { error?: string; message?: string; details?: Record<string, string> }>(env, method, path, {
    token: auth.accessToken,
    body,
  });

describe('building forms', () => {
  it('is for admins who make forms', async () => {
    expect((await as(jane, 'GET', '/forms')).status).toBe(403);
    expect((await as(maya, 'POST', '/forms', STOCKTAKE)).status).toBe(403);
  });

  it('checks the questions make sense', async () => {
    const oneOption = await as(claire, 'POST', '/forms', {
      title: 'Bad',
      questions: [{ id: 'aaaaaa01', kind: 'choice', label: 'Pick', options: ['Only one'] }],
    });
    expect(oneOption.status).toBe(400);
    expect(oneOption.body.message).toContain('at least two options');
    const twins = await as(claire, 'POST', '/forms', {
      title: 'Bad',
      questions: [
        { id: 'aaaaaa01', kind: 'short_text', label: 'A' },
        { id: 'aaaaaa01', kind: 'short_text', label: 'B' },
      ],
    });
    expect(twins.status).toBe(400);
  });
});

describe('sending and answering', () => {
  let form: FormDto;
  let sent: FormAssignmentDto;
  let mayaForm: MyFormDto;

  beforeAll(async () => {
    form = (await as<FormDto>(claire, 'POST', '/forms', STOCKTAKE)).body;
  });

  it('sends to everyone at a shop, and tells them', async () => {
    const res = await as<FormAssignmentDto>(claire, 'POST', `/forms/${form.id}/send`, {
      audience: [{ kind: 'shop', id: shop('Blackwood') }],
      closesAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    });
    expect(res.status).toBe(201);
    sent = res.body;
    expect(sent).toMatchObject({
      state: 'open',
      responder: 'person',
      answered: 0,
      title: 'December stocktake',
    });
    expect(sent.expected).toBeGreaterThan(1);
    expect(sent.audience).toEqual([
      { kind: 'shop', target: { id: shop('Blackwood'), name: 'Blackwood' }, shop: null },
    ]);

    const mine = (await as<MyFormDto[]>(maya, 'GET', '/forms/mine')).body;
    const found = mine.find((f) => f.assignmentId === sent.id);
    if (!found) throw new Error('Maya was not asked');
    mayaForm = found;
    expect(mayaForm).toMatchObject({ open: true, answers: null, business: null });
    expect(mayaForm.questions).toHaveLength(4);
    expect((await as<MyFormDto[]>(ravi, 'GET', '/forms/mine')).body).toHaveLength(0);

    const mayaId =
      (await env.ctx.db.select().from(users).where(eq(users.email, 'maya@example.com')))[0]?.id ?? '';
    await waitFor(async () => {
      const rows = await env.ctx.db
        .select()
        .from(notifications)
        .where(and(eq(notifications.userId, mayaId), eq(notifications.type, 'form.assigned')));
      return rows[0];
    });
  });

  it('keeps what was sent when the form changes later', async () => {
    await as(claire, 'PUT', `/forms/${form.id}`, {
      ...STOCKTAKE,
      title: 'Stocktake (new)',
      questions: STOCKTAKE.questions.slice(0, 1),
    });
    const again = (await as<MyFormDto>(maya, 'GET', `/forms/responses/${mayaForm.id}`)).body;
    expect(again.title).toBe('December stocktake');
    expect(again.questions).toHaveLength(4);
  });

  it('checks answers and says which need another look', async () => {
    const missing = await as(maya, 'PUT', `/forms/responses/${mayaForm.id}`, { answers: { q1count01: 12 } });
    expect(missing.status).toBe(400);
    expect(missing.body.details).toEqual({ q2restock: 'Please answer this' });
    const wrongOption = await as(maya, 'PUT', `/forms/responses/${mayaForm.id}`, {
      answers: { q1count01: 12, q2restock: true, q3colours: ['Purple'] },
    });
    expect(wrongOption.status).toBe(400);
    expect(wrongOption.body.details).toEqual({ q3colours: 'Choose from the options' });
  });

  it('saves answers, tidied, and lets them be changed while open', async () => {
    const res = await as<MyFormDto>(maya, 'PUT', `/forms/responses/${mayaForm.id}`, {
      answers: {
        q1count01: '40',
        q2restock: true,
        q3colours: ['Ochre', 'Green'],
        q4notes01: '  =SUM(A1)  ',
        junk: 1,
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.answers).toEqual({
      q1count01: 40,
      q2restock: true,
      q3colours: ['Green', 'Ochre'],
      q4notes01: '=SUM(A1)',
    });
    expect(res.body.submittedBy?.name).toBe('Maya Thompson');
    const changed = await as<MyFormDto>(maya, 'PUT', `/forms/responses/${mayaForm.id}`, {
      answers: { q1count01: 38, q2restock: false, q4notes01: '=SUM(A1)' },
    });
    expect(changed.body.answers?.q1count01).toBe(38);
  });

  it("won't let someone answer another person's form", async () => {
    expect((await as(ravi, 'PUT', `/forms/responses/${mayaForm.id}`, { answers: {} })).status).toBe(404);
    expect((await as(ollie, 'GET', `/forms/responses/${mayaForm.id}`)).status).toBe(404);
  });

  it('shows the answers and exports them for Excel', async () => {
    const res = (await as<FormResponsesDto>(claire, 'GET', `/forms/assignments/${sent.id}/responses`)).body;
    expect(res.assignment.answered).toBe(1);
    expect(res.responses[0]).toMatchObject({
      responder: { name: 'Maya Thompson' },
      answers: { q1count01: 38 },
    });
    expect(res.responses.slice(1).every((r) => r.answers === null)).toBe(true);

    const csv = (
      await as<{ fileName: string; csv: string }>(claire, 'GET', `/forms/assignments/${sent.id}/export`)
    ).body;
    expect(csv.fileName).toBe('december-stocktake-responses.csv');
    expect(csv.csv.startsWith('﻿Person,Answered by,Answered at,How many items are on the shelf?')).toBe(true);
    const mayaRow = csv.csv.split('\r\n').find((l) => l.startsWith('Maya Thompson'));
    expect(mayaRow).toContain(",38,No,,'=SUM(A1)");
    expect(csv.csv).toContain('Not answered');
  });

  it('stops taking answers once closed, but still shows the form', async () => {
    const closed = await as<FormAssignmentDto>(claire, 'POST', `/forms/assignments/${sent.id}/close`);
    expect(closed.body.state).toBe('closed');
    const late = await as(maya, 'PUT', `/forms/responses/${mayaForm.id}`, {
      answers: { q1count01: 1, q2restock: true },
    });
    expect(late.status).toBe(409);
    const mine = (await as<MyFormDto[]>(maya, 'GET', '/forms/mine')).body;
    expect(mine.find((f) => f.id === mayaForm.id)?.open).toBe(false);
  });

  it('puts a form away without touching what was sent', async () => {
    expect((await as(claire, 'DELETE', `/forms/${form.id}`)).status).toBe(204);
    const list = (await as<FormDto[]>(claire, 'GET', '/forms')).body;
    expect(list.some((f) => f.id === form.id)).toBe(false);
    const sentList = (await as<FormAssignmentDto[]>(claire, 'GET', '/forms/assignments')).body;
    expect(sentList.some((a) => a.id === sent.id)).toBe(true);
  });
});

describe('one answer per business', () => {
  it('asks each business once; any of its logins can answer', async () => {
    const form = (
      await as<FormDto>(claire, 'POST', '/forms', {
        title: 'Insurance details',
        questions: [{ id: 'insurer01', kind: 'short_text', label: 'Who is your insurer?', required: true }],
      })
    ).body;
    const sent = (
      await as<FormAssignmentDto>(claire, 'POST', `/forms/${form.id}/send`, {
        audience: [{ kind: 'shop', id: shop('Mount Barker') }],
        responder: 'business',
      })
    ).body;
    const trading = await env.ctx.db
      .select()
      .from(businessShops)
      .where(inArray(businessShops.shopId, [shop('Mount Barker')]));
    expect(sent.expected).toBe(trading.length);

    const forMaya = (await as<MyFormDto[]>(maya, 'GET', '/forms/mine')).body.find(
      (f) => f.assignmentId === sent.id,
    );
    const forOllie = (await as<MyFormDto[]>(ollie, 'GET', '/forms/mine')).body.find(
      (f) => f.assignmentId === sent.id,
    );
    expect(forMaya?.business?.name).toBe('Wattle & Clay');
    expect(forOllie?.id).toBe(forMaya?.id);

    await as(ollie, 'PUT', `/forms/responses/${forOllie?.id}`, {
      answers: { insurer01: 'Craft Cover Mutual' },
    });
    const seen = (await as<MyFormDto>(maya, 'GET', `/forms/responses/${forMaya?.id}`)).body;
    expect(seen.answers).toEqual({ insurer01: 'Craft Cover Mutual' });
    expect(seen.submittedBy?.name).toBe('Ollie');

    const res = (await as<FormResponsesDto>(claire, 'GET', `/forms/assignments/${sent.id}/responses`)).body;
    expect(res.responses[0]?.responder.name).toBe('Wattle & Clay');
  });
});

describe('scheduling and reminders', () => {
  it('sends at the set time and reminds a day before it closes', async () => {
    const form = (
      await as<FormDto>(claire, 'POST', '/forms', {
        title: 'Christmas hours',
        questions: [{ id: 'hours0001', kind: 'short_text', label: 'Hours you can do', required: true }],
      })
    ).body;
    const opensAt = new Date(Date.now() + 2 * 3_600_000);
    const closesAt = new Date(Date.now() + 30 * 3_600_000);
    const sent = (
      await as<FormAssignmentDto>(claire, 'POST', `/forms/${form.id}/send`, {
        audience: [{ kind: 'person', id: maya.user.id }],
        opensAt: opensAt.toISOString(),
        closesAt: closesAt.toISOString(),
      })
    ).body;
    expect(sent.state).toBe('scheduled');
    expect(
      (await as<MyFormDto[]>(maya, 'GET', '/forms/mine')).body.some((f) => f.assignmentId === sent.id),
    ).toBe(false);

    const deps = { db: env.ctx.db, notifyQueue: env.ctx.notifyQueue };
    expect(await sendDueForms(deps, new Date())).toBe(0);
    expect(await sendDueForms(deps, new Date(opensAt.getTime() + 1000))).toBe(1);
    expect(
      (await as<MyFormDto[]>(maya, 'GET', '/forms/mine')).body.some((f) => f.assignmentId === sent.id),
    ).toBe(true);

    expect(await remindDueForms(deps, new Date())).toBe(0);
    const dayBefore = new Date(closesAt.getTime() - 20 * 3_600_000);
    expect(await remindDueForms(deps, dayBefore)).toBeGreaterThanOrEqual(1);
    expect(await remindDueForms(deps, dayBefore)).toBe(0);
    await waitFor(async () => {
      const rows = await env.ctx.db
        .select()
        .from(notifications)
        .where(and(eq(notifications.userId, maya.user.id), eq(notifications.type, 'form.reminder')));
      return rows[0];
    });
  });

  it('can call off a scheduled send, but not one that has gone out', async () => {
    const form = (
      await as<FormDto>(claire, 'POST', '/forms', {
        title: 'Later',
        questions: [{ id: 'later0001', kind: 'yes_no', label: 'OK?' }],
      })
    ).body;
    const later = (
      await as<FormAssignmentDto>(claire, 'POST', `/forms/${form.id}/send`, {
        audience: [{ kind: 'everyone', id: null }],
        opensAt: new Date(Date.now() + 86_400_000).toISOString(),
      })
    ).body;
    expect((await as(claire, 'DELETE', `/forms/assignments/${later.id}`)).status).toBe(204);
    const now = (
      await as<FormAssignmentDto>(claire, 'POST', `/forms/${form.id}/send`, {
        audience: [{ kind: 'person', id: maya.user.id }],
      })
    ).body;
    expect((await as(claire, 'DELETE', `/forms/assignments/${now.id}`)).status).toBe(409);
  });
});

describe('CSV', () => {
  it('quotes what needs quoting and defuses formulas', () => {
    expect(toCsv([['a,b', 'say "hi"', '+61 400', '-12', 3, '@x']])).toBe(
      '﻿"a,b","say ""hi""",\'+61 400,-12,3,\'@x\r\n',
    );
  });
});
