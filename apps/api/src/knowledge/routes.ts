import {
  type ArticleDto,
  type ArticleSummaryDto,
  type AudienceDto,
  type AudienceKind,
  articleExcerpt,
  articleSchema,
  categorySchema,
  type KnowledgeCategoryDto,
  type KnowledgeHubDto,
  knowledgeQuerySchema,
} from '@lemonfizz/shared';
import { and, asc, desc, eq, inArray, isNotNull, or, type SQL, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Actor } from '../access/actor';
import { requireActor } from '../auth/plugin';
import type { AppContext } from '../context';
import type { DbOrTx } from '../db/client';
import {
  businesses,
  groupMembers,
  groups,
  knowledgeArticles,
  knowledgeAudiences,
  knowledgeCategories,
  shops,
  users,
} from '../db/schema';
import { attachmentsOf, removeStored, setAttachments, storageKeysOf } from '../files/routes';
import { badRequest, forbidden, notFound, parse } from '../lib/errors';
import { newId } from '../lib/ids';

const idParams = z.object({ id: z.uuid() });
type ArticleRow = typeof knowledgeArticles.$inferSelect;

const canEdit = (actor: Actor) => actor.can('knowledge.manage');

/**
 * Who can read an article: editors always; otherwise it must be published, and either have no
 * audience (everyone) or name one of the reader's shops, businesses or groups, or the reader.
 */
async function readableBy(db: DbOrTx, actor: Actor): Promise<SQL | undefined> {
  if (canEdit(actor)) return undefined;
  const myGroups = (
    await db.select({ id: groupMembers.groupId }).from(groupMembers).where(eq(groupMembers.userId, actor.id))
  ).map((g) => g.id);
  const mine: [AudienceKind, string[]][] = [
    ['shop', actor.shopIds],
    ['business', actor.businessIds],
    ['group', myGroups],
    ['person', [actor.id]],
  ];
  const matches = mine
    .filter(([, ids]) => ids.length)
    .map(([kind, ids]) => and(eq(knowledgeAudiences.kind, kind), inArray(knowledgeAudiences.targetId, ids)));
  return and(
    isNotNull(knowledgeArticles.publishedAt),
    or(
      sql`not exists (select 1 from ${knowledgeAudiences} where ${knowledgeAudiences.articleId} = ${knowledgeArticles.id})`,
      sql`exists (select 1 from ${knowledgeAudiences} where ${knowledgeAudiences.articleId} = ${knowledgeArticles.id} and (${or(...matches) ?? sql`false`}))`,
    ),
  );
}

export function knowledgeRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;

  async function audiences(ids: string[]): Promise<Map<string, AudienceDto[]>> {
    const out = new Map<string, AudienceDto[]>();
    if (ids.length === 0) return out;
    const rows = await db.select().from(knowledgeAudiences).where(inArray(knowledgeAudiences.articleId, ids));
    const targets = (k: AudienceKind) => [
      ...new Set(rows.filter((r) => r.kind === k).map((r) => r.targetId)),
    ];
    const names = new Map<string, string>();
    const load = async (list: Promise<{ id: string; name: string }[]>) => {
      for (const r of await list) names.set(r.id, r.name);
    };
    if (targets('shop').length)
      await load(
        db
          .select({ id: shops.id, name: shops.name })
          .from(shops)
          .where(inArray(shops.id, targets('shop'))),
      );
    if (targets('group').length)
      await load(
        db
          .select({ id: groups.id, name: groups.name })
          .from(groups)
          .where(inArray(groups.id, targets('group'))),
      );
    if (targets('business').length)
      await load(
        db
          .select({ id: businesses.id, name: businesses.name })
          .from(businesses)
          .where(inArray(businesses.id, targets('business'))),
      );
    if (targets('person').length)
      await load(
        db
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(inArray(users.id, targets('person'))),
      );
    for (const r of rows) {
      out.set(r.articleId, [
        ...(out.get(r.articleId) ?? []),
        { kind: r.kind, target: { id: r.targetId, name: names.get(r.targetId) ?? 'Removed' } },
      ]);
    }
    return out;
  }

  async function summaries(actor: Actor, rows: ArticleRow[]): Promise<ArticleSummaryDto[]> {
    const editor = canEdit(actor);
    const cats = await db.select().from(knowledgeCategories);
    const aud = editor ? await audiences(rows.map((r) => r.id)) : new Map<string, AudienceDto[]>();
    return rows.map((a) => {
      const cat = cats.find((c) => c.id === a.categoryId);
      return {
        id: a.id,
        title: a.title,
        category: cat ? { id: cat.id, name: cat.name } : null,
        pinned: a.pinned,
        excerpt: articleExcerpt(a.body),
        updatedAt: a.updatedAt.toISOString(),
        published: !!a.publishedAt,
        audience: aud.get(a.id) ?? [],
      };
    });
  }

  async function loadReadable(actor: Actor, id: string): Promise<ArticleRow> {
    const [row] = await db
      .select()
      .from(knowledgeArticles)
      .where(and(eq(knowledgeArticles.id, id), await readableBy(db, actor)));
    if (!row) throw notFound('Article not found');
    return row;
  }

  async function full(actor: Actor, row: ArticleRow): Promise<ArticleDto> {
    const [summary] = await summaries(actor, [row]);
    const people = await db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(
        inArray(
          users.id,
          [row.authorId, row.updatedBy].filter((v): v is string => !!v),
        ),
      );
    const person = (id: string | null) => (id ? (people.find((p) => p.id === id) ?? null) : null);
    if (!summary) throw notFound();
    const files = await attachmentsOf(db, ctx.fileLinks, 'articleId', [row.id]);
    return {
      ...summary,
      body: row.body,
      author: person(row.authorId),
      updatedBy: person(row.updatedBy),
      attachments: files.get(row.id) ?? [],
    };
  }

  /** Categories with counts, and the articles the reader can see: by category, or matching a search. */
  app.get('/knowledge', async (req): Promise<KnowledgeHubDto> => {
    const actor = requireActor(req);
    const { q, categoryId } = parse(knowledgeQuerySchema, req.query);
    const visible = await readableBy(db, actor);
    const all = await db
      .select({ id: knowledgeArticles.id, categoryId: knowledgeArticles.categoryId })
      .from(knowledgeArticles)
      .where(visible);
    const categories = await db.select().from(knowledgeCategories).orderBy(asc(knowledgeCategories.name));
    const query = q ? sql`websearch_to_tsquery('english', ${q})` : null;
    const rows = await db
      .select()
      .from(knowledgeArticles)
      .where(
        and(
          visible,
          categoryId ? eq(knowledgeArticles.categoryId, categoryId) : undefined,
          query ? sql`${knowledgeArticles.search} @@ ${query}` : undefined,
        ),
      )
      .orderBy(
        ...(query
          ? [desc(sql`ts_rank(${knowledgeArticles.search}, ${query})`)]
          : [desc(knowledgeArticles.pinned), asc(knowledgeArticles.title)]),
      )
      .limit(200);
    return {
      categories: categories.map(
        (c): KnowledgeCategoryDto => ({
          id: c.id,
          name: c.name,
          description: c.description,
          articleCount: all.filter((a) => a.categoryId === c.id).length,
        }),
      ),
      articles: await summaries(actor, rows),
      canEdit: canEdit(actor),
    };
  });

  app.get('/knowledge/articles/:id', async (req): Promise<ArticleDto> => {
    const actor = requireActor(req);
    const { id } = parse(idParams, req.params);
    return full(actor, await loadReadable(actor, id));
  });

  // ─── Editors ───────────────────────────────────────────────────────────

  const requireEditor = (actor: Actor) => {
    if (!canEdit(actor)) throw forbidden('You do not have permission to edit the Knowledge Hub');
  };

  async function checkCategory(categoryId: string | null) {
    if (!categoryId) return;
    const [c] = await db
      .select({ id: knowledgeCategories.id })
      .from(knowledgeCategories)
      .where(eq(knowledgeCategories.id, categoryId));
    if (!c) throw badRequest('Unknown category');
  }

  app.post('/knowledge/articles', async (req, reply) => {
    const actor = requireActor(req);
    requireEditor(actor);
    const input = parse(articleSchema, req.body);
    await checkCategory(input.categoryId);
    const id = newId();
    const dropped = await db.transaction(async (tx) => {
      await tx.insert(knowledgeArticles).values({
        id,
        categoryId: input.categoryId,
        title: input.title,
        body: input.body,
        pinned: input.pinned,
        publishedAt: input.published ? new Date() : null,
        authorId: actor.id,
        updatedBy: actor.id,
      });
      if (input.audience.length) {
        await tx
          .insert(knowledgeAudiences)
          .values(input.audience.map((t) => ({ id: newId(), articleId: id, kind: t.kind, targetId: t.id })));
      }
      return setAttachments(tx, actor.id, { column: 'articleId', id }, input.attachmentIds);
    });
    await removeStored(ctx.files, dropped);
    const [row] = await db.select().from(knowledgeArticles).where(eq(knowledgeArticles.id, id));
    if (!row) throw notFound();
    return reply.code(201).send(await full(actor, row));
  });

  app.put('/knowledge/articles/:id', async (req): Promise<ArticleDto> => {
    const actor = requireActor(req);
    requireEditor(actor);
    const { id } = parse(idParams, req.params);
    const input = parse(articleSchema, req.body);
    const [existing] = await db.select().from(knowledgeArticles).where(eq(knowledgeArticles.id, id));
    if (!existing) throw notFound('Article not found');
    await checkCategory(input.categoryId);
    const dropped = await db.transaction(async (tx) => {
      await tx
        .update(knowledgeArticles)
        .set({
          categoryId: input.categoryId,
          title: input.title,
          body: input.body,
          pinned: input.pinned,
          publishedAt: input.published ? (existing.publishedAt ?? new Date()) : null,
          updatedBy: actor.id,
          updatedAt: new Date(),
        })
        .where(eq(knowledgeArticles.id, id));
      await tx.delete(knowledgeAudiences).where(eq(knowledgeAudiences.articleId, id));
      if (input.audience.length) {
        await tx
          .insert(knowledgeAudiences)
          .values(input.audience.map((t) => ({ id: newId(), articleId: id, kind: t.kind, targetId: t.id })));
      }
      return setAttachments(tx, actor.id, { column: 'articleId', id }, input.attachmentIds);
    });
    await removeStored(ctx.files, dropped);
    const [row] = await db.select().from(knowledgeArticles).where(eq(knowledgeArticles.id, id));
    if (!row) throw notFound();
    return full(actor, row);
  });

  app.delete('/knowledge/articles/:id', async (req, reply) => {
    const actor = requireActor(req);
    requireEditor(actor);
    const { id } = parse(idParams, req.params);
    const keys = await storageKeysOf(db, 'articleId', id);
    await db.delete(knowledgeArticles).where(eq(knowledgeArticles.id, id));
    await removeStored(ctx.files, keys);
    return reply.code(204).send();
  });

  app.post('/knowledge/categories', async (req, reply) => {
    const actor = requireActor(req);
    requireEditor(actor);
    const input = parse(categorySchema, req.body);
    const id = newId();
    await db.insert(knowledgeCategories).values({ id, ...input });
    return reply.code(201).send({ id, ...input, articleCount: 0 });
  });

  app.put('/knowledge/categories/:id', async (req) => {
    const actor = requireActor(req);
    requireEditor(actor);
    const { id } = parse(idParams, req.params);
    const input = parse(categorySchema, req.body);
    const done = await db
      .update(knowledgeCategories)
      .set(input)
      .where(eq(knowledgeCategories.id, id))
      .returning();
    if (done.length === 0) throw notFound('Category not found');
    return { id, ...input };
  });

  /** Articles in it stay, without a category. */
  app.delete('/knowledge/categories/:id', async (req, reply) => {
    const actor = requireActor(req);
    requireEditor(actor);
    const { id } = parse(idParams, req.params);
    await db.delete(knowledgeCategories).where(eq(knowledgeCategories.id, id));
    return reply.code(204).send();
  });
}
