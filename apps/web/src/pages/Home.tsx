import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api } from '../lib/api';
import { useMe } from '../lib/session';

export function HomePage() {
  const me = useMe();
  const conversations = useQuery({ queryKey: ['conversations'], queryFn: api.conversations.list });
  const unread = (conversations.data ?? []).filter((c) => c.unreadCount > 0);
  const first = me.name.split(' ')[0];

  return (
    <div className="page">
      <h1>Hi {first}</h1>
      {me.businesses.length > 0 && (
        <p className="muted">
          {me.businesses.map((b) => b.name).join(', ')} · {me.shops.map((s) => s.name).join(', ')}
        </p>
      )}

      <section className="card" aria-labelledby="unread-heading">
        <h2 id="unread-heading">Unread messages</h2>
        {conversations.isLoading ? (
          <p role="status">Loading…</p>
        ) : unread.length === 0 ? (
          <p>You're all caught up.</p>
        ) : (
          <ul className="plain-list">
            {unread.map((c) => (
              <li key={c.id}>
                <Link to={`/messages/${c.id}`}>
                  {c.title} — {c.unreadCount} new
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card" aria-labelledby="todo-heading">
        <h2 id="todo-heading">Things to do</h2>
        <p className="muted">
          Shifts to acknowledge, availability to submit, forms and announcements to read will appear here as
          those features are built.
        </p>
      </section>
    </div>
  );
}
