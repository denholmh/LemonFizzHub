import { z } from 'zod';
import { AUDIENCE_KINDS, type AudienceDto } from './announcements';
import type { AttachmentDto } from './files';
import type { NamedRef } from './rostering';

// ─── Responses ───────────────────────────────────────────────────────────────

export interface KnowledgeCategoryDto {
  id: string;
  name: string;
  description: string | null;
  /** Articles in it the viewer can see. */
  articleCount: number;
}

export interface ArticleSummaryDto {
  id: string;
  title: string;
  category: NamedRef | null;
  pinned: boolean;
  /** The start of the article, as plain text. */
  excerpt: string;
  updatedAt: string;
  /** Editors only: drafts are false. */
  published: boolean;
  /** Who can read it; empty means everyone. Editors only; empty for others. */
  audience: AudienceDto[];
}

export interface ArticleDto extends ArticleSummaryDto {
  body: string;
  /** Pictures and documents shown under the article. */
  attachments: AttachmentDto[];
  author: NamedRef | null;
  updatedBy: NamedRef | null;
}

export interface KnowledgeHubDto {
  categories: KnowledgeCategoryDto[];
  articles: ArticleSummaryDto[];
  /** The viewer can write and edit articles. */
  canEdit: boolean;
}

// ─── Requests ────────────────────────────────────────────────────────────────

export const knowledgeQuerySchema = z.object({
  q: z.string().trim().max(200).optional(),
  categoryId: z.uuid().optional(),
});

export const categorySchema = z.object({
  name: z.string().trim().min(1, 'Name the category').max(80),
  description: z
    .string()
    .trim()
    .max(300)
    .nullish()
    .transform((v) => v || null),
});
export type CategoryRequest = z.input<typeof categorySchema>;

export const articleSchema = z.object({
  title: z.string().trim().min(1, 'Give it a title').max(160),
  body: z.string().trim().min(1, 'Write the article').max(50_000),
  categoryId: z
    .uuid()
    .nullish()
    .transform((v) => v ?? null),
  pinned: z.boolean().default(false),
  published: z.boolean().default(true),
  /** Pictures and documents, uploaded with POST /files first. The full list, in order. */
  attachmentIds: z.array(z.uuid()).max(20, 'Up to 20 files').default([]),
  /** Leave empty for everyone. */
  audience: z
    .array(
      z.object({
        kind: z.enum(AUDIENCE_KINDS).exclude(['everyone']),
        id: z.uuid(),
      }),
    )
    .max(50)
    .default([]),
});
export type ArticleRequest = z.input<typeof articleSchema>;

// ─── Formatting ──────────────────────────────────────────────────────────────

/**
 * Articles are written in a small, safe subset of Markdown: "# " and "## " headings, "- " or
 * "* " bullet lists, **bold**, [links](https://…) and bare https:// addresses. Anything else is
 * plain text. The web and phone apps render these blocks themselves; nothing is treated as HTML.
 */
export type ArticleBlock =
  | { type: 'heading'; level: 1 | 2; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list'; items: string[] };

export type InlinePart = { text: string; bold?: boolean; href?: string };

export function parseArticle(body: string): ArticleBlock[] {
  const blocks: ArticleBlock[] = [];
  let paragraph: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ type: 'paragraph', text: paragraph.join('\n') });
    if (list.length) blocks.push({ type: 'list', items: list });
    paragraph = [];
    list = [];
  };
  for (const raw of body.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    const heading = /^(#{1,2})\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    if (!line.trim()) {
      flush();
    } else if (heading) {
      flush();
      blocks.push({ type: 'heading', level: heading[1] === '#' ? 1 : 2, text: heading[2] ?? '' });
    } else if (bullet) {
      if (paragraph.length) {
        blocks.push({ type: 'paragraph', text: paragraph.join('\n') });
        paragraph = [];
      }
      list.push(bullet[1] ?? '');
    } else {
      if (list.length) {
        blocks.push({ type: 'list', items: list });
        list = [];
      }
      paragraph.push(line);
    }
  }
  flush();
  return blocks;
}

const SAFE_URL = /^https?:\/\/[^\s<>"]+$/i;

/** Splits a line into plain, bold and linked parts. Only http(s) links are kept as links. */
export function inlineParts(text: string): InlinePart[] {
  const out: InlinePart[] = [];
  const pattern = /\*\*([^*]+)\*\*|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)])/g;
  let last = 0;
  for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ text: m[1], bold: true });
    else if (m[2] !== undefined && m[3] !== undefined)
      out.push(SAFE_URL.test(m[3]) ? { text: m[2], href: m[3] } : { text: m[2] });
    else if (m[4] !== undefined) out.push({ text: m[4], href: m[4] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

/** Plain text for previews and search snippets. */
export function articleExcerpt(body: string, length = 180): string {
  const plain = parseArticle(body)
    .map((b) => (b.type === 'list' ? b.items.join('; ') : b.text))
    .join(' ')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > length ? `${plain.slice(0, length - 1).trimEnd()}…` : plain;
}
