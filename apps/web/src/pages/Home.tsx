import {
  Bell,
  CalendarDays,
  MessagesSquare,
  ShieldCheck,
  Sparkles,
  Store,
  UserPlus,
  Users,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { canManageAdmins, notificationTarget } from '../components/Layout';
import { Avatar, Badge, EmptyState } from '../components/ui';
import { greeting, plural, relative, shortTime } from '../lib/format';
import {
  KIND_LABEL,
  useConversations,
  useDirectory,
  useNotifications,
  useShops,
  useUnreadMessages,
  useUnreadNotifications,
} from '../lib/queries';
import { useMe } from '../lib/session';

function Stat({
  icon,
  tone,
  value,
  label,
  to,
}: {
  icon: ReactNode;
  tone?: 'leaf' | 'fizz';
  value: ReactNode;
  label: string;
  to: string;
}) {
  return (
    <Link to={to} className="card card-link stat">
      <span className={tone ? `stat-icon ${tone}` : 'stat-icon'} aria-hidden="true">
        {icon}
      </span>
      <span className="stat-value">{value}</span>
      <span className="stat-label">{label}</span>
    </Link>
  );
}

export function HomePage() {
  const me = useMe();
  const conversations = useConversations();
  const notifications = useNotifications();
  const directory = useDirectory();
  const allShops = useShops();
  const unreadMessages = useUnreadMessages();
  const unreadNotifications = useUnreadNotifications();
  const firstName = me.name.split(' ')[0];
  const today = new Date().toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long' });

  const recent = (conversations.data ?? [])
    .filter((c) => c.lastMessage)
    .sort((a, b) => (b.lastMessage?.createdAt ?? '').localeCompare(a.lastMessage?.createdAt ?? ''))
    .slice(0, 6);
  const vendorCount = (directory.data ?? []).length;

  return (
    <div className="page">
      <section className="hero-card">
        <div className="eyebrow" style={{ color: 'inherit', opacity: 0.75 }}>
          {today}
        </div>
        <h1 style={{ fontSize: '2rem', marginTop: '0.25rem' }}>
          {greeting()}, {firstName}
        </h1>
        <p className="sub" style={{ marginTop: '0.35rem' }}>
          {me.isOwner
            ? "Here's what's happening across your shops."
            : me.businesses.length
              ? `${me.businesses.map((b) => b.name).join(', ')} · ${me.shops.map((s) => s.name).join(', ')}`
              : "Here's what's happening today."}
        </p>
      </section>

      <div className="grid stats">
        <Stat icon={<MessagesSquare />} value={unreadMessages} label="Unread messages" to="/messages" />
        <Stat
          icon={<Bell />}
          tone="fizz"
          value={unreadNotifications}
          label="New notifications"
          to="/notifications"
        />
        <Stat
          icon={<Store />}
          tone="leaf"
          value={me.isAdmin ? (allShops.data?.length ?? '–') : me.shops.length}
          label="Shops"
          to="/directory"
        />
        <Stat icon={<Users />} value={vendorCount} label="Vendor businesses" to="/directory" />
      </div>

      <div className="dashboard">
        <div className="stack">
          <section className="card" aria-labelledby="recent-heading">
            <div className="card-header">
              <h2 id="recent-heading">Recent conversations</h2>
              <Link to="/messages" className="small">
                Open messages
              </Link>
            </div>
            {recent.length === 0 ? (
              <EmptyState icon={<MessagesSquare />} title="No messages yet" />
            ) : (
              <ul className="list">
                {recent.map((c) => (
                  <li key={c.id}>
                    <Link to={`/messages/${c.id}`} className="list-row">
                      <Avatar name={c.title} />
                      <span className="grow">
                        <span className="row spread">
                          <strong className="truncate">{c.title}</strong>
                          {c.lastMessage ? (
                            <span className="small muted">{shortTime(c.lastMessage.createdAt)}</span>
                          ) : null}
                        </span>
                        <span className="row spread">
                          <span className="small muted truncate">
                            {KIND_LABEL[c.kind]} · {c.lastMessage?.sender.name.split(' ')[0]}:{' '}
                            {c.lastMessage?.body}
                          </span>
                          <Badge count={c.unreadCount} />
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card" aria-labelledby="shift-heading">
            <div className="card-header">
              <h2 id="shift-heading">{me.isAdmin ? "Today's rosters" : 'Your next shift'}</h2>
              <span className="pill pill-lemon">
                <Sparkles aria-hidden /> Coming next
              </span>
            </div>
            <div className="row" style={{ alignItems: 'flex-start' }}>
              <span className="stat-icon leaf" aria-hidden="true">
                <CalendarDays />
              </span>
              <p className="muted">
                {me.isAdmin
                  ? 'Gaps, conflicts and hours per shop will show here, with AI-suggested drafts ready to review.'
                  : 'Your shifts across every shop will show here, with open shifts to claim and swap requests.'}
              </p>
            </div>
          </section>
        </div>

        <div className="stack">
          <section className="card" aria-labelledby="updates-heading">
            <div className="card-header">
              <h2 id="updates-heading">Updates</h2>
              <Link to="/notifications" className="small">
                See all
              </Link>
            </div>
            {(notifications.data ?? []).length === 0 ? (
              <p className="muted">No updates yet.</p>
            ) : (
              <ul className="list">
                {notifications.data?.slice(0, 5).map((n) => (
                  <li key={n.id}>
                    <Link
                      to={notificationTarget(n)}
                      className="list-row"
                      style={{ alignItems: 'flex-start' }}
                    >
                      <span className="grow">
                        <strong style={{ display: 'block', fontWeight: n.readAt ? 600 : 800 }}>
                          {n.title}
                        </strong>
                        <span className="small muted">{n.body}</span>
                      </span>
                      <span className="small muted" style={{ flex: 'none' }}>
                        {relative(n.createdAt)}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {canManageAdmins(me) ? (
            <section className="card" aria-labelledby="admin-heading">
              <h2 id="admin-heading" style={{ marginBottom: '0.75rem' }}>
                Admin shortcuts
              </h2>
              <div className="stack" style={{ '--gap': '0.5rem' } as React.CSSProperties}>
                <Link to="/admin?invite=1" className="btn btn-secondary">
                  <UserPlus aria-hidden /> Add a person
                </Link>
                <Link to="/admin?tab=roles" className="btn btn-secondary">
                  <ShieldCheck aria-hidden /> Roles and permissions
                </Link>
              </div>
            </section>
          ) : null}

          {me.businesses.length ? (
            <section className="card" aria-labelledby="business-heading">
              <h2 id="business-heading" style={{ marginBottom: '0.5rem' }}>
                Your business
              </h2>
              {me.businesses.map((b) => (
                <p key={b.id}>
                  <strong>{b.name}</strong>
                </p>
              ))}
              <p className="small muted">
                {plural(me.shops.length, 'shop')}: {me.shops.map((s) => s.name).join(', ')}
              </p>
            </section>
          ) : null}
        </div>
      </div>
    </div>
  );
}
