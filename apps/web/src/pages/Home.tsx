import {
  awaitingSignature,
  buildTodo,
  dayLabel,
  hoursLabel,
  messagePreview,
  moneyLabel,
  type TodoKind,
  timeRangeLabel,
} from '@lemonfizz/shared';
import { useQuery } from '@tanstack/react-query';
import {
  Bell,
  CalendarCheck,
  CalendarDays,
  ClipboardList,
  FileSignature,
  LifeBuoy,
  ListChecks,
  Megaphone,
  MessagesSquare,
  ShieldCheck,
  Store,
  UserPlus,
  Users,
} from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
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
import { availabilityRequestKey, can, myShiftKeys, today as todayDate } from '../lib/rostering';
import { useMe } from '../lib/session';
import { useAnnouncements } from './Announcements';
import { myBusinessKey } from './MyBusiness';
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
      {me.isAdmin ? <NeedsAttention /> : null}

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
  availability: () => '/shifts?tab=availability',
  renewal: () => '/business',
  sign: () => '/business',
  document: () => '/business',
  form: (id) => `/forms/${id}`,
  task: () => '/tasks',
  announcement: () => '/announcements',
};

const TODO_ICONS: Record<TodoKind, ReactNode> = {
  shifts: <CalendarDays aria-hidden />,
  cover: <LifeBuoy aria-hidden />,
  availability: <CalendarCheck aria-hidden />,
  renewal: <Store aria-hidden />,
  sign: <FileSignature aria-hidden />,
  document: <ShieldCheck aria-hidden />,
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
  const availability = useQuery({
    queryKey: availabilityRequestKey,
    queryFn: api.availabilityRequests.mine,
    enabled: isVendor,
  });
  const renewals = useQuery({
    queryKey: ['agreements', 'renewals', 'mine'],
    queryFn: api.agreements.myRenewals,
    enabled: isVendor,
  });
  const businesses = useQuery({
    queryKey: myBusinessKey,
    queryFn: api.myBusinesses,
    enabled: isVendor,
  });
  const items = buildTodo({
    availability: availability.data,
    renewals: renewals.data,
    toSign: awaitingSignature(businesses.data?.flatMap((b) => b.agreements) ?? []),
    documents: businesses.data?.flatMap((b) => b.documents),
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

/** The shop an admin last narrowed the dashboard to, on this device. */
const DASHBOARD_SHOP = 'lf-dashboard-shop';

/** Admins: what needs attention across their shops, or one of them. Each panel only shows when there's something in it. */
function NeedsAttention() {
  const [shop, setShop] = useState(() => localStorage.getItem(DASHBOARD_SHOP) ?? '');
  const d = useQuery({
    queryKey: ['dashboard', shop],
    queryFn: () => api.dashboard(shop || undefined),
    refetchInterval: 60_000,
    placeholderData: (previous) => previous,
  });
  // A shop they no longer look after: back to all of them.
  useEffect(() => {
    if (d.isError && shop) {
      localStorage.removeItem(DASHBOARD_SHOP);
      setShop('');
    }
  }, [d.isError, shop]);
  if (!d.data) return null;
  const {
    cover,
    unfilled,
    unconfirmed,
    hoursShort,
    hoursOver,
    unsigned,
    renewals,
    vacancies,
    documents,
    unacknowledged,
    applications,
    rent,
    forms,
    tasks,
  } = d.data;
  const panels: ReactNode[] = [];
  const shopName = d.data.shops.find((s) => s.id === shop)?.name;
  const filter =
    d.data.shops.length > 1 ? (
      <label className="row dashboard-filter" style={{ '--gap': '0.5rem' } as React.CSSProperties}>
        <span className="small muted">Showing</span>
        <select
          className="select"
          value={shop}
          onChange={(e) => {
            setShop(e.target.value);
            if (e.target.value) localStorage.setItem(DASHBOARD_SHOP, e.target.value);
            else localStorage.removeItem(DASHBOARD_SHOP);
          }}
        >
          <option value="">All my shops</option>
          {d.data.shops.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
    ) : null;

  if (cover?.open) {
    panels.push(
      <Link key="cover" to="/cover" className="card card-link attention">
        <span className={cover.overdue ? 'attention-figure danger' : 'attention-figure'}>{cover.open}</span>
        <span>
          <strong>{cover.open === 1 ? 'Cover request open' : 'Cover requests open'}</strong>
          <span className="small muted">
            {cover.overdue
              ? `${cover.overdue} past the deadline, waiting on Lemon Fizz`
              : 'Being answered by vendors'}
          </span>
        </span>
      </Link>,
    );
  }
  if (applications) {
    panels.push(
      <Link key="applications" to="/businesses/applications" className="card card-link attention">
        <span className="attention-figure">{applications}</span>
        <span>
          <strong>{applications === 1 ? 'Application waiting' : 'Applications waiting'}</strong>
          <span className="small muted">People asking to join the collective</span>
        </span>
      </Link>,
    );
  }
  if (unconfirmed?.shifts) {
    panels.push(
      <Link key="unconfirmed" to="/rosters" className="card card-link attention">
        <span className="attention-figure">{unconfirmed.shifts}</span>
        <span>
          <strong>{unconfirmed.shifts === 1 ? 'Shift not confirmed' : 'Shifts not confirmed'}</strong>
          <span className="small muted">In the next week, by {plural(unconfirmed.people, 'person')}</span>
        </span>
      </Link>,
    );
  }
  if (unfilled?.count) {
    panels.push(
      <section key="unfilled" className="card attention-list" aria-labelledby="unfilled-heading">
        <div className="card-header">
          <h3 id="unfilled-heading">
            {plural(unfilled.count, 'shift')} with nobody on {unfilled.count === 1 ? 'it' : 'them'}
          </h3>
          <Link to="/rosters" className="small">
            Rosters
          </Link>
        </div>
        <ul className="list">
          {unfilled.shifts.map((s) => (
            <li key={s.id} className="list-row">
              <span className="grow">
                <strong>{dayLabel(s.date)}</strong> {timeRangeLabel(s.start, s.end)}
              </span>
              <span className="small muted">{s.shop?.name ?? s.roster.name}</span>
            </li>
          ))}
        </ul>
        <p className="small muted">In the next two weeks.</p>
      </section>,
    );
  }
  if (hoursShort?.length) {
    panels.push(
      <section key="hours" className="card attention-list" aria-labelledby="hours-heading">
        <div className="card-header">
          <h3 id="hours-heading">Short on hours</h3>
          <Link to="/rosters" className="small">
            Hours
          </Link>
        </div>
        <ul className="list">
          {hoursShort.map((h) => (
            <li key={`${h.business.id}:${h.shop.id}`} className="list-row">
              <span className="grow">
                <strong>{h.business.name}</strong>
                <span className="small muted" style={{ display: 'block' }}>
                  {h.shop.name}, {h.block.name}
                </span>
              </span>
              <span className="pill pill-danger">{hoursLabel(h.shortMinutes)} short</span>
            </li>
          ))}
        </ul>
        <p className="small muted">Worked, rostered and drafted hours against what's required this block.</p>
      </section>,
    );
  }
  if (hoursOver?.length) {
    panels.push(
      <section key="hours-over" className="card attention-list" aria-labelledby="hours-over-heading">
        <div className="card-header">
          <h3 id="hours-over-heading">More than their share</h3>
          <Link to="/rosters?tab=hours" className="small">
            Hours
          </Link>
        </div>
        <ul className="list">
          {hoursOver.map((h) => (
            <li key={`${h.business.id}:${h.shop.id}`} className="list-row">
              <span className="grow">
                <strong>{h.business.name}</strong>
                <span className="small muted" style={{ display: 'block' }}>
                  {h.shop.name}, {hoursLabel(h.bookedMinutes)} of {hoursLabel(h.requiredMinutes)}
                </span>
              </span>
              <span className="pill pill-lemon">{hoursLabel(h.overMinutes)} over</span>
            </li>
          ))}
        </ul>
        <p className="small muted">Booked well past what's required while others at the shop are short.</p>
      </section>,
    );
  }
  if (documents?.length) {
    panels.push(
      <section key="documents" className="card attention-list" aria-labelledby="documents-heading">
        <div className="card-header">
          <h3 id="documents-heading">Insurance and documents running out</h3>
        </div>
        <ul className="list">
          {documents.map((doc) => (
            <li key={doc.id}>
              <Link to={`/businesses/${doc.business.id}`} className="list-row">
                <span className="grow">
                  <strong>{doc.business.name}</strong>
                  <span className="small muted" style={{ display: 'block' }}>
                    {doc.name}
                  </span>
                </span>
                <span className={doc.status === 'expired' ? 'pill pill-danger' : 'pill pill-lemon'}>
                  {doc.status === 'expired' ? 'Ran out' : 'Runs out'} {dayLabel(doc.expiresOn)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
        <p className="small muted">The businesses have been reminded to upload the new ones.</p>
      </section>,
    );
  }
  if (unsigned?.length) {
    panels.push(
      <section key="unsigned" className="card attention-list" aria-labelledby="unsigned-heading">
        <div className="card-header">
          <h3 id="unsigned-heading">Agreements waiting to be signed</h3>
        </div>
        <ul className="list">
          {unsigned.map((u) => (
            <li key={u.id}>
              <Link to={`/businesses/${u.business.id}`} className="list-row">
                <span className="grow">
                  <strong>{u.business.name}</strong>
                  <span className="small muted" style={{ display: 'block' }}>
                    {u.type} at {u.shop.name}
                  </span>
                </span>
                <span className="small muted">Asked {shortTime(u.requestedAt)}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>,
    );
  }
  if (renewals?.length) {
    panels.push(
      <section key="renewals" className="card attention-list" aria-labelledby="renewals-heading">
        <div className="card-header">
          <h3 id="renewals-heading">Renewals coming up</h3>
          <Link to="/rosters?tab=hours" className="small">
            Answers
          </Link>
        </div>
        <ul className="list">
          {renewals.map((r) => (
            <li key={r.block.id} className="stack" style={{ '--gap': '0.35rem' } as React.CSSProperties}>
              <span>
                <strong>{r.shop.name}</strong>
                <span className="small muted" style={{ display: 'block' }}>
                  After {r.block.name}, answers due {dayLabel(r.deadline)}
                </span>
              </span>
              <span className="row wrap" style={{ '--gap': '0.35rem' } as React.CSSProperties}>
                {r.leaving ? <span className="pill pill-danger">{r.leaving} leaving</span> : null}
                {r.change ? <span className="pill pill-lemon">{r.change} want a change</span> : null}
                {r.waiting ? <span className="pill">{r.waiting} not answered</span> : null}
              </span>
            </li>
          ))}
        </ul>
        <p className="small muted">No answer means staying.</p>
      </section>,
    );
  }
  if (vacancies?.length) {
    panels.push(
      <section key="vacancies" className="card attention-list" aria-labelledby="vacancies-heading">
        <div className="card-header">
          <h3 id="vacancies-heading">Empty spaces</h3>
          <Link to="/locations" className="small">
            Spaces
          </Link>
        </div>
        <ul className="list">
          {vacancies.map((v) => (
            <li key={v.shop.id} className="list-row">
              <span className="grow">
                <strong>{v.shop.name}</strong>
                <span className="small muted" style={{ display: 'block' }}>
                  {v.spaces.slice(0, 6).join(', ')}
                  {v.spaces.length > 6 ? ` and ${v.spaces.length - 6} more` : ''}
                </span>
              </span>
              <span className="pill">{plural(v.spaces.length, 'space')}</span>
            </li>
          ))}
        </ul>
        <p className="small muted">Spaces in use with no active agreement today.</p>
      </section>,
    );
  }
  if (unacknowledged?.length) {
    panels.push(
      <section key="unacknowledged" className="card attention-list" aria-labelledby="unack-heading">
        <div className="card-header">
          <h3 id="unack-heading">Updates not yet confirmed</h3>
          <Link to="/announcements" className="small">
            Announcements
          </Link>
        </div>
        <ul className="list">
          {unacknowledged.map((a) => (
            <li key={a.id} className="list-row">
              <span className="grow">
                <strong>{a.title}</strong>
              </span>
              <span className="pill">
                {a.acknowledged} of {a.recipients}
              </span>
            </li>
          ))}
        </ul>
        <p className="small muted">Announcements asking people to confirm they've read them.</p>
      </section>,
    );
  }
  if (rent?.length) {
    panels.push(
      <section key="rent" className="card attention-list" aria-labelledby="rent-heading">
        <div className="card-header">
          <h3 id="rent-heading">Rent still to pay</h3>
          <Link to="/rosters?tab=hours" className="small">
            Hours and rent
          </Link>
        </div>
        <ul className="list">
          {rent.map((r) => (
            <li key={r.block.id} className="list-row">
              <span className="grow">
                <strong>{r.shop.name}</strong>
                <span className="small muted" style={{ display: 'block' }}>
                  {r.block.name}, from {plural(r.businesses, 'business')}
                </span>
              </span>
              <span className="pill pill-danger">{moneyLabel(r.outstandingCents)}</span>
            </li>
          ))}
        </ul>
        <p className="small muted">This block's rent less what's been recorded as paid.</p>
      </section>,
    );
  }
  if (forms?.length) {
    panels.push(
      <section key="forms" className="card attention-list" aria-labelledby="forms-heading">
        <div className="card-header">
          <h3 id="forms-heading">Forms waiting for answers</h3>
          <Link to="/forms?tab=sent" className="small">
            Sent forms
          </Link>
        </div>
        <ul className="list">
          {forms.map((f) => (
            <li key={f.id}>
              <Link to={`/forms/sent/${f.id}`} className="list-row">
                <span className="grow">
                  <strong>{f.title}</strong>
                  {f.closesAt ? (
                    <span className="small muted" style={{ display: 'block' }}>
                      Closes {shortTime(f.closesAt)}
                    </span>
                  ) : null}
                </span>
                <span className="pill">
                  {f.answered} of {f.expected}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>,
    );
  }
  if (tasks?.length) {
    panels.push(
      <section key="tasks" className="card attention-list" aria-labelledby="tasks-heading">
        <div className="card-header">
          <h3 id="tasks-heading">Tasks not finished</h3>
          <Link to="/tasks?tab=sent" className="small">
            Sent tasks
          </Link>
        </div>
        <ul className="list">
          {tasks.map((t) => (
            <li key={t.id} className="list-row">
              <span className="grow">
                <strong>{t.title}</strong>
                {t.dueAt ? (
                  <span
                    className={t.overdue ? 'small danger-text' : 'small muted'}
                    style={{ display: 'block' }}
                  >
                    {t.overdue ? 'Overdue since' : 'Due'} {shortTime(t.dueAt)}
                  </span>
                ) : null}
              </span>
              <span className="pill">
                {t.completed} of {t.assigned} done
              </span>
            </li>
          ))}
        </ul>
      </section>,
    );
  }

  if (panels.length === 0) {
    return (
      <section className="card attention-clear row wrap" aria-label="Needs attention">
        <p className="muted grow">
          {shopName
            ? `Nothing needs your attention at ${shopName} right now.`
            : 'Nothing needs your attention right now.'}
        </p>
        {filter}
      </section>
    );
  }
  return (
    <section aria-labelledby="attention-heading" className="stack">
      <div className="row wrap" style={{ justifyContent: 'space-between' }}>
        <h2 id="attention-heading" className="section-title">
          Needs attention{shopName ? ` at ${shopName}` : ''}
        </h2>
        {filter}
      </div>
      <div className="grid attention-grid">{panels}</div>
      {shopName && (forms?.length || tasks?.length) ? (
        <p className="small muted">
          Forms and tasks aren't tied to a shop, so they show whichever shop you pick.
        </p>
      ) : null}
    </section>
  );
}
