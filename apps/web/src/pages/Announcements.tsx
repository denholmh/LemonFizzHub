import {
  type AnnouncementDto,
  type AnnouncementRequest,
  AUDIENCE_LABELS,
  type AudienceKind,
  hasPermission,
  type SentAnnouncementDto,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Megaphone, Pencil, Pin, Plus, Send, Trash, Users, X } from 'lucide-react';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { useSearchParams } from 'react-router';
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
import { plural, relative } from '../lib/format';
import { errorMessage } from '../lib/rostering';
import { useMe } from '../lib/session';

export const announcementKeys = {
  inbox: ['announcements', 'inbox'] as const,
  sent: ['announcements', 'sent'] as const,
};

export const useAnnouncements = () =>
  useQuery({ queryKey: announcementKeys.inbox, queryFn: api.announcements.list });

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-AU', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });

export function AnnouncementsPage() {
  const me = useMe();
  const publisher = hasPermission(me.permissions, me.isOwner, 'announcements.publish');
  const [params, setParams] = useSearchParams();
  const tab = publisher && params.get('tab') === 'sent' ? 'sent' : 'inbox';
  const [composing, setComposing] = useState<SentAnnouncementDto | 'new' | null>(null);

  return (
    <div className="page">
      <PageHeader
        eyebrow="Workspace"
        title="Announcements"
        description="News and changes from Lemon Fizz. Some ask you to confirm you've read them."
        actions={
          publisher ? (
            <Button variant="primary" icon={<Plus />} onClick={() => setComposing('new')}>
              New announcement
            </Button>
          ) : null
        }
      />
      {publisher ? (
        <div className="segmented" role="tablist" aria-label="Section">
          {(
            [
              ['inbox', 'For you'],
              ['sent', 'Sent'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => setParams(key === 'inbox' ? {} : { tab: key }, { replace: true })}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      {tab === 'inbox' ? <Inbox /> : <Sent onEdit={(a) => setComposing(a)} />}
      <Composer editing={composing} onClose={() => setComposing(null)} />
    </div>
  );
}

// ─── For you ─────────────────────────────────────────────────────────────────

function Inbox() {
  const list = useAnnouncements();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function expand(a: AnnouncementDto) {
    setOpen(open === a.id ? null : a.id);
    if (!a.readAt) {
      await api.announcements.read(a.id).catch(() => undefined);
      await queryClient.invalidateQueries({ queryKey: announcementKeys.inbox });
    }
  }

  async function acknowledge(a: AnnouncementDto) {
    setBusy(a.id);
    try {
      await api.announcements.acknowledge(a.id);
      await queryClient.invalidateQueries({ queryKey: announcementKeys.inbox });
      toast('Thanks, acknowledged');
    } catch (err) {
      toast(errorMessage(err, 'Could not acknowledge.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  if (list.isPending) return <Spinner />;
  if (!list.data?.length) {
    return (
      <div className="card">
        <EmptyState icon={<Megaphone />} title="No announcements">
          <p>
            When Lemon Fizz sends news to you or your shop, it shows up here and you'll get a notification.
          </p>
        </EmptyState>
      </div>
    );
  }
  return (
    <section className="stack" aria-label="Announcements for you">
      {list.data.map((a) => {
        const expanded = open === a.id || (a.requiresAck && !a.acknowledgedAt);
        const needsAck = a.requiresAck && !a.acknowledgedAt;
        return (
          <article
            key={a.id}
            className={`card announcement${a.readAt ? '' : ' unread'}${needsAck ? ' needs-ack' : ''}`}
          >
            <button
              type="button"
              className="announcement-head"
              aria-expanded={expanded}
              onClick={() => void expand(a)}
            >
              <span className="grow">
                <strong>{a.title}</strong>
                <span className="small muted" style={{ display: 'block' }}>
                  {a.author ? `${a.author.name}, ` : ''}
                  {relative(a.publishedAt)}
                  {a.expiresAt ? ` · until ${when(a.expiresAt)}` : ''}
                </span>
              </span>
              {a.pinned ? (
                <span className="tag">
                  <Pin aria-hidden /> Pinned
                </span>
              ) : null}
              {a.readAt ? null : <span className="pill pill-lemon">New</span>}
            </button>
            {expanded ? <p className="announcement-body">{a.body}</p> : null}
            {expanded ? <MessageAttachments attachments={a.attachments} /> : null}
            {a.requiresAck ? (
              a.acknowledgedAt ? (
                <span className="pill pill-leaf">
                  <CircleCheck aria-hidden /> Acknowledged {relative(a.acknowledgedAt)}
                </span>
              ) : (
                <div className="row">
                  <Button
                    variant="primary"
                    icon={<CircleCheck />}
                    busy={busy === a.id}
                    onClick={() => void acknowledge(a)}
                  >
                    I've read this
                  </Button>
                </div>
              )
            ) : null}
          </article>
        );
      })}
    </section>
  );
}

// ─── Sent ────────────────────────────────────────────────────────────────────

function Sent({ onEdit }: { onEdit: (a: SentAnnouncementDto) => void }) {
  const sent = useQuery({ queryKey: announcementKeys.sent, queryFn: api.announcements.sent });
  const queryClient = useQueryClient();
  const toast = useToast();
  const [receiptsOf, setReceiptsOf] = useState<SentAnnouncementDto | null>(null);

  async function remove(a: SentAnnouncementDto) {
    const msg =
      a.state === 'sent'
        ? `Delete "${a.title}"? It disappears from everyone's announcements.`
        : `Delete "${a.title}"? It hasn't been sent.`;
    if (!window.confirm(msg)) return;
    try {
      await api.announcements.remove(a.id);
      await queryClient.invalidateQueries({ queryKey: ['announcements'] });
      toast('Deleted');
    } catch (err) {
      toast(errorMessage(err, 'Could not delete.'), 'error');
    }
  }

  if (sent.isPending) return <Spinner />;
  if (!sent.data?.length) {
    return (
      <div className="card">
        <EmptyState icon={<Send />} title="Nothing sent yet">
          <p>Announcements you write, schedule or save as drafts show up here, with who has read them.</p>
        </EmptyState>
      </div>
    );
  }
  return (
    <section className="stack" aria-label="Sent announcements">
      {sent.data.map((a) => (
        <article key={a.id} className="card stack" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
          <div className="row spread wrap">
            <strong>{a.title}</strong>
            <span className={a.state === 'sent' ? 'pill pill-leaf' : 'pill pill-lemon'}>
              {a.state === 'sent'
                ? `Sent ${relative(a.publishAt ?? a.createdAt)}`
                : a.state === 'scheduled'
                  ? `Sends ${when(a.publishAt ?? '')}`
                  : 'Draft'}
            </span>
          </div>
          <span className="small muted">
            To{' '}
            {a.audience
              .map((t) =>
                t.target
                  ? `${t.target.name}${t.kind === 'business' ? ' (business)' : ''}`
                  : AUDIENCE_LABELS[t.kind],
              )
              .join(', ')}
            {a.requiresAck ? ' · asks for acknowledgement' : ''}
            {a.pinned ? ' · pinned' : ''}
            {a.expiresAt ? ` · until ${when(a.expiresAt)}` : ''}
          </span>
          {a.state === 'sent' ? (
            <span className="small">
              Read by {a.read} of {plural(a.recipients, 'person')}
              {a.requiresAck ? ` · ${a.acknowledged} acknowledged` : ''}
            </span>
          ) : null}
          <div className="row wrap" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
            {a.state === 'sent' ? (
              <Button size="sm" icon={<Users />} onClick={() => setReceiptsOf(a)}>
                Who's read it
              </Button>
            ) : a.canEdit ? (
              <Button size="sm" icon={<Pencil />} onClick={() => onEdit(a)}>
                Edit
              </Button>
            ) : null}
            {a.canEdit ? (
              <Button size="sm" variant="ghost" icon={<Trash />} onClick={() => void remove(a)}>
                Delete
              </Button>
            ) : null}
          </div>
        </article>
      ))}
      <Receipts announcement={receiptsOf} onClose={() => setReceiptsOf(null)} />
    </section>
  );
}

function Receipts({
  announcement,
  onClose,
}: {
  announcement: SentAnnouncementDto | null;
  onClose: () => void;
}) {
  const receipts = useQuery({
    queryKey: ['announcements', 'receipts', announcement?.id],
    queryFn: () => api.announcements.receipts(announcement?.id ?? ''),
    enabled: !!announcement,
  });
  const outstanding = (receipts.data ?? []).filter((r) =>
    announcement?.requiresAck ? !r.acknowledgedAt : !r.readAt,
  );
  return (
    <Dialog open={!!announcement} onClose={onClose} title={announcement?.title ?? ''}>
      {receipts.isPending ? (
        <Spinner />
      ) : (
        <div className="stack">
          <p className="small muted">
            {outstanding.length
              ? `${plural(outstanding.length, 'person')} still to ${announcement?.requiresAck ? 'acknowledge' : 'read'} it.`
              : `Everyone has ${announcement?.requiresAck ? 'acknowledged' : 'read'} it.`}
          </p>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Person</th>
                <th scope="col">Read</th>
                {announcement?.requiresAck ? <th scope="col">Acknowledged</th> : null}
              </tr>
            </thead>
            <tbody>
              {(receipts.data ?? []).map((r) => (
                <tr key={r.user.id}>
                  <td>{r.user.name}</td>
                  <td>{r.readAt ? relative(r.readAt) : <span className="muted">Not yet</span>}</td>
                  {announcement?.requiresAck ? (
                    <td>
                      {r.acknowledgedAt ? relative(r.acknowledgedAt) : <span className="muted">Not yet</span>}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Dialog>
  );
}

// ─── Writing one ─────────────────────────────────────────────────────────────

type Target = { kind: AudienceKind; id: string | null; name: string };

const localInput = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function Composer({
  editing,
  onClose,
}: {
  editing: SentAnnouncementDto | 'new' | null;
  onClose: () => void;
}) {
  const me = useMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const id = useId();
  const everywhere = hasPermission(me.permissions, me.isOwner, 'announcements.publish', null);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [audience, setAudience] = useState<Target[]>([]);
  const [requiresAck, setRequiresAck] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [send, setSend] = useState<AnnouncementRequest['send']>('now');
  const [publishAt, setPublishAt] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [addKind, setAddKind] = useState<AudienceKind>(everywhere ? 'everyone' : 'shop');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tray = usePendingFiles();
  const { reset } = tray;

  const open = editing !== null;
  const shops = useQuery({ queryKey: ['shops'], queryFn: api.shops, enabled: open });
  const directory = useQuery({ queryKey: ['directory'], queryFn: api.directory, enabled: open });
  const people = useQuery({ queryKey: ['people'], queryFn: api.people, enabled: open && everywhere });
  const groups = useQuery({
    queryKey: ['rosters', 'groups'],
    queryFn: api.settings.groups,
    enabled: open && everywhere,
    retry: false,
  });

  useEffect(() => {
    if (!editing) return;
    setError(null);
    if (editing === 'new') {
      setTitle('');
      setBody('');
      setAudience([]);
      setRequiresAck(false);
      setPinned(false);
      setSend('now');
      setPublishAt('');
      setExpiresAt('');
      reset();
      return;
    }
    reset(editing.attachments);
    setTitle(editing.title);
    setBody(editing.body);
    setAudience(
      editing.audience.map((t) => ({
        kind: t.kind,
        id: t.target?.id ?? null,
        name: t.target?.name ?? 'Everyone',
      })),
    );
    setRequiresAck(editing.requiresAck);
    setPinned(editing.pinned);
    setSend(editing.state === 'scheduled' ? 'scheduled' : 'draft');
    setPublishAt(localInput(editing.state === 'scheduled' ? editing.publishAt : null));
    setExpiresAt(localInput(editing.expiresAt));
  }, [editing, reset]);

  const choices: Record<Exclude<AudienceKind, 'everyone'>, { id: string; name: string }[]> = {
    shop: (shops.data ?? []).filter(
      (s) => everywhere || hasPermission(me.permissions, me.isOwner, 'announcements.publish', s.id),
    ),
    group: groups.data ?? [],
    business: (directory.data ?? []).filter(
      (b) =>
        everywhere ||
        b.shops.some((s) => hasPermission(me.permissions, me.isOwner, 'announcements.publish', s.id)),
    ),
    person: people.data ?? [],
  };
  const kinds: AudienceKind[] = everywhere
    ? ['everyone', 'shop', 'group', 'business', 'person']
    : ['shop', 'business'];

  function add(kind: AudienceKind, targetId: string | null) {
    if (kind === 'everyone') return setAudience([{ kind, id: null, name: 'Everyone' }]);
    const item = choices[kind].find((c) => c.id === targetId);
    if (!item || audience.some((t) => t.kind === kind && t.id === item.id)) return;
    setAudience([...audience.filter((t) => t.kind !== 'everyone'), { kind, id: item.id, name: item.name }]);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!audience.length) return setError('Choose who it goes to.');
    if (tray.uploading) return setError('Wait for the files to finish uploading.');
    if (tray.failed) return setError('Remove the files that could not be uploaded.');
    setBusy(true);
    setError(null);
    const request: AnnouncementRequest = {
      title,
      body,
      audience: audience.map((t) => ({ kind: t.kind, id: t.id })),
      requiresAck,
      pinned,
      attachmentIds: tray.readyIds,
      send,
      publishAt: send === 'scheduled' && publishAt ? new Date(publishAt).toISOString() : null,
      expiresAt: expiresAt ? new Date(expiresAt).toISOString() : null,
    };
    try {
      if (editing && editing !== 'new') await api.announcements.update(editing.id, request);
      else await api.announcements.create(request);
      await queryClient.invalidateQueries({ queryKey: ['announcements'] });
      toast(send === 'now' ? 'Sent' : send === 'scheduled' ? 'Scheduled' : 'Saved as a draft');
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not save the announcement.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      wide
      title={editing && editing !== 'new' ? 'Edit announcement' : 'New announcement'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            type="submit"
            form={`${id}-form`}
            icon={send === 'now' ? <Send /> : undefined}
            busy={busy}
          >
            {send === 'now' ? 'Send now' : send === 'scheduled' ? 'Schedule' : 'Save draft'}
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
            maxLength={120}
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-body`}>Message</label>
          <textarea
            id={`${id}-body`}
            className="textarea"
            rows={6}
            maxLength={5000}
            required
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
        </div>
        <AttachmentField tray={tray} limit={10} />

        <fieldset className="field">
          <legend>Who it goes to</legend>
          {audience.length ? (
            <ul className="audience">
              {audience.map((t) => (
                <li key={`${t.kind}:${t.id}`} className="tag">
                  {t.kind === 'everyone'
                    ? 'Everyone'
                    : `${t.name}${t.kind === 'business' ? ' (business)' : t.kind === 'shop' ? ' (shop)' : t.kind === 'group' ? ' (group)' : ''}`}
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
            <p className="small muted">Nobody yet.</p>
          )}
          <div className="row wrap" style={{ alignItems: 'flex-end' }}>
            <div className="field">
              <label htmlFor={`${id}-kind`}>Add</label>
              <select
                id={`${id}-kind`}
                className="select"
                value={addKind}
                onChange={(e) => setAddKind(e.target.value as AudienceKind)}
              >
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {AUDIENCE_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
            {addKind === 'everyone' ? (
              <Button onClick={() => add('everyone', null)}>Add everyone</Button>
            ) : (
              <div className="field">
                <label htmlFor={`${id}-target`}>{AUDIENCE_LABELS[addKind]}</label>
                <select
                  id={`${id}-target`}
                  className="select"
                  value=""
                  onChange={(e) => add(addKind, e.target.value)}
                >
                  <option value="">Choose…</option>
                  {choices[addKind].map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          {!everywhere ? (
            <span className="small muted">
              You can send to the shops where you publish announcements, and their businesses.
            </span>
          ) : null}
        </fieldset>

        <label className="check">
          <input type="checkbox" checked={requiresAck} onChange={(e) => setRequiresAck(e.target.checked)} />
          <span>Ask people to confirm they've read it</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
          <span>Pin it to the top</span>
        </label>

        <div className="row wrap" style={{ alignItems: 'flex-end' }}>
          <div className="field">
            <label htmlFor={`${id}-send`}>When</label>
            <select
              id={`${id}-send`}
              className="select"
              value={send}
              onChange={(e) => setSend(e.target.value as AnnouncementRequest['send'])}
            >
              <option value="now">Send now</option>
              <option value="scheduled">Schedule</option>
              <option value="draft">Save as a draft</option>
            </select>
          </div>
          {send === 'scheduled' ? (
            <div className="field">
              <label htmlFor={`${id}-at`}>Send at</label>
              <input
                id={`${id}-at`}
                className="input"
                type="datetime-local"
                required
                value={publishAt}
                onChange={(e) => setPublishAt(e.target.value)}
              />
            </div>
          ) : null}
          <div className="field">
            <label htmlFor={`${id}-expires`}>
              Remove after <span className="muted">(optional)</span>
            </label>
            <input
              id={`${id}-expires`}
              className="input"
              type="datetime-local"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
            />
          </div>
        </div>
        <FormError message={error} />
      </form>
    </Dialog>
  );
}
