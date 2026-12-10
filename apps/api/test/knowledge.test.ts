import {
  type ArticleDto,
  type AuthResponse,
  inlineParts,
  type KnowledgeCategoryDto,
  type KnowledgeHubDto,
  parseArticle,
  type ShopSummary,
} from '@lemonfizz/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, signIn, startTestEnv, type TestEnv } from './helpers';

describe('article formatting', () => {
  it('reads headings, lists and paragraphs', () => {
    expect(
      parseArticle('# Opening up\nUnlock the door.\nTurn the lights on.\n\n- Float\n- Till\n## Closing'),
    ).toEqual([
      { type: 'heading', level: 1, text: 'Opening up' },
      { type: 'paragraph', text: 'Unlock the door.\nTurn the lights on.' },
      { type: 'list', items: ['Float', 'Till'] },
      { type: 'heading', level: 2, text: 'Closing' },
    ]);
  });

  it('only links to http and https, and never treats text as HTML', () => {
    expect(
      inlineParts('See **the guide** at [Square](https://squareup.com/au) or https://lemonfizz.com.au.'),
    ).toEqual([
      { text: 'See ' },
      { text: 'the guide', bold: true },
      { text: ' at ' },
      { text: 'Square', href: 'https://squareup.com/au' },
      { text: ' or ' },
      { text: 'https://lemonfizz.com.au', href: 'https://lemonfizz.com.au' },
      { text: '.' },
    ]);
    expect(inlineParts('[click](javascript:alert(1)) <b>hi</b>')).toEqual([
      { text: 'click' },
      { text: ') <b>hi</b>' },
    ]);
  });
});

describe('Knowledge Hub', () => {
  let env: TestEnv;
  let claire: AuthResponse;
  let jane: AuthResponse;
  let elise: AuthResponse;
  let jo: AuthResponse;
  let shops: ShopSummary[];
  let category: KnowledgeCategoryDto;
  const as = (who: AuthResponse) => ({ token: who.accessToken });
  const shopId = (name: string) => shops.find((s) => s.name === name)?.id ?? '';
  const write = (who: AuthResponse, body: Record<string, unknown>) =>
    api<ArticleDto>(env, 'POST', '/knowledge/articles', { ...as(who), body: { body: 'Text', ...body } });
  const hub = async (who: AuthResponse, query = '') =>
    (await api<KnowledgeHubDto>(env, 'GET', `/knowledge${query}`, as(who))).body;

  beforeAll(async () => {
    env = await startTestEnv();
    [claire, jane, elise, jo] = await Promise.all([
      signIn(env, 'claire@example.com'),
      signIn(env, 'jane@example.com'),
      signIn(env, 'elise@example.com'),
      signIn(env, 'jo@example.com'),
    ]);
    shops = (await api<ShopSummary[]>(env, 'GET', '/shops', as(claire))).body;
  });
  afterAll(async () => {
    await env.close();
  });

  it('is written by people who edit the Knowledge Hub', async () => {
    expect((await write(jo, { title: 'Nope' })).status).toBe(403);
    expect((await api(env, 'POST', '/knowledge/categories', { ...as(jo), body: { name: 'X' } })).status).toBe(
      403,
    );
    const made = await api<KnowledgeCategoryDto>(env, 'POST', '/knowledge/categories', {
      ...as(jane),
      body: { name: 'Shop procedures', description: 'Opening, closing and the till' },
    });
    expect(made.status).toBe(201);
    category = made.body;
    const article = await write(jane, {
      title: 'Opening the shop',
      body: '# Before 9\nCount the **float** and switch on the Square reader.',
      categoryId: category.id,
      pinned: true,
    });
    expect(article.status).toBe(201);
    expect(article.body.author?.name).toBe('Jane');
    expect(article.body.excerpt).toBe('Before 9 Count the float and switch on the Square reader.');
  });

  it('shows readers only published articles meant for them', async () => {
    const draft = await write(claire, { title: 'Draft policy', published: false });
    const blackwood = await write(claire, {
      title: 'Blackwood alarm code',
      body: 'Ask Claire for the code.',
      audience: [{ kind: 'shop', id: shopId('Blackwood') }],
    });
    const forJo = await write(claire, {
      title: 'Note for Jo',
      audience: [{ kind: 'person', id: jo.user.id }],
    });
    const titles = async (who: AuthResponse) => (await hub(who)).articles.map((a) => a.title);

    // Elise trades at Blackwood; Jo only at Mount Barker.
    expect(await titles(elise)).toEqual(expect.arrayContaining(['Opening the shop', 'Blackwood alarm code']));
    expect(await titles(elise)).not.toContain('Draft policy');
    expect(await titles(elise)).not.toContain('Note for Jo');
    expect(await titles(jo)).toEqual(expect.arrayContaining(['Opening the shop', 'Note for Jo']));
    expect(await titles(jo)).not.toContain('Blackwood alarm code');
    expect((await api(env, 'GET', `/knowledge/articles/${blackwood.body.id}`, as(jo))).status).toBe(404);
    expect((await api(env, 'GET', `/knowledge/articles/${draft.body.id}`, as(elise))).status).toBe(404);
    expect((await api(env, 'GET', `/knowledge/articles/${forJo.body.id}`, as(jo))).status).toBe(200);

    // Editors see everything, with who it's for.
    const all = await hub(claire);
    expect(all.canEdit).toBe(true);
    expect(all.articles.map((a) => a.title)).toContain('Draft policy');
    expect(all.articles.find((a) => a.title === 'Blackwood alarm code')?.audience[0]?.target?.name).toBe(
      'Blackwood',
    );
    expect((await hub(elise)).canEdit).toBe(false);
    // Pinned first.
    expect((await hub(elise)).articles[0]?.title).toBe('Opening the shop');
  });

  it('searches titles and text', async () => {
    await write(claire, { title: 'Closing the till', body: 'Count the float again and lock the cash box.' });
    const found = await hub(elise, '?q=float');
    expect(found.articles.map((a) => a.title)).toEqual(
      expect.arrayContaining(['Opening the shop', 'Closing the till']),
    );
    expect((await hub(elise, '?q=alarm')).articles.map((a) => a.title)).toEqual(['Blackwood alarm code']);
    expect((await hub(jo, '?q=alarm')).articles).toEqual([]);
    const titleHit = await hub(elise, '?q=closing');
    expect(titleHit.articles[0]?.title).toBe('Closing the till');
  });

  it('counts and filters by category, and keeps articles when a category goes', async () => {
    const inCategory = await hub(elise, `?categoryId=${category.id}`);
    expect(inCategory.articles.map((a) => a.title)).toEqual(['Opening the shop']);
    expect(inCategory.categories.find((c) => c.id === category.id)?.articleCount).toBe(1);
    expect((await api(env, 'DELETE', `/knowledge/categories/${category.id}`, as(jane))).status).toBe(204);
    const after = await hub(elise);
    expect(after.categories).toEqual([]);
    expect(after.articles.find((a) => a.title === 'Opening the shop')?.category).toBeNull();
  });

  it('edits and deletes articles', async () => {
    const a = await write(claire, { title: 'Old title' });
    const edited = await api<ArticleDto>(env, 'PUT', `/knowledge/articles/${a.body.id}`, {
      ...as(jane),
      body: { title: 'New title', body: 'Updated', published: true },
    });
    expect(edited.body.title).toBe('New title');
    expect(edited.body.updatedBy?.name).toBe('Jane');
    expect((await api(env, 'DELETE', `/knowledge/articles/${a.body.id}`, as(elise))).status).toBe(403);
    expect((await api(env, 'DELETE', `/knowledge/articles/${a.body.id}`, as(claire))).status).toBe(204);
    expect((await hub(elise)).articles.map((x) => x.title)).not.toContain('New title');
  });
});
