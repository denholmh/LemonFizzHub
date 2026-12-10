import { newClientId } from '@lemonfizz/client';
import type {
  AttachmentDto,
  ConversationDto,
  MessageDto,
  MessagePage,
  PersonSummaryDto,
} from '@lemonfizz/shared';
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  MESSAGE_MAX_LENGTH,
  messagePreview,
  UPLOAD_ACCEPT,
} from '@lemonfizz/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  BellOff,
  Info,
  MessagesSquare,
  Paperclip,
  Plus,
  Search,
  SendHorizontal,
} from 'lucide-react';
import {
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { MessageAttachments, PendingTray, usePendingFiles } from '../components/Attachments';
import { Avatar, Badge, Button, Dialog, EmptyState, IconButton, Spinner, useToast } from '../components/ui';
import { api } from '../lib/api';
import { dayLabel, plural, shortTime, timeOfDay } from '../lib/format';
import { isMuted, KIND_LABEL, useConversations, usePeople } from '../lib/queries';
import { useRealtime } from '../lib/realtime';
import { useMe } from '../lib/session';

export function MessagesPage() {
  const { conversationId } = useParams();
  const conversations = useConversations();
  const [showDetails, setShowDetails] = useState(true);
  const active = conversations.data?.find((c) => c.id === conversationId) ?? null;

  const classes = ['messages', active && 'has-active', active && showDetails && 'with-details'].filter(
    Boolean,
  );
  return (
    <div className={classes.join(' ')}>
      <ConversationPane activeId={conversationId} />
      {active ? (
        <>
          <Thread
            key={active.id}
            conversation={active}
            detailsOpen={showDetails}
            onToggleDetails={() => setShowDetails((s) => !s)}
          />
          {showDetails ? <DetailsPane conversation={active} /> : null}
        </>
      ) : (
        <section className="thread" aria-label="Conversation">
          {conversations.isPending ? (
            <Spinner />
          ) : conversationId ? (
            <EmptyState icon={<MessagesSquare />} title="Conversation not found">
              <Link to="/messages">Back to messages</Link>
            </EmptyState>
          ) : (
            <div className="center-block" style={{ flex: 1 }}>
              <EmptyState icon={<MessagesSquare />} title="Pick a conversation">
                <p>Shop and business chats are set up for you automatically.</p>
              </EmptyState>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

// ---------- Conversation list ----------

function ConversationPane({ activeId }: { activeId?: string }) {
  const conversations = useConversations();
  const [filter, setFilter] = useState('');
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [newOpen, setNewOpen] = useState(false);

  const list = (conversations.data ?? []).filter((c) => {
    if (onlyUnread && c.unreadCount === 0) return false;
    return !filter || c.title.toLowerCase().includes(filter.toLowerCase());
  });

  return (
    <section className="conv-pane" aria-labelledby="chats-heading">
      <div className="conv-pane-header">
        <div className="row spread">
          <h1 id="chats-heading" style={{ fontSize: '1.4rem' }}>
            Messages
          </h1>
          <Button variant="primary" size="sm" icon={<Plus />} onClick={() => setNewOpen(true)}>
            New
          </Button>
        </div>
        <div className="input-icon">
          <Search aria-hidden />
          <label htmlFor="conv-filter" className="visually-hidden">
            Filter conversations
          </label>
          <input
            id="conv-filter"
            className="input"
            placeholder="Filter conversations"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        </div>
        <fieldset className="segmented" aria-label="Show">
          <button type="button" aria-pressed={!onlyUnread} onClick={() => setOnlyUnread(false)}>
            All
          </button>
          <button type="button" aria-pressed={onlyUnread} onClick={() => setOnlyUnread(true)}>
            Unread
          </button>
        </fieldset>
      </div>
      {conversations.isPending ? <Spinner /> : null}
      <ul className="conv-list">
        {list.map((c) => {
          const preview = c.lastMessage
            ? `${c.kind === 'direct' ? '' : `${c.lastMessage.sender.name.split(' ')[0]}: `}${messagePreview(c.lastMessage)}`
            : 'No messages yet';
          return (
            <li key={c.id}>
              <Link
                to={`/messages/${c.id}`}
                aria-current={c.id === activeId ? 'page' : undefined}
                className={c.unreadCount ? 'conv-row unread' : 'conv-row'}
              >
                <Avatar name={c.title} size={2.75} />
                <span className="grow">
                  <span className="row spread" style={{ '--gap': '0.5rem' } as React.CSSProperties}>
                    <span className="title truncate">{c.title}</span>
                    {c.lastMessage ? (
                      <time dateTime={c.lastMessage.createdAt}>{shortTime(c.lastMessage.createdAt)}</time>
                    ) : null}
                  </span>
                  <span className="row spread" style={{ '--gap': '0.5rem' } as React.CSSProperties}>
                    <span className="preview truncate">
                      <span className="visually-hidden">{KIND_LABEL[c.kind]}. </span>
                      {preview}
                    </span>
                    {isMuted(c) ? (
                      <BellOff aria-label="Muted" style={{ width: '1rem', flex: 'none' }} />
                    ) : null}
                    <Badge count={c.unreadCount} />
                  </span>
                </span>
              </Link>
            </li>
          );
        })}
        {!conversations.isPending && list.length === 0 ? (
          <li>
            <EmptyState title={onlyUnread ? 'No unread conversations' : 'No conversations'} />
          </li>
        ) : null}
      </ul>
      <NewConversationDialog open={newOpen} onClose={() => setNewOpen(false)} />
    </section>
  );
}

// ---------- New conversation ----------

function NewConversationDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const me = useMe();
  const canGroup = me.isOwner || me.permissions['chat.manage'] !== undefined;
  const people = usePeople();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [mode, setMode] = useState<'direct' | 'group'>('direct');
  const [query, setQuery] = useState('');
  const [title, setTitle] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [onlyAdminsPost, setOnlyAdminsPost] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setMode('direct');
      setQuery('');
      setTitle('');
      setSelected(new Set());
      setOnlyAdminsPost(false);
    }
  }, [open]);

  const matches = (people.data ?? []).filter(
    (p) => !query || `${p.name} ${p.label}`.toLowerCase().includes(query.toLowerCase()),
  );

  async function startDirect(person: PersonSummaryDto) {
    setBusy(true);
    try {
      const c = await api.conversations.openDirect(person.id);
      await queryClient.invalidateQueries({ queryKey: ['conversations'] });
      onClose();
      navigate(`/messages/${c.id}`);
    } catch {
      toast('Could not start the conversation', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function createGroup(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const c = await api.conversations.createGroup({ title, memberIds: [...selected], onlyAdminsPost });
      await queryClient.invalidateQueries({ queryKey: ['conversations'] });
      toast(`Created "${c.title}"`);
      onClose();
      navigate(`/messages/${c.id}`);
    } catch {
      toast('Could not create the group', 'error');
    } finally {
      setBusy(false);
    }
  }

  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="New conversation"
      footer={
        mode === 'group' ? (
          <>
            <Button onClick={onClose}>Cancel</Button>
            <Button
              variant="primary"
              type="submit"
              form="new-group"
              busy={busy}
              disabled={!title.trim() || selected.size === 0}
            >
              Create group
            </Button>
          </>
        ) : undefined
      }
    >
      {canGroup ? (
        <div className="segmented" role="tablist" aria-label="Conversation type">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'direct'}
            onClick={() => setMode('direct')}
          >
            Private message
          </button>
          <button type="button" role="tab" aria-selected={mode === 'group'} onClick={() => setMode('group')}>
            Group
          </button>
        </div>
      ) : null}

      <form id="new-group" className="stack" onSubmit={createGroup}>
        {mode === 'group' ? (
          <>
            <div className="field">
              <label htmlFor="group-title">Group name</label>
              <input
                id="group-title"
                className="input"
                required
                maxLength={80}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Christmas market crew"
              />
            </div>
            <label className="check">
              <input
                type="checkbox"
                checked={onlyAdminsPost}
                onChange={(e) => setOnlyAdminsPost(e.target.checked)}
              />
              <span>
                <strong>Announcements only</strong>
                <span className="hint" style={{ display: 'block' }}>
                  Only admins can post; everyone else can read.
                </span>
              </span>
            </label>
          </>
        ) : null}

        <div className="input-icon">
          <Search aria-hidden />
          <label htmlFor="people-filter" className="visually-hidden">
            Search people
          </label>
          <input
            id="people-filter"
            className="input"
            placeholder="Search people or businesses"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        {people.isPending ? <Spinner /> : null}
        <ul className="list" style={{ maxHeight: '18rem', overflowY: 'auto' }}>
          {matches.map((p) => (
            <li key={p.id}>
              {mode === 'direct' ? (
                <button
                  type="button"
                  className="list-row"
                  style={{
                    width: '100%',
                    border: 0,
                    background: 'none',
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                  disabled={busy}
                  onClick={() => void startDirect(p)}
                >
                  <Avatar name={p.name} size={2.25} />
                  <span className="grow">
                    <strong style={{ display: 'block' }}>{p.name}</strong>
                    <span className="small muted">{p.label}</span>
                  </span>
                </button>
              ) : (
                <label className="check" style={{ alignItems: 'center' }}>
                  <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggle(p.id)} />
                  <Avatar name={p.name} size={2} />
                  <span className="grow">
                    <strong style={{ display: 'block' }}>{p.name}</strong>
                    <span className="small muted">{p.label}</span>
                  </span>
                </label>
              )}
            </li>
          ))}
        </ul>
        {mode === 'group' ? (
          <p className="hint">{plural(selected.size, 'person')} selected, plus you.</p>
        ) : null}
      </form>
    </Dialog>
  );
}

// ---------- Thread ----------

function Thread({
  conversation,
  detailsOpen,
  onToggleDetails,
}: {
  conversation: ConversationDto;
  detailsOpen: boolean;
  onToggleDetails: () => void;
}) {
  const me = useMe();
  const socket = useRealtime();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState('');
  const [typing, setTyping] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const tray = usePendingFiles();
  const fileInput = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastTypingSent = useRef(0);
  const key = useMemo(() => ['messages', conversation.id], [conversation.id]);

  const page = useQuery({ queryKey: key, queryFn: () => api.conversations.messages(conversation.id) });
  const messages = page.data?.messages ?? [];
  const lastId = messages.at(-1)?.id;

  // While this chat is on screen the server skips pushes for it. Re-announce after reconnects,
  // and step away when the tab is hidden so pushes come through again.
  useEffect(() => {
    if (!socket) return;
    const announce = () =>
      socket.emit('conversation.focus', { conversationId: document.hidden ? null : conversation.id });
    announce();
    socket.on('connect', announce);
    document.addEventListener('visibilitychange', announce);
    return () => {
      socket.off('connect', announce);
      document.removeEventListener('visibilitychange', announce);
      socket.emit('conversation.focus', { conversationId: null });
    };
  }, [socket, conversation.id]);

  useEffect(() => {
    if (!socket) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onTyping = (p: { conversationId: string; user: { name: string } }) => {
      if (p.conversationId !== conversation.id) return;
      setTyping(p.user.name);
      clearTimeout(timer);
      timer = setTimeout(() => setTyping(null), 4000);
    };
    socket.on('typing', onTyping);
    return () => {
      socket.off('typing', onTyping);
      clearTimeout(timer);
    };
  }, [socket, conversation.id]);

  useEffect(() => {
    if (!lastId || lastId.startsWith('pending-') || lastId === conversation.lastReadMessageId) return;
    api.conversations
      .markRead(conversation.id, lastId)
      .then(() => queryClient.invalidateQueries({ queryKey: ['conversations'] }))
      .catch(() => undefined);
  }, [lastId, conversation.id, conversation.lastReadMessageId, queryClient]);

  // Keep the newest message in view as messages arrive.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the newest message changes
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lastId]);

  const send = useMutation({
    mutationFn: (m: { body: string; clientId: string; attachments: AttachmentDto[] }) =>
      api.conversations.send(
        conversation.id,
        m.body,
        m.clientId,
        m.attachments.map((a) => a.id),
      ),
    onMutate: async (m) => {
      await queryClient.cancelQueries({ queryKey: key });
      const optimistic: MessageDto = {
        id: `pending-${m.clientId}`,
        conversationId: conversation.id,
        sender: { id: me.id, name: me.name },
        body: m.body,
        attachments: m.attachments,
        clientId: m.clientId,
        createdAt: new Date().toISOString(),
        editedAt: null,
      };
      queryClient.setQueryData<MessagePage>(key, (p) =>
        p ? { ...p, messages: [...p.messages, optimistic] } : { messages: [optimistic], nextBefore: null },
      );
    },
    onSuccess: (saved) => {
      queryClient.setQueryData<MessagePage>(key, (p) => {
        if (!p) return p;
        const withoutDupes = p.messages.filter((m) => m.id !== saved.id);
        return { ...p, messages: withoutDupes.map((m) => (m.clientId === saved.clientId ? saved : m)) };
      });
    },
    onError: (err, m) => {
      queryClient.setQueryData<MessagePage>(key, (p) =>
        p ? { ...p, messages: p.messages.filter((x) => x.clientId !== m.clientId) } : p,
      );
      setDraft(m.body);
      tray.restore(m.attachments);
      toast(err instanceof Error ? err.message : "Couldn't send. Try again.");
    },
  });

  async function loadOlder() {
    const before = page.data?.nextBefore;
    if (!before) return;
    const el = scrollRef.current;
    const fromBottom = el ? el.scrollHeight - el.scrollTop : 0;
    const older = await api.conversations.messages(conversation.id, { before });
    queryClient.setQueryData<MessagePage>(key, (p) =>
      p ? { messages: [...older.messages, ...p.messages], nextBefore: older.nextBefore } : older,
    );
    requestAnimationFrame(() => {
      if (el) el.scrollTop = el.scrollHeight - fromBottom;
    });
  }

  const canSend = (draft.trim() !== '' || tray.ready > 0) && !tray.uploading && !tray.failed;

  function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!canSend) return;
    const body = draft.trim();
    setDraft('');
    send.mutate({ body, clientId: newClientId(), attachments: tray.take() });
  }

  function addFiles(files: FileList | File[]) {
    if (tray.add(files) > 0) toast(`Up to ${MAX_ATTACHMENTS_PER_MESSAGE} files in one message`);
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    if (e.clipboardData.files.length === 0) return;
    e.preventDefault();
    addFiles(e.clipboardData.files);
  }

  const dropHandlers = conversation.canPost
    ? {
        onDragOver: (e: DragEvent) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          setDragging(true);
        },
        onDragLeave: (e: DragEvent) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        },
        onDrop: (e: DragEvent) => {
          if (e.dataTransfer.files.length === 0) return;
          e.preventDefault();
          setDragging(false);
          addFiles(e.dataTransfer.files);
        },
      }
    : {};

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
      return;
    }
    const now = Date.now();
    if (now - lastTypingSent.current > 3000) {
      lastTypingSent.current = now;
      socket?.emit('typing', { conversationId: conversation.id });
    }
  }

  const showSender = conversation.kind !== 'direct';

  return (
    <section
      className={dragging ? 'thread dragging' : 'thread'}
      aria-labelledby="thread-title"
      {...dropHandlers}
    >
      <header className="thread-header">
        <Link to="/messages" className="icon-btn menu-btn" aria-label="Back to conversations">
          <ArrowLeft />
        </Link>
        <Avatar name={conversation.title} />
        <div className="grow">
          <h2 id="thread-title" className="truncate">
            {conversation.title}
          </h2>
          <p className="small muted">
            {KIND_LABEL[conversation.kind]} · {plural(conversation.memberCount, 'person')}
            {isMuted(conversation) ? ' · Muted' : ''}
          </p>
        </div>
        <IconButton
          label={detailsOpen ? 'Hide details' : 'Show details'}
          aria-pressed={detailsOpen}
          onClick={onToggleDetails}
        >
          <Info />
        </IconButton>
      </header>

      <div className="thread-scroll" ref={scrollRef}>
        {page.isPending ? <Spinner /> : null}
        {page.data?.nextBefore ? (
          <div style={{ textAlign: 'center' }}>
            <Button size="sm" variant="ghost" onClick={() => void loadOlder()}>
              Load earlier messages
            </Button>
          </div>
        ) : null}
        {page.data && messages.length === 0 ? (
          <EmptyState icon={<MessagesSquare />} title="No messages yet">
            <p>Say hello 👋</p>
          </EmptyState>
        ) : null}
        <ol className="message-list" aria-live="polite" aria-relevant="additions" aria-label="Messages">
          {messages.map((m, i) => {
            const prev = messages[i - 1];
            const newDay =
              !prev || new Date(prev.createdAt).toDateString() !== new Date(m.createdAt).toDateString();
            const first = newDay || prev?.sender.id !== m.sender.id;
            const mine = m.sender.id === me.id;
            const pending = m.id.startsWith('pending-');
            return (
              <li key={m.id} style={{ display: 'contents' }}>
                {newDay ? <div className="day-divider">{dayLabel(m.createdAt)}</div> : null}
                <div
                  className={['msg', mine && 'mine', first && 'first', pending && 'pending']
                    .filter(Boolean)
                    .join(' ')}
                >
                  {!mine ? (
                    <span className="avatar-slot">
                      {first ? <Avatar name={m.sender.name} size={2} /> : null}
                    </span>
                  ) : null}
                  <div className="bubble">
                    {first && !mine && showSender ? <span className="sender">{m.sender.name}</span> : null}
                    {mine || !showSender || !first ? (
                      <span className="visually-hidden">{mine ? 'You' : m.sender.name}: </span>
                    ) : null}
                    {m.body ? <p>{m.body}</p> : null}
                    <MessageAttachments attachments={m.attachments} />
                    <time dateTime={m.createdAt}>{pending ? 'Sending…' : timeOfDay(m.createdAt)}</time>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      </div>

      <p className="typing" aria-live="polite">
        {typing ? `${typing} is typing…` : ''}
      </p>

      {conversation.canPost ? (
        <form className="composer" onSubmit={submit}>
          <PendingTray files={tray.files} onRemove={tray.remove} />
          <div className="composer-box">
            <button
              type="button"
              className="attach-btn"
              aria-label="Add photos or files"
              title="Add photos or files"
              disabled={tray.full}
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip />
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              accept={UPLOAD_ACCEPT}
              hidden
              onChange={(e) => {
                if (e.target.files) addFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <label htmlFor="composer" className="visually-hidden">
              Message {conversation.title}
            </label>
            <textarea
              id="composer"
              rows={1}
              maxLength={MESSAGE_MAX_LENGTH}
              placeholder={`Message ${conversation.title}`}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
            />
            <button type="submit" className="send-btn" aria-label="Send" disabled={!canSend}>
              <SendHorizontal />
            </button>
          </div>
        </form>
      ) : (
        <p className="muted composer-note">Only admins can post in this chat.</p>
      )}
    </section>
  );
}

// ---------- Details ----------

const MUTE_OPTIONS = [
  { value: '', label: 'Notifications on' },
  { value: '1h', label: 'Mute for 1 hour' },
  { value: '8h', label: 'Mute for 8 hours' },
  { value: '1w', label: 'Mute for 1 week' },
  { value: 'forever', label: 'Mute until I turn it back on' },
] as const;

function muteUntil(option: string): string | null {
  const now = Date.now();
  const ms = { '1h': 3_600_000, '8h': 8 * 3_600_000, '1w': 7 * 86_400_000 }[option as '1h'];
  if (option === 'forever') return '2100-01-01T00:00:00.000Z';
  return ms ? new Date(now + ms).toISOString() : null;
}

function DetailsPane({ conversation }: { conversation: ConversationDto }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const members = useQuery({
    queryKey: ['members', conversation.id],
    queryFn: () => api.conversations.members(conversation.id),
  });
  const lastId = conversation.lastMessage?.id;
  const seen = (members.data ?? []).filter(
    (m) => m.user.id !== me.id && lastId && m.lastReadMessageId && m.lastReadMessageId >= lastId,
  ).length;

  async function setMute(option: string) {
    await api.conversations.mute(conversation.id, muteUntil(option));
    await queryClient.invalidateQueries({ queryKey: ['conversations'] });
    toast(option ? 'Conversation muted' : 'Notifications on');
  }

  async function message(userId: string) {
    const c = await api.conversations.openDirect(userId);
    await queryClient.invalidateQueries({ queryKey: ['conversations'] });
    navigate(`/messages/${c.id}`);
  }

  const muted = isMuted(conversation);
  return (
    <aside className="details-pane" aria-label="Conversation details">
      <div
        className="stack"
        style={{ '--gap': '0.5rem', alignItems: 'center', textAlign: 'center' } as React.CSSProperties}
      >
        <Avatar name={conversation.title} size={4} />
        <h2>{conversation.title}</h2>
        <span className="pill pill-leaf">{KIND_LABEL[conversation.kind]}</span>
        {conversation.kind === 'location' || conversation.kind === 'business' ? (
          <p className="small muted">
            Members are kept in sync automatically from businesses, shops and admin access.
          </p>
        ) : null}
      </div>

      <div className="field">
        <label htmlFor="mute">Notifications</label>
        <select
          id="mute"
          className="select"
          value={muted ? 'muted' : ''}
          onChange={(e) => void setMute(e.target.value)}
        >
          {muted ? (
            <option value="muted" disabled>
              Muted until{' '}
              {new Date(conversation.mutedUntil ?? '').getFullYear() > 2099
                ? 'turned back on'
                : shortTime(conversation.mutedUntil ?? '')}
            </option>
          ) : null}
          {MUTE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>

      {lastId && conversation.lastMessage?.sender.id === me.id ? (
        <p className="small muted">
          Your last message was seen by {seen} of {Math.max(0, (members.data?.length ?? 1) - 1)}.
        </p>
      ) : null}

      <div className="stack" style={{ '--gap': '0.5rem' } as React.CSSProperties}>
        <h3>Members ({conversation.memberCount})</h3>
        {members.isPending ? <Spinner /> : null}
        <ul className="list">
          {(members.data ?? []).map((m) => (
            <li key={m.user.id} className="list-row" style={{ padding: '0.5rem 0' }}>
              <Avatar name={m.user.name} size={2} />
              <span className="grow truncate">
                {m.user.name}
                {m.user.id === me.id ? <span className="muted"> (you)</span> : null}
              </span>
              {m.user.id !== me.id && conversation.kind !== 'direct' ? (
                <IconButton
                  label={`Message ${m.user.name}`}
                  size="sm"
                  onClick={() => void message(m.user.id)}
                >
                  <MessagesSquare />
                </IconButton>
              ) : null}
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}
