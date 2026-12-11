import { hasPermission, type NotificationDto } from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  Bell,
  BookOpen,
  Briefcase,
  CalendarDays,
  CalendarRange,
  Citrus,
  ClipboardList,
  House,
  LayoutGrid,
  LifeBuoy,
  ListChecks,
  LogOut,
  Megaphone,
  Menu,
  MessagesSquare,
  Monitor,
  Moon,
  Search,
  ShieldCheck,
  Sparkles,
  Store,
  Sun,
  Users,
} from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate, useSearchParams } from 'react-router';
import { api } from '../lib/api';
import { relative } from '../lib/format';
import { formsToDo, useMyForms } from '../lib/forms';
import { useNotifications, useUnreadMessages, useUnreadNotifications } from '../lib/queries';
import { useFeatures } from '../lib/rostering';
import { useMe, useSession } from '../lib/session';
import { type ThemePref, useTheme } from '../lib/theme';
import { useAnnouncements } from '../pages/Announcements';
import { tasksToDo, useMyTasks } from '../pages/Tasks';
import { Avatar, Badge, IconButton } from './ui';

type NavItem = {
  to: string;
  label: string;
  icon: ReactNode;
  badge?: number;
  /** What the badge counts, for screen readers. */
  badgeLabel?: string;
  soon?: boolean;
};

export function canManageAdmins(me: ReturnType<typeof useMe>) {
  return me.isOwner || me.permissions['admins.manage'] !== undefined;
}

export function Layout({ children }: { children: ReactNode }) {
  const me = useMe();
  const { signOut } = useSession();
  const unread = useUnreadMessages();
  const managesRosters = me.isAdmin && hasPermission(me.permissions, me.isOwner, 'roster.manage');
  const cover = useQuery({ queryKey: ['cover'], queryFn: api.cover.list, enabled: managesRosters });
  const coverCount = cover.data?.toManage.length ?? 0;
  const announcementList = useAnnouncements();
  const unreadAnnouncements = (announcementList.data ?? []).filter((a) => !a.readAt).length;
  const formsWaiting = formsToDo(useMyForms().data).length;
  const tasksWaiting = tasksToDo(useMyTasks().data).length;
  const location = useLocation();
  const features = useFeatures();
  const [navOpen, setNavOpen] = useState(false);

  // Close the mobile drawer whenever the route changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: run on navigation only
  useEffect(() => setNavOpen(false), [location.pathname]);

  const workspace: NavItem[] = [
    { to: '/', label: me.isAdmin ? 'Today' : 'Home', icon: <House /> },
    { to: '/messages', label: 'Messages', icon: <MessagesSquare />, badge: unread },
    ...(me.businesses.length
      ? [
          { to: '/shifts', label: 'My shifts', icon: <CalendarDays /> },
          {
            to: '/business',
            label: me.businesses.length > 1 ? 'My businesses' : 'My business',
            icon: <Store />,
          },
          ...(features.data?.fizz ? [{ to: '/fizz', label: 'Ask Fizz', icon: <Sparkles /> }] : []),
        ]
      : []),
    {
      to: '/announcements',
      label: 'Announcements',
      icon: <Megaphone />,
      badge: unreadAnnouncements,
      badgeLabel: 'unread',
    },
    { to: '/directory', label: 'Directory', icon: <Users /> },
    { to: '/knowledge', label: 'Knowledge Hub', icon: <BookOpen /> },
    { to: '/forms', label: 'Forms', icon: <ClipboardList />, badge: formsWaiting, badgeLabel: 'to fill in' },
    { to: '/tasks', label: 'Tasks', icon: <ListChecks />, badge: tasksWaiting, badgeLabel: 'to do' },
  ];
  const manage: NavItem[] = me.isAdmin
    ? [
        ...(hasPermission(me.permissions, me.isOwner, 'people.manage')
          ? [{ to: '/businesses', label: 'Businesses', icon: <Briefcase /> }]
          : []),
        { to: '/rosters', label: 'Rosters', icon: <CalendarRange /> },
        ...(managesRosters
          ? [
              {
                to: '/cover',
                label: 'Cover',
                icon: <LifeBuoy />,
                badge: coverCount,
                badgeLabel: 'needing cover',
              },
            ]
          : []),
        ...(hasPermission(me.permissions, me.isOwner, 'agreements.manage') ||
        hasPermission(me.permissions, me.isOwner, 'people.view_confidential')
          ? [{ to: '/spaces', label: 'Spaces', icon: <LayoutGrid /> }]
          : []),
        ...(hasPermission(me.permissions, me.isOwner, 'settings.manage')
          ? [{ to: '/locations', label: 'Locations', icon: <Store /> }]
          : []),
        ...(canManageAdmins(me) ? [{ to: '/admin', label: 'Team & access', icon: <ShieldCheck /> }] : []),
        ...(canManageAdmins(me) ? [{ to: '/status', label: 'System status', icon: <Activity /> }] : []),
      ]
    : [];

  const role = me.isOwner ? 'Owner' : me.isAdmin ? 'Admin' : (me.businesses[0]?.name ?? 'Vendor');

  return (
    <div className={navOpen ? 'app nav-open' : 'app'}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <nav className="sidebar" aria-label="Main">
        <Link to="/" className="brand">
          <span className="brand-mark">
            <Citrus aria-hidden />
          </span>
          Lemon Fizz Hub
        </Link>
        <NavSection items={workspace} />
        {manage.length ? <NavSection title="Manage" items={manage} /> : null}
        <div className="sidebar-footer">
          <Link to="/profile" className="row grow who" style={{ '--gap': '0.6rem' } as React.CSSProperties}>
            <Avatar name={me.name} size={2.25} />
            <span className="grow">
              <span className="truncate" style={{ display: 'block', fontWeight: 700 }}>
                {me.name}
              </span>
              <span className="truncate small muted" style={{ display: 'block' }}>
                {role}
              </span>
            </span>
          </Link>
          <IconButton label="Sign out" size="sm" onClick={() => void signOut()}>
            <LogOut />
          </IconButton>
        </div>
      </nav>
      <div className="scrim" aria-hidden="true" onClick={() => setNavOpen(false)} />

      <div className="main-col">
        <header className="topbar">
          <IconButton
            label="Open menu"
            className="menu-btn"
            aria-expanded={navOpen}
            onClick={() => setNavOpen((o) => !o)}
          >
            <Menu />
          </IconButton>
          <GlobalSearch />
          <ThemeToggle />
          <NotificationsMenu />
        </header>
        <main id="main" className="content" tabIndex={-1}>
          {children}
        </main>
      </div>
    </div>
  );
}

function NavSection({ title, items }: { title?: string; items: NavItem[] }) {
  return (
    <div className="nav-section">
      {title ? <div className="nav-title">{title}</div> : null}
      {items.map((item) => (
        <NavLink key={item.to} to={item.to} end={item.to === '/'} className="nav-link">
          {item.icon}
          <span>{item.label}</span>
          {item.badge ? (
            <Badge count={item.badge} label={item.badgeLabel} />
          ) : item.soon ? (
            <span className="soon">Soon</span>
          ) : null}
        </NavLink>
      ))}
    </div>
  );
}

/** Searches every message you can see. "/" or Ctrl/⌘-K focuses it. */
function GlobalSearch() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const location = useLocation();
  const [q, setQ] = useState(location.pathname === '/search' ? (params.get('q') ?? '') : '');
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if ((e.key === 'k' && (e.metaKey || e.ctrlKey)) || (e.key === '/' && !typing)) {
        e.preventDefault();
        input.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (q.trim()) navigate(`/search?q=${encodeURIComponent(q.trim())}`);
  }

  return (
    <search className="search">
      <form className="input-icon" onSubmit={submit}>
        <Search aria-hidden />
        <label htmlFor="global-search" className="visually-hidden">
          Search messages
        </label>
        <input
          ref={input}
          id="global-search"
          className="input"
          type="search"
          placeholder="Search messages"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <span className="kbd" aria-hidden="true">
          /
        </span>
      </form>
    </search>
  );
}

function ThemeToggle() {
  const [pref, setPref] = useTheme();
  const next: Record<ThemePref, ThemePref> = { system: 'light', light: 'dark', dark: 'system' };
  const icon = pref === 'dark' ? <Moon /> : pref === 'light' ? <Sun /> : <Monitor />;
  const label = { system: 'Theme: match device', light: 'Theme: light', dark: 'Theme: dark' }[pref];
  return (
    <IconButton label={`${label}. Change theme`} onClick={() => setPref(next[pref])}>
      {icon}
    </IconButton>
  );
}

export function notificationTarget(n: NotificationDto): string {
  const conversationId = n.data.conversationId;
  if (typeof conversationId === 'string') return `/messages/${conversationId}`;
  if (n.type.startsWith('availability.')) return '/shifts?tab=availability';
  if (n.type === 'renewal.requested') return '/business';
  if (n.type === 'renewal.answered') return '/rosters?tab=hours';
  if (n.type === 'agreement.sign_requested') return '/business';
  if (n.type === 'application.received') return '/businesses/applications';
  if (n.type === 'document.added' || (n.type === 'document.expired' && n.data.forAdmins === true))
    return typeof n.data.businessId === 'string' ? `/businesses/${n.data.businessId}` : '/businesses';
  if (n.type === 'document.expiring' || n.type === 'document.expired') return '/business';
  if (n.type === 'agreement.signed' && typeof n.data.businessId === 'string')
    return `/businesses/${n.data.businessId}`;
  if (n.type.startsWith('shift.') || n.type.startsWith('cover.')) return '/shifts';
  return '/notifications';
}

function NotificationsMenu() {
  const [open, setOpen] = useState(false);
  const unread = useUnreadNotifications();
  const notifications = useNotifications();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  async function openNotification(n: NotificationDto) {
    setOpen(false);
    if (!n.readAt) {
      await api.notifications.markRead(n.id).catch(() => undefined);
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    }
    navigate(notificationTarget(n));
  }

  async function markAll() {
    await api.notifications.markAllRead();
    queryClient.invalidateQueries({ queryKey: ['notifications'] });
  }

  const items = (notifications.data ?? []).slice(0, 8);
  return (
    <div className="popover-anchor" ref={ref}>
      <IconButton
        label={unread ? `Notifications, ${unread} unread` : 'Notifications'}
        aria-expanded={open}
        aria-haspopup="true"
        onClick={() => setOpen((o) => !o)}
      >
        <Bell />
        <Badge count={unread} dot />
      </IconButton>
      {open ? (
        <section className="popover" aria-label="Notifications">
          <div className="popover-header">
            <h2>Notifications</h2>
            {unread ? (
              <button type="button" className="link-button small" onClick={() => void markAll()}>
                Mark all read
              </button>
            ) : null}
          </div>
          <div className="popover-body">
            {items.length === 0 ? (
              <p className="muted" style={{ padding: '1.5rem 1rem', textAlign: 'center' }}>
                You're all caught up.
              </p>
            ) : (
              items.map((n) => (
                <button
                  type="button"
                  key={n.id}
                  className={n.readAt ? 'notification' : 'notification unread'}
                  onClick={() => void openNotification(n)}
                >
                  <span className="notification-icon" aria-hidden="true">
                    <Bell />
                  </span>
                  <span className="grow">
                    <strong style={{ display: 'block' }}>{n.title}</strong>
                    <span className="small">{n.body}</span>
                    <span className="small muted" style={{ display: 'block' }}>
                      {relative(n.createdAt)}
                    </span>
                  </span>
                </button>
              ))
            )}
          </div>
          <div className="popover-footer">
            <Link to="/notifications" onClick={() => setOpen(false)}>
              See all notifications
            </Link>
          </div>
        </section>
      ) : null}
    </div>
  );
}
