import { newClientId } from '@lemonfizz/client';
import type { ConversationDto, MessageDto, MessagePage } from '@lemonfizz/shared';
import { MESSAGE_MAX_LENGTH } from '@lemonfizz/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../lib/api';
import { useRealtime } from '../lib/realtime';
import { useMe } from '../lib/session';

const KIND_LABEL: Record<ConversationDto['kind'], string> = {
  location: 'Shop chat',
  business: 'Business chat',
  group: 'Group',
  direct: 'Private',
};

const timeLabel = (iso: string) => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
};

export function MessagesPage() {
  const { conversationId } = useParams();
  const conversations = useQuery({ queryKey: ['conversations'], queryFn: api.conversations.list });
  const active = conversations.data?.find((c) => c.id === conversationId) ?? null;

  return (
    <div className="messages">
      <section className="conversation-list" aria-label="Chats">
        <h1>Messages</h1>
        {conversations.isLoading && <p role="status">Loading…</p>}
        <ul>
          {(conversations.data ?? []).map((c) => (
            <li key={c.id}>
              <Link
                to={`/messages/${c.id}`}
                aria-current={c.id === conversationId ? 'page' : undefined}
                className="conversation-row"
              >
                <span className="row-top">
                  <strong>{c.title}</strong>
                  {c.lastMessage && (
                    <time dateTime={c.lastMessage.createdAt}>{timeLabel(c.lastMessage.createdAt)}</time>
                  )}
                </span>
                <span className="row-bottom">
                  <span className="kind">{KIND_LABEL[c.kind]}</span>
                  <span className="preview">
                    {c.lastMessage
                      ? `${c.lastMessage.sender.name.split(' ')[0]}: ${c.lastMessage.body}`
                      : 'No messages yet'}
                  </span>
                  {c.unreadCount > 0 && (
                    <span className="badge">
                      {c.unreadCount}
                      <span className="visually-hidden"> unread</span>
                    </span>
                  )}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>
      {active ? <Thread key={active.id} conversation={active} /> : <EmptyThread />}
    </div>
  );
}

function EmptyThread() {
  return (
    <section className="thread empty">
      <p>Choose a chat to start reading.</p>
    </section>
  );
}

function Thread({ conversation }: { conversation: ConversationDto }) {
  const me = useMe();
  const socket = useRealtime();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState('');
  const [typing, setTyping] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const lastTypingSent = useRef(0);
  const key = ['messages', conversation.id];

  const page = useQuery({ queryKey: key, queryFn: () => api.conversations.messages(conversation.id) });
  const messages = page.data?.messages ?? [];
  const lastId = messages.at(-1)?.id;

  // Tell the server this chat is on screen (no pushes for it), and clear it on leave.
  useEffect(() => {
    socket?.emit('conversation.focus', { conversationId: conversation.id });
    return () => {
      socket?.emit('conversation.focus', { conversationId: null });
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

  // Mark as read when the newest message is on screen.
  useEffect(() => {
    if (!lastId || lastId === conversation.lastReadMessageId) return;
    api.conversations
      .markRead(conversation.id, lastId)
      .then(() => queryClient.invalidateQueries({ queryKey: ['conversations'] }))
      .catch(() => undefined);
  }, [lastId, conversation.id, conversation.lastReadMessageId, queryClient]);

  useEffect(() => {
    if (lastId) bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [lastId]);

  const send = useMutation({
    mutationFn: (m: { body: string; clientId: string }) =>
      api.conversations.send(conversation.id, m.body, m.clientId),
    onMutate: async (m) => {
      await queryClient.cancelQueries({ queryKey: key });
      const optimistic: MessageDto = {
        id: `pending-${m.clientId}`,
        conversationId: conversation.id,
        sender: { id: me.id, name: me.name },
        body: m.body,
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
    onError: (_err, m) => {
      queryClient.setQueryData<MessagePage>(key, (p) =>
        p ? { ...p, messages: p.messages.filter((x) => x.clientId !== m.clientId) } : p,
      );
      setDraft(m.body);
    },
  });

  async function loadOlder() {
    const before = page.data?.nextBefore;
    if (!before) return;
    const older = await api.conversations.messages(conversation.id, { before });
    queryClient.setQueryData<MessagePage>(key, (p) =>
      p ? { messages: [...older.messages, ...p.messages], nextBefore: older.nextBefore } : older,
    );
  }

  function submit(e?: FormEvent) {
    e?.preventDefault();
    const body = draft.trim();
    if (!body) return;
    setDraft('');
    send.mutate({ body, clientId: newClientId() });
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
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

  return (
    <section className="thread" aria-labelledby="thread-title">
      <header>
        <h2 id="thread-title">{conversation.title}</h2>
        <span className="muted">
          {KIND_LABEL[conversation.kind]} · {conversation.memberCount} people
        </span>
      </header>

      <div className="message-scroll">
        {page.data?.nextBefore && (
          <button type="button" className="link-button" onClick={() => void loadOlder()}>
            Load earlier messages
          </button>
        )}
        <ol className="message-list" aria-live="polite" aria-relevant="additions">
          {messages.map((m) => {
            const mine = m.sender.id === me.id;
            return (
              <li key={m.id} className={mine ? 'bubble mine' : 'bubble'}>
                {!mine && conversation.kind !== 'direct' && <span className="sender">{m.sender.name}</span>}
                <p>{m.body}</p>
                <time dateTime={m.createdAt}>
                  {m.id.startsWith('pending-') ? 'Sending…' : timeLabel(m.createdAt)}
                </time>
              </li>
            );
          })}
        </ol>
        <div ref={bottomRef} />
      </div>

      <p className="typing" aria-live="polite">
        {typing ? `${typing} is typing…` : ''}
      </p>

      {conversation.canPost ? (
        <form className="composer" onSubmit={submit}>
          <label htmlFor="composer" className="visually-hidden">
            Message {conversation.title}
          </label>
          <textarea
            id="composer"
            rows={2}
            maxLength={MESSAGE_MAX_LENGTH}
            placeholder="Write a message"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <button type="submit" className="primary" disabled={!draft.trim()}>
            Send
          </button>
        </form>
      ) : (
        <p className="muted composer-note">Only admins can post in this chat.</p>
      )}
    </section>
  );
}
