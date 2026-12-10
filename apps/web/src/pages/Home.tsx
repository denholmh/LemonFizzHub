import { buildTodo, dayLabel, messagePreview, type TodoKind, timeRangeLabel } from '@lemonfizz/shared';
import { useQuery } from '@tanstack/react-query';
import {
  Bell,
  CalendarDays,
  ClipboardList,
  LifeBuoy,
  ListChecks,
  Megaphone,
  MessagesSquare,
  ShieldCheck,
  Store,
  UserPlus,
  Users,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { canManageAdmins, notificationTarget } from '../components/Layout';
import { Avatar, Badge, EmptyState } from '../components/ui';
import { api } from '../lib/api';
import { greeting, plural, relative, shortTime } from '../lib/format';
import { useMyForms } from '../lib/forms';
import {
  KIND_LABEL,
  useConversations,
  useDirectory,
  useNotifications,
  useShops,
  useUnreadMessages,
  useUnreadNotifications,
} from '../lib/queries';
import { can, myShiftKeys, today as todayDate } from '../lib/rostering';
import { useMe } from '../lib/session';
import { useAnnouncements } from './Announcements';
import { useMyTasks } from './Tasks';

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

      <ThingsToDo />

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
                            {c.lastMessage ? messagePreview(c.lastMessage) : null}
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

          <ShiftsCard />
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

/** Vendors: their next shift and anything to act on. Admins: who's on today across their shops. */
function ShiftsCard() {
  const me = useMe();
  const isVendor = me.businesses.length > 0;
  const seesRosters = can(me, 'roster.view') || can(me, 'roster.manage');
  const t = todayDate();
  const mine = useQuery({
    queryKey: [...myShiftKeys.all, 'next'],
    queryFn: () => api.myShifts.list(),
    enabled: isVendor,
  });
  const open = useQuery({ queryKey: myShiftKeys.open(), queryFn: api.myShifts.open, enabled: isVendor });
  const todays = useQuery({
    queryKey: ['rosters', 'today', t],
    queryFn: () => api.shifts.list({ from: t, to: t }),
    enabled: !isVendor && seesRosters,
  });

  if (isVendor) {
    const now = Date.now();
    const upcoming = (mine.data ?? []).filter((s) => new Date(s.endsAt).getTime() > now);
    const next = upcoming[0];
    const toAck = upcoming.filter((s) => !s.assignee?.acknowledgedAt).length;
    return (
      <section className="card" aria-labelledby="shift-heading">
        <div className="card-header">
          <h2 id="shift-heading">Your next shift</h2>
          <Link to="/shifts" className="small">
            All shifts
          </Link>
        </div>
        {next ? (
          <Link to="/shifts" className="list-row">
            <span className="stat-icon leaf" aria-hidden="true">
              <CalendarDays />
            </span>
            <span className="grow">
              <strong style={{ display: 'block' }}>
                {next.date === t ? 'Today' : dayLabel(next.date)}, {timeRangeLabel(next.start, next.end)}
              </strong>
              <span className="small muted">
                {next.roster.name}
                {next.shop && next.shop.name !== next.roster.name ? ` · ${next.shop.name}` : ''}
              </span>
            </span>
          </Link>
        ) : (
          <p className="muted">{mine.isPending ? 'Loading…' : 'No shifts coming up.'}</p>
        )}
        <div className="row wrap" style={{ '--gap': '0.4rem', marginTop: '0.5rem' } as React.CSSProperties}>
          {toAck ? (
            <Link to="/shifts" className="pill pill-lemon">
              {plural(toAck, 'shift')} to acknowledge
            </Link>
          ) : null}
          {open.data?.length ? (
            <Link to="/shifts?tab=open" className="pill pill-fizz">
              {plural(open.data.length, 'open shift')} to claim
            </Link>
          ) : null}
        </div>
      </section>
    );
  }

  if (!seesRosters) return null;
  const list = todays.data ?? [];
  const unfilled = list.filter((s) => !s.assignee).length;
  return (
    <section className="card" aria-labelledby="shift-heading">
      <div className="card-header">
        <h2 id="shift-heading">On today</h2>
        <Link to="/rosters" className="small">
          Rosters
        </Link>
      </div>
      {todays.isPending ? (
        <p className="muted">Loading…</p>
      ) : list.length === 0 ? (
        <p className="muted">No shifts today.</p>
      ) : (
        <>
          {unfilled ? (
            <p className="pill pill-fizz" style={{ marginBottom: '0.5rem' }}>
              {plural(unfilled, 'shift')} with nobody on
            </p>
          ) : null}
          <ul className="list">
            {list.slice(0, 6).map((s) => (
              <li key={s.id} className="row spread" style={{ padding: '0.45rem 0' }}>
                <span className="truncate">
                  <strong>{s.assignee?.user.name ?? 'Nobody yet'}</strong>
                  <span className="small muted"> · {s.shop?.name ?? s.roster.name}</span>
                </span>
                <span className="small muted">{timeRangeLabel(s.start, s.end)}</span>
              </li>
            ))}
          </ul>
          {list.length > 6 ? <p className="small muted">and {list.length - 6} more</p> : null}
        </>
      )}
    </section>
  );
}

const TODO_LINKS: Record<TodoKind, (id: string | null) => string> = {
  shifts: () => '/shifts',
  cover: () => '/shifts?tab=cover',
  form: (id) => `/forms/${id}`,
  task: () => '/tasks',
  announcement: () => '/announcements',
};

const TODO_ICONS: Record<TodoKind, ReactNode> = {
  shifts: <CalendarDays aria-hidden />,
  cover: <LifeBuoy aria-hidden />,
  form: <ClipboardList aria-hidden />,
  task: <ListChecks aria-hidden />,
  announcement: <Megaphone aria-hidden />,
};

/** Everything waiting on the person, most pressing first. Hidden for admins with nothing to do. */
function ThingsToDo() {
  const me = useMe();
  const isVendor = me.businesses.length > 0;
  const shifts = useQuery({
    queryKey: [...myShiftKeys.all, 'next'],
    queryFn: () => api.myShifts.list(),
    enabled: isVendor,
  });
  const cover = useQuery({ queryKey: ['cover'], queryFn: api.cover.list });
  const forms = useMyForms();
  const tasks = useMyTasks();
  const announcements = useAnnouncements();
  const items = buildTodo({
    shifts: shifts.data,
    cover: cover.data,
    forms: forms.data,
    tasks: tasks.data,
    announcements: announcements.data,
  });
  const loading = (isVendor && shifts.isPending) || forms.isPending || tasks.isPending;

  if (!items.length && (!isVendor || loading)) return null;
  return (
    <section className="card todo" aria-labelledby="todo-heading">
      <div className="card-header">
        <h2 id="todo-heading">Things to do</h2>
        {items.length ? <span className="small muted">{plural(items.length, 'thing')}</span> : null}
      </div>
      {items.length === 0 ? (
        <p className="muted">You're all caught up.</p>
      ) : (
        <ul className="todo-list">
          {items.slice(0, 8).map((item) => (
            <li key={item.key}>
              <Link
                to={TODO_LINKS[item.kind](item.id)}
                className={item.urgent ? 'todo-item urgent' : 'todo-item'}
              >
                <span className="todo-icon">{TODO_ICONS[item.kind]}</span>
                <span className="grow">
                  <strong>{item.title}</strong>
                  <span className="small muted">{item.detail}</span>
                </span>
                {item.kind === 'shifts' ? (
                  item.urgent ? (
                    <span className="pill pill-danger">Soon</span>
                  ) : null
                ) : item.dueAt ? (
                  <span className={item.urgent ? 'pill pill-danger' : 'pill'}>
                    Due {shortTime(item.dueAt)}
                  </span>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
