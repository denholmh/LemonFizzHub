import {
  type AuthResponse,
  type BusinessDetailDto,
  type MyTaskDto,
  type ShopSummary,
  type TaskDto,
  type TaskProgressDto,
  todayIn,
} from '@lemonfizz/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { businesses, businessMembers, notifications, users } from '../src/db/schema';
import { newId } from '../src/lib/ids';
import { addLateJoiners, remindDueTasks } from '../src/tasks/routes';
import { api, signIn, startTestEnv, type TestEnv, waitFor } from './helpers';

let env: TestEnv;
let claire: AuthResponse;
let jane: AuthResponse; // communications admin, without forms and tasks
let maya: AuthResponse; // Wattle & Clay: Mount Barker + Blackwood
let ollie: AuthResponse; // a second login for Wattle & Clay
let ravi: AuthResponse; // Christies Beach only
let shops: ShopSummary[];
const shop = (name: string) => shops.find((s) => s.name === name)?.id ?? '';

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

const as = <T>(auth: AuthResponse, method: string, path: string, body?: unknown) =>
  api<T & { message?: string }>(env, method, path, { token: auth.accessToken, body });
const mine = async (auth: AuthResponse) => (await as<MyTaskDto[]>(auth, 'GET', '/tasks/mine')).body;
const check = (auth: AuthResponse, id: string, itemId: string | null, done: boolean) =>
  as<MyTaskDto>(auth, 'POST', `/tasks/assigned/${id}/check`, { itemId, done });

const OPENING = {
  title: 'Christmas window display',
  description: 'Get the Blackwood window ready for the Christmas market.',
  items: [
    { id: 'lights001', label: 'Hang the fairy lights' },
    { id: 'signs0001', label: 'Put out the price signs' },
  ],
};

describe('tasks', () => {
  let task: TaskDto;
  let mayaTask: MyTaskDto;

  it('is for admins who make tasks', async () => {
    const res = await as(jane, 'POST', '/tasks', { ...OPENING, audience: [{ kind: 'everyone', id: null }] });
    expect(res.status).toBe(403);
    expect((await as(maya, 'GET', '/tasks')).status).toBe(403);
  });

  it('goes to everyone at a shop and tells them', async () => {
    const res = await as<TaskDto>(claire, 'POST', '/tasks', {
      ...OPENING,
      audience: [{ kind: 'shop', id: shop('Blackwood') }],
      dueAt: new Date(Date.now() + 30 * 3_600_000).toISOString(),
    });
    expect(res.status).toBe(201);
    task = res.body;
    expect(task.assigned).toBeGreaterThan(1);
    expect(task.completed).toBe(0);

    const found = (await mine(maya)).find((t) => t.taskId === task.id);
    if (!found) throw new Error('Maya did not get the task');
    mayaTask = found;
    expect(mayaTask).toMatchObject({ done: [], completedAt: null, business: null });
    expect(await mine(ravi)).toHaveLength(0);
    await waitFor(async () => {
      const rows = await env.ctx.db
        .select()
        .from(notifications)
        .where(and(eq(notifications.userId, maya.user.id), eq(notifications.type, 'task.assigned')));
      return rows[0];
    });
  });

  it('is finished when every step is ticked, and not when one is unticked', async () => {
    const one = await check(maya, mayaTask.id, 'lights001', true);
    expect(one.body).toMatchObject({ done: ['lights001'], completedAt: null });
    const both = await check(maya, mayaTask.id, 'signs0001', true);
    expect(both.body.completedAt).not.toBeNull();
    expect(both.body.completedBy?.name).toBe('Maya Thompson');
    const undone = await check(maya, mayaTask.id, 'signs0001', false);
    expect(undone.body.completedAt).toBeNull();
    expect((await check(maya, mayaTask.id, 'nosuchstep', true)).status).toBe(404);
  });

  it("can't be ticked by someone it wasn't sent to", async () => {
    expect((await check(ravi, mayaTask.id, 'lights001', true)).status).toBe(404);
    expect((await check(ollie, mayaTask.id, 'lights001', true)).status).toBe(404);
  });

  it('shows the sender who has finished', async () => {
    await check(maya, mayaTask.id, 'signs0001', true);
    const progress = (await as<TaskProgressDto>(claire, 'GET', `/tasks/${task.id}/progress`)).body;
    expect(progress.task.completed).toBe(1);
    const row = progress.rows.find((r) => r.assignee.name === 'Maya Thompson');
    expect(row?.completedAt).not.toBeNull();
    expect(progress.rows[0]?.completedAt).toBeNull();
  });

  it('keeps ticks when steps change, and works out finished again', async () => {
    await check(maya, mayaTask.id, 'signs0001', false);
    // Maya has ticked only the lights. Taking the signs step away leaves her finished.
    const edited = await as<TaskDto>(claire, 'PUT', `/tasks/${task.id}`, {
      title: OPENING.title,
      items: [OPENING.items[0]],
      dueAt: new Date(Date.now() + 30 * 3_600_000).toISOString(),
    });
    expect(edited.status).toBe(200);
    const after = (await mine(maya)).find((t) => t.id === mayaTask.id);
    expect(after?.done).toEqual(['lights001']);
    expect(after?.completedAt).not.toBeNull();
  });

  it('reminds people who have not finished, once, a day before it is due', async () => {
    const deps = { db: env.ctx.db, notifyQueue: env.ctx.notifyQueue };
    expect(await remindDueTasks(deps, new Date())).toBe(0);
    const soon = new Date(Date.now() + 8 * 3_600_000);
    expect(await remindDueTasks(deps, soon)).toBe(1);
    expect(await remindDueTasks(deps, soon)).toBe(0);
    const sam = (await env.ctx.db.select().from(users).where(eq(users.email, 'sam@example.com')))[0];
    await waitFor(async () => {
      const rows = await env.ctx.db
        .select()
        .from(notifications)
        .where(and(eq(notifications.userId, sam?.id ?? ''), eq(notifications.type, 'task.reminder')));
      return rows[0];
    });
    // Maya had finished, so she isn't reminded.
    const toMaya = await env.ctx.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, maya.user.id), eq(notifications.type, 'task.reminder')));
    expect(toMaya).toHaveLength(0);
  });

  it('takes a task away from everyone when deleted', async () => {
    expect((await as(claire, 'DELETE', `/tasks/${task.id}`)).status).toBe(204);
    expect((await mine(maya)).some((t) => t.taskId === task.id)).toBe(false);
  });
});

describe('tasks for a business, and without steps', () => {
  it('is done once for the business, by any of its logins', async () => {
    const nobody = await as(claire, 'POST', '/tasks', {
      title: 'Send your public liability certificate',
      audience: [{ kind: 'business', id: null }],
    });
    expect(nobody.status).toBe(400);

    const [wattle] = await env.ctx.db.select().from(businesses).where(eq(businesses.name, 'Wattle & Clay'));
    const ok = await as<TaskDto>(claire, 'POST', '/tasks', {
      title: 'Send your public liability certificate',
      audience: [{ kind: 'business', id: wattle?.id }],
      responder: 'business',
    });
    expect(ok.body.assigned).toBe(1);
    const forOllie = (await mine(ollie)).find((t) => t.taskId === ok.body.id);
    const forMaya = (await mine(maya)).find((t) => t.taskId === ok.body.id);
    expect(forOllie?.id).toBe(forMaya?.id);
    expect(forMaya?.business?.name).toBe('Wattle & Clay');

    const done = await check(ollie, forOllie?.id ?? '', null, true);
    expect(done.body.completedBy?.name).toBe('Ollie');
    expect((await mine(maya)).find((t) => t.taskId === ok.body.id)?.completedAt).not.toBeNull();
    const undone = await check(maya, forMaya?.id ?? '', null, false);
    expect(undone.body.completedAt).toBeNull();
  });
});

describe('onboarding tasks', () => {
  const deps = () => ({ db: env.ctx.db, notifyQueue: env.ctx.notifyQueue });
  const WELCOME = {
    title: 'Welcome to Christies Beach',
    items: [
      { id: 'keys00001', label: 'Collect your key from the counter' },
      { id: 'tour00001', label: 'Read the opening and closing guide' },
    ],
    audience: [{ kind: 'shop', id: null as string | null }],
  };

  it('goes to people who join the shop later, once, and only to newcomers when asked', async () => {
    const audience = [{ kind: 'shop', id: shop('Christies Beach') }];
    const sent = await as<TaskDto>(claire, 'POST', '/tasks', {
      ...WELCOME,
      audience,
      autoAdd: true,
      newcomersOnly: true,
    });
    expect(sent.status).toBe(201);
    expect(sent.body).toMatchObject({ assigned: 0, autoAdd: true });
    // Ravi was already at Christies Beach: left out, now and later.
    expect(await addLateJoiners(deps())).toBe(0);
    expect((await mine(ravi)).some((t) => t.taskId === sent.body.id)).toBe(false);

    // A new business starts trading there, with a login.
    const biz = await as<BusinessDetailDto>(claire, 'POST', '/businesses', {
      name: 'Tide Pool Pottery',
      shopIds: [shop('Christies Beach')],
    });
    expect(biz.status).toBe(201);
    const person = await as(claire, 'POST', `/businesses/${biz.body.id}/people`, {
      email: 'tia@example.com',
      name: 'Tia Pool',
    });
    expect(person.status).toBe(201);
    expect(await addLateJoiners(deps())).toBe(1);
    expect(await addLateJoiners(deps())).toBe(0);
    const tia = await signIn(env, 'tia@example.com');
    const hers = (await mine(tia)).find((t) => t.taskId === sent.body.id);
    expect(hers?.items.map((i) => i.label)).toEqual(WELCOME.items.map((i) => i.label));
    await waitFor(async () =>
      (await env.ctx.db.select().from(notifications).where(eq(notifications.userId, tia.user.id))).some(
        (n) => n.type === 'task.assigned' && n.title === 'Task: Welcome to Christies Beach',
      ),
    );

    // Turned off: the next newcomer doesn't get it.
    const off = await as<TaskDto>(claire, 'PUT', `/tasks/${sent.body.id}`, { ...WELCOME, autoAdd: false });
    expect(off.body.autoAdd).toBe(false);
    await as(claire, 'POST', `/businesses/${biz.body.id}/people`, {
      email: 'tom.pool@example.com',
      name: 'Tom Pool',
    });
    expect(await addLateJoiners(deps())).toBe(0);
  });

  it('also goes to those already there, unless asked not to', async () => {
    const sent = await as<TaskDto>(claire, 'POST', '/tasks', {
      ...WELCOME,
      title: 'Christies Beach safety walk-through',
      audience: [{ kind: 'shop', id: shop('Christies Beach') }],
      autoAdd: true,
    });
    expect(sent.status).toBe(201);
    expect(sent.body.assigned).toBeGreaterThan(0);
    expect((await mine(ravi)).some((t) => t.taskId === sent.body.id)).toBe(true);
    expect(await addLateJoiners(deps())).toBe(0);
  });
});

describe('onboarding by agreement type', () => {
  const deps = () => ({ db: env.ctx.db, notifyQueue: env.ctx.notifyQueue });
  let shelf: { id: string; name: string };
  let gumNut: BusinessDetailDto;
  let gemma: AuthResponse;
  let task: TaskDto;

  it('lists agreement type names for people who send forms and tasks', async () => {
    const made = await as<{ id: string; name: string }>(claire, 'POST', '/agreement-types', {
      name: 'Shelf',
      priceCents: 4500,
      frequency: 'week',
    });
    shelf = made.body;
    expect((await as(jane, 'GET', '/agreement-types/names')).status).toBe(403);
    const names = (await as<{ id: string; name: string }[]>(claire, 'GET', '/agreement-types/names')).body;
    expect(names).toEqual([{ id: shelf.id, name: 'Shelf' }]);
  });

  it('checks the target: only agreement types narrow to a shop', async () => {
    const bad = await as(claire, 'POST', '/tasks', {
      title: 'Odd',
      audience: [{ kind: 'shop', id: shop('Blackwood'), shopId: shop('Blackwood') }],
    });
    expect(bad.status).toBe(400);
  });

  it("goes to a business as soon as it's asked to sign an agreement of that type at that shop", async () => {
    const sent = await as<TaskDto>(claire, 'POST', '/tasks', {
      title: 'Shelf onboarding at Blackwood',
      items: [
        { id: 'sign00001', label: 'Sign your agreement' },
        { id: 'label0001', label: 'Read the labelling guide' },
        { id: 'square001', label: 'Join Square' },
      ],
      responder: 'business',
      audience: [{ kind: 'agreement_type', id: shelf.id, shopId: shop('Blackwood') }],
      autoAdd: true,
    });
    expect(sent.status).toBe(201);
    task = sent.body;
    expect(task.assigned).toBe(0);
    expect(task.audience).toEqual([
      {
        kind: 'agreement_type',
        target: { id: shelf.id, name: 'Shelf' },
        shop: { id: shop('Blackwood'), name: 'Blackwood' },
      },
    ]);

    gumNut = (await as<BusinessDetailDto>(claire, 'POST', '/businesses', { name: 'Gum Nut Goods' })).body;
    await as(claire, 'POST', `/businesses/${gumNut.id}/people`, {
      email: 'gemma@example.com',
      name: 'Gemma Nut',
    });
    gemma = await signIn(env, 'gemma@example.com');
    // A draft they haven't been shown yet doesn't count.
    const draft = await as<{ id: string }>(claire, 'POST', `/businesses/${gumNut.id}/agreements`, {
      shopId: shop('Blackwood'),
      typeId: shelf.id,
      startsOn: todayIn('Australia/Adelaide'),
      status: 'draft',
    });
    expect(draft.status).toBe(201);
    expect((await mine(gemma)).some((t) => t.taskId === task.id)).toBe(false);
    // Asked to sign: the checklist arrives straight away, without waiting for the worker.
    expect((await as(claire, 'POST', `/agreements/${draft.body.id}/request-signature`)).status).toBe(200);
    const hers = (await mine(gemma)).find((t) => t.taskId === task.id);
    expect(hers?.items.map((i) => i.label)).toEqual([
      'Sign your agreement',
      'Read the labelling guide',
      'Join Square',
    ]);
    await waitFor(async () =>
      (await env.ctx.db.select().from(notifications).where(eq(notifications.userId, gemma.user.id))).some(
        (n) => n.type === 'task.assigned' && n.title === 'Task: Shelf onboarding at Blackwood',
      ),
    );
    expect(await addLateJoiners(deps())).toBe(0);
  });

  it('leaves out the same type at another shop, and other types', async () => {
    const other = (await as<BusinessDetailDto>(claire, 'POST', '/businesses', { name: 'Fig Tree Co' })).body;
    await as(claire, 'POST', `/businesses/${other.id}/agreements`, {
      shopId: shop('Mount Barker'),
      typeId: shelf.id,
      startsOn: todayIn('Australia/Adelaide'),
    });
    expect(await addLateJoiners(deps())).toBe(0);
    const progress = (await as<TaskDto[]>(claire, 'GET', '/tasks')).body.find((t) => t.id === task.id);
    expect(progress?.assigned).toBe(1);
  });

  it('reaches every holder at any shop when no shop is given', async () => {
    const sent = await as<TaskDto>(claire, 'POST', '/tasks', {
      title: 'Shelf price check',
      responder: 'business',
      audience: [{ kind: 'agreement_type', id: shelf.id }],
    });
    expect(sent.body.assigned).toBe(2);
    // Per person: the logins of those businesses (Fig Tree Co has none yet).
    const each = await as<TaskDto>(claire, 'POST', '/tasks', {
      title: 'Shelf safety briefing',
      audience: [{ kind: 'agreement_type', id: shelf.id }],
    });
    expect(each.body.assigned).toBe(1);
    expect((await mine(gemma)).some((t) => t.taskId === each.body.id)).toBe(true);
  });
});
