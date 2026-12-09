import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { NavLink } from 'react-router';
import { api } from '../lib/api';
import { useMe, useSession } from '../lib/session';

export function Layout({ children }: { children: ReactNode }) {
  const me = useMe();
  const { signOut } = useSession();
  const conversations = useQuery({ queryKey: ['conversations'], queryFn: api.conversations.list });
  const unread = (conversations.data ?? []).reduce((sum, c) => sum + (c.mutedUntil ? 0 : c.unreadCount), 0);

  const links: { to: string; label: string; show: boolean; badge?: number }[] = [
    { to: '/', label: me.isAdmin ? 'Today' : 'Home', show: true },
    { to: '/shifts', label: 'My shifts', show: me.businesses.length > 0 },
    { to: '/rosters', label: 'Rosters', show: me.isAdmin },
    { to: '/messages', label: 'Messages', show: true, badge: unread },
    { to: '/directory', label: 'Directory', show: true },
    { to: '/knowledge', label: 'Knowledge Hub', show: true },
    { to: '/admin', label: 'Admin', show: me.isOwner || me.permissions['admins.manage'] !== undefined },
  ];

  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <nav className="sidebar" aria-label="Main">
        <div className="brand">
          <span aria-hidden="true">🍋</span> Lemon Fizz Hub
        </div>
        <ul>
          {links
            .filter((l) => l.show)
            .map((l) => (
              <li key={l.to}>
                <NavLink to={l.to} end={l.to === '/'}>
                  {l.label}
                  {l.badge ? (
                    <span className="badge">
                      {l.badge}
                      <span className="visually-hidden"> unread</span>
                    </span>
                  ) : null}
                </NavLink>
              </li>
            ))}
        </ul>
        <div className="sidebar-footer">
          <div className="who">
            <strong>{me.name}</strong>
            <span>{me.isOwner ? 'Owner' : me.isAdmin ? 'Admin' : (me.businesses[0]?.name ?? '')}</span>
          </div>
          <button type="button" className="link-button" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </nav>
      <main id="main" tabIndex={-1}>
        {children}
      </main>
    </div>
  );
}
