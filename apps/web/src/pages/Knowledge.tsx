import {
  type ArticleDto,
  type ArticleRequest,
  AUDIENCE_LABELS,
  type AudienceKind,
  type KnowledgeCategoryDto,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, BookOpen, FolderCog, Pencil, Pin, Plus, Search, Trash, X } from 'lucide-react';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ArticleBody } from '../components/ArticleBody';
import { AttachmentField, MessageAttachments, usePendingFiles } from '../components/Attachments';
import {
  Button,
  Dialog,
  EmptyState,
  FormError,
  IconButton,
  PageHeader,
  Spinner,
  useToast,
} from '../components/ui';
import { api } from '../lib/api';
import { relative } from '../lib/format';
import { errorMessage } from '../lib/rostering';

const knowledgeKey = ['knowledge'] as const;

export function KnowledgePage() {
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [editing, setEditing] = useState<ArticleDto | 'new' | null>(null);
  const [categories, setCategories] = useState(false);
  const hub = useQuery({
    queryKey: [...knowledgeKey, 'hub', search, categoryId],
    queryFn: () => api.knowledge.hub({ q: search || undefined, categoryId: categoryId ?? undefined }),
  });

  // Search as they type, after a short pause.
  useEffect(() => {
    const t = setTimeout(() => setSearch(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);

  const data = hub.data;
  return (
    <div className="page">
      <PageHeader
        eyebrow="Workspace"
        title="Knowledge Hub"
        description="How things are done at Lemon Fizz: shop procedures, policies, guides and contacts."
        actions={
          data?.canEdit ? (
            <>
              <Button icon={<FolderCog />} onClick={() => setCategories(true)}>
                Categories
              </Button>
              <Button variant="primary" icon={<Plus />} onClick={() => setEditing('new')}>
                New article
              </Button>
            </>
          ) : null
        }
      />
      <div className="field" style={{ maxWidth: '32rem' }}>
        <label htmlFor="knowledge-search" className="visually-hidden">
          Search the Knowledge Hub
        </label>
        <span className="search-input">
          <Search aria-hidden />
          <input
            id="knowledge-search"
            className="input"
            type="search"
            placeholder="Search articles"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </span>
      </div>
      {data?.categories.length ? (
        <div className="segmented wrap" role="tablist" aria-label="Category">
          <button type="button" role="tab" aria-selected={!categoryId} onClick={() => setCategoryId(null)}>
            All
          </button>
          {data.categories.map((c) => (
            <button
              key={c.id}
              type="button"
              role="tab"
              aria-selected={categoryId === c.id}
              onClick={() => setCategoryId(c.id)}
            >
              {c.name} <span className="count">{c.articleCount}</span>
            </button>
          ))}
        </div>
      ) : null}

      {hub.isPending ? (
        <Spinner />
      ) : !data?.articles.length ? (
        <div className="card">
          <EmptyState icon={<BookOpen />} title={search ? 'Nothing matches that' : 'No articles yet'}>
            <p>
              {search
                ? 'Try other words, or ask in your shop chat.'
                : data?.canEdit
                  ? 'Write the first one: opening and closing, the till, who to call.'
                  : 'Guides and procedures from Lemon Fizz will appear here.'}
            </p>
          </EmptyState>
        </div>
      ) : (
        <section className="grid" style={{ '--min': '20rem' } as React.CSSProperties} aria-label="Articles">
          {data.articles.map((a) => (
            <Link key={a.id} to={`/knowledge/${a.id}`} className="card article-card">
              <span className="row wrap" style={{ '--gap': '0.35rem' } as React.CSSProperties}>
                {a.pinned ? (
                  <span className="tag">
                    <Pin aria-hidden /> Pinned
                  </span>
                ) : null}
                {a.category ? <span className="tag">{a.category.name}</span> : null}
                {a.published ? null : <span className="tag danger">Draft</span>}
                {a.audience.length ? <span className="tag">Limited audience</span> : null}
              </span>
              <strong>{a.title}</strong>
              <span className="small muted">{a.excerpt}</span>
              <span className="small muted">Updated {relative(a.updatedAt)}</span>
            </Link>
          ))}
        </section>
      )}

      <ArticleEditor editing={editing} categories={data?.categories ?? []} onClose={() => setEditing(null)} />
      <CategoriesDialog
        open={categories}
        categories={data?.categories ?? []}
        onClose={() => setCategories(false)}
      />
    </div>
  );
}

export function ArticlePage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const article = useQuery({
    queryKey: [...knowledgeKey, 'article', id],
    queryFn: () => api.knowledge.article(id),
  });
  const hub = useQuery({ queryKey: [...knowledgeKey, 'hub', '', null], queryFn: () => api.knowledge.hub() });
  const [editing, setEditing] = useState<ArticleDto | null>(null);

  async function remove(a: ArticleDto) {
    if (!window.confirm(`Delete "${a.title}"? This can't be undone.`)) return;
    try {
      await api.knowledge.removeArticle(a.id);
      await queryClient.invalidateQueries({ queryKey: knowledgeKey });
      toast('Article deleted');
      navigate('/knowledge');
    } catch (err) {
      toast(errorMessage(err, 'Could not delete it.'), 'error');
    }
  }

  if (article.isPending) return <Spinner />;
  if (article.isError || !article.data) {
    return (
      <div className="page">
        <EmptyState icon={<BookOpen />} title="Article not found">
          <p>
            It may have been removed. <Link to="/knowledge">Back to the Knowledge Hub</Link>
          </p>
        </EmptyState>
      </div>
    );
  }
  const a = article.data;
  return (
    <div className="page">
      <Link to="/knowledge" className="back-link">
        <ArrowLeft aria-hidden /> Knowledge Hub
      </Link>
      <article className="card stack article" aria-labelledby="article-title">
        <div className="row wrap spread">
          <div className="stack" style={{ '--gap': '0.25rem' } as React.CSSProperties}>
            {a.category ? <span className="eyebrow">{a.category.name}</span> : null}
            <h1 id="article-title">{a.title}</h1>
            <span className="small muted">
              {a.updatedBy ? `Updated by ${a.updatedBy.name}, ` : 'Updated '}
              {relative(a.updatedAt)}
              {a.published ? '' : ' · Draft'}
              {a.audience.length
                ? ` · For ${a.audience.map((t) => t.target?.name ?? AUDIENCE_LABELS[t.kind]).join(', ')}`
                : ''}
            </span>
          </div>
          {hub.data?.canEdit ? (
            <span className="row" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
              <Button size="sm" icon={<Pencil />} onClick={() => setEditing(a)}>
                Edit
              </Button>
              <Button size="sm" variant="ghost" icon={<Trash />} onClick={() => void remove(a)}>
                Delete
              </Button>
            </span>
          ) : null}
        </div>
        <ArticleBody body={a.body} />
        <MessageAttachments attachments={a.attachments} />
      </article>
      <ArticleEditor
        editing={editing}
        categories={hub.data?.categories ?? []}
        onClose={() => setEditing(null)}
      />
    </div>
  );
}

// ─── Editing ─────────────────────────────────────────────────────────────────

type Target = { kind: Exclude<AudienceKind, 'everyone'>; id: string; name: string };

function ArticleEditor({
  editing,
  categories,
  onClose,
}: {
  editing: ArticleDto | 'new' | null;
  categories: KnowledgeCategoryDto[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const id = useId();
  const open = editing !== null;
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [pinned, setPinned] = useState(false);
  const [published, setPublished] = useState(true);
  const [audience, setAudience] = useState<Target[]>([]);
  const [addKind, setAddKind] = useState<Target['kind']>('shop');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tray = usePendingFiles();
  const { reset } = tray;
  const shops = useQuery({ queryKey: ['shops'], queryFn: api.shops, enabled: open });
  const directory = useQuery({ queryKey: ['directory'], queryFn: api.directory, enabled: open });
  const people = useQuery({ queryKey: ['people'], queryFn: api.people, enabled: open });
  const groups = useQuery({
    queryKey: ['rosters', 'groups'],
    queryFn: api.settings.groups,
    enabled: open,
    retry: false,
  });

  useEffect(() => {
    if (!editing) return;
    setError(null);
    if (editing === 'new') {
      setTitle('');
      setBody('');
      setCategoryId('');
      setPinned(false);
      setPublished(true);
      setAudience([]);
      reset();
      return;
    }
    reset(editing.attachments);
    setTitle(editing.title);
    setBody(editing.body);
    setCategoryId(editing.category?.id ?? '');
    setPinned(editing.pinned);
    setPublished(editing.published);
    setAudience(
      editing.audience.flatMap((t) =>
        t.kind !== 'everyone' && t.target ? [{ kind: t.kind, id: t.target.id, name: t.target.name }] : [],
      ),
    );
  }, [editing, reset]);

  const choices: Record<Target['kind'], { id: string; name: string }[]> = {
    shop: shops.data ?? [],
    group: groups.data ?? [],
    business: directory.data ?? [],
    person: people.data ?? [],
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (tray.uploading) return setError('Wait for the files to finish uploading.');
    if (tray.failed) return setError('Remove the files that could not be uploaded.');
    setBusy(true);
    setError(null);
    const request: ArticleRequest = {
      title,
      body,
      categoryId: categoryId || null,
      pinned,
      published,
      audience: audience.map((t) => ({ kind: t.kind, id: t.id })),
      attachmentIds: tray.readyIds,
    };
    try {
      const saved =
        editing && editing !== 'new'
          ? await api.knowledge.updateArticle(editing.id, request)
          : await api.knowledge.createArticle(request);
      await queryClient.invalidateQueries({ queryKey: knowledgeKey });
      toast(published ? 'Article saved' : 'Saved as a draft');
      onClose();
      if (editing === 'new') navigate(`/knowledge/${saved.id}`);
    } catch (err) {
      setError(errorMessage(err, 'Could not save the article.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title={editing && editing !== 'new' ? 'Edit article' : 'New article'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={`${id}-form`} busy={busy}>
            {published ? 'Save' : 'Save draft'}
          </Button>
        </>
      }
    >
      <form id={`${id}-form`} className="stack" onSubmit={save}>
        <div className="field">
          <label htmlFor={`${id}-title`}>Title</label>
          <input
            id={`${id}-title`}
            className="input"
            required
            maxLength={160}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-category`}>Category</label>
          <select
            id={`${id}-category`}
            className="select"
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
          >
            <option value="">None</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-body`}>Article</label>
          <textarea
            id={`${id}-body`}
            className="textarea mono"
            rows={14}
            required
            maxLength={50_000}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <span className="small muted">
            Start a line with # for a heading, ## for a smaller one, or - for a bullet. **Bold**, and links
            like [Square help](https://squareup.com/help/au).
          </span>
        </div>
        <AttachmentField
          tray={tray}
          limit={20}
          hint="Shown under the article: photos, videos, PDFs and Office documents."
        />

        <fieldset className="field">
          <legend>Who can read it</legend>
          {audience.length ? (
            <ul className="audience">
              {audience.map((t) => (
                <li key={`${t.kind}:${t.id}`} className="tag">
                  {t.name} ({AUDIENCE_LABELS[t.kind].toLowerCase()})
                  <IconButton
                    label={`Remove ${t.name}`}
                    size="sm"
                    onClick={() => setAudience(audience.filter((x) => x !== t))}
                  >
                    <X />
                  </IconButton>
                </li>
              ))}
            </ul>
          ) : (
            <p className="small muted">Everyone. Add shops, groups, businesses or people to limit it.</p>
          )}
          <div className="row wrap" style={{ alignItems: 'flex-end' }}>
            <div className="field">
              <label htmlFor={`${id}-kind`}>Limit to</label>
              <select
                id={`${id}-kind`}
                className="select"
                value={addKind}
                onChange={(e) => setAddKind(e.target.value as Target['kind'])}
              >
                {(['shop', 'group', 'business', 'person'] as const).map((k) => (
                  <option key={k} value={k}>
                    {AUDIENCE_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor={`${id}-target`}>{AUDIENCE_LABELS[addKind]}</label>
              <select
                id={`${id}-target`}
                className="select"
                value=""
                onChange={(e) => {
                  const item = choices[addKind].find((c) => c.id === e.target.value);
                  if (item && !audience.some((t) => t.kind === addKind && t.id === item.id)) {
                    setAudience([...audience, { kind: addKind, id: item.id, name: item.name }]);
                  }
                }}
              >
                <option value="">Choose…</option>
                {choices[addKind].map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </fieldset>

        <label className="check">
          <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
          <span>Pin it to the top</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={published} onChange={(e) => setPublished(e.target.checked)} />
          <span>Published (untick to keep it as a draft only editors see)</span>
        </label>
        <FormError message={error} />
      </form>
    </Dialog>
  );
}

function CategoriesDialog({
  open,
  categories,
  onClose,
}: {
  open: boolean;
  categories: KnowledgeCategoryDto[];
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const id = useId();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function add(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api.knowledge.createCategory({ name });
      setName('');
      await queryClient.invalidateQueries({ queryKey: knowledgeKey });
    } catch (err) {
      setError(errorMessage(err, 'Could not add the category.'));
    }
  }

  async function remove(c: KnowledgeCategoryDto) {
    if (!window.confirm(`Delete "${c.name}"? Its articles stay, without a category.`)) return;
    try {
      await api.knowledge.removeCategory(c.id);
      await queryClient.invalidateQueries({ queryKey: knowledgeKey });
      toast('Category deleted');
    } catch (err) {
      toast(errorMessage(err, 'Could not delete it.'), 'error');
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title="Categories">
      <div className="stack">
        {categories.length ? (
          <ul className="list">
            {categories.map((c) => (
              <li key={c.id} className="row spread">
                <span>
                  {c.name} <span className="small muted">({c.articleCount})</span>
                </span>
                <IconButton label={`Delete ${c.name}`} size="sm" onClick={() => void remove(c)}>
                  <Trash />
                </IconButton>
              </li>
            ))}
          </ul>
        ) : (
          <p className="small muted">No categories yet.</p>
        )}
        <form className="row" style={{ alignItems: 'flex-end' }} onSubmit={add}>
          <div className="field grow">
            <label htmlFor={`${id}-name`}>New category</label>
            <input
              id={`${id}-name`}
              className="input"
              required
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <Button type="submit" icon={<Plus />}>
            Add
          </Button>
        </form>
        <FormError message={error} />
      </div>
    </Dialog>
  );
}
