import type { DirectoryBusinessDto } from '@lemonfizz/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Lock, Mail, MessagesSquare, Pencil, Phone, Search, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Avatar, EmptyState, IconButton, PageHeader, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { plural } from '../lib/format';
import { useDirectory } from '../lib/queries';
import { useMe } from '../lib/session';
import { managesBusiness } from './businesses/common';

function matches(b: DirectoryBusinessDto, q: string) {
  return [
    b.name,
    b.craft ?? '',
    ...b.shops.map((s) => s.name),
    ...b.people.map((p) => `${p.name} ${p.email}`),
  ]
    .join(' ')
    .toLowerCase()
    .includes(q);
}

/** Every vendor's contact details, visible to all signed-in users (as agreed with the owner). */
export function DirectoryPage() {
  const me = useMe();
  const directory = useDirectory();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [query, setQuery] = useState('');
  const [shop, setShop] = useState<string | null>(null);

  const shops = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of directory.data ?? []) for (const s of b.shops) map.set(s.id, s.name);
    return [...map].sort((a, b) => a[1].localeCompare(b[1]));
  }, [directory.data]);

  const list = (directory.data ?? []).filter(
    (b) =>
      (!shop || b.shops.some((s) => s.id === shop)) && (!query || matches(b, query.trim().toLowerCase())),
  );

  async function message(userId: string) {
    const c = await api.conversations.openDirect(userId);
    await queryClient.invalidateQueries({ queryKey: ['conversations'] });
    navigate(`/messages/${c.id}`);
  }

  return (
    <div className="page">
      <PageHeader
        title="Vendor directory"
        description="Contact details for every vendor business, so you can reach each other directly."
      />
      <div className="row wrap" style={{ '--gap': '1rem' } as React.CSSProperties}>
        <div className="input-icon grow" style={{ minWidth: '16rem', maxWidth: '28rem' }}>
          <Search aria-hidden />
          <label htmlFor="dir-search" className="visually-hidden">
            Search vendors
          </label>
          <input
            id="dir-search"
            className="input"
            placeholder="Search by name, craft, shop or email"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <fieldset className="chips" aria-label="Filter by shop">
          <button type="button" className="chip" aria-pressed={shop === null} onClick={() => setShop(null)}>
            All shops
          </button>
          {shops.map(([id, name]) => (
            <button
              key={id}
              type="button"
              className="chip"
              aria-pressed={shop === id}
              onClick={() => setShop(id)}
            >
              {name}
            </button>
          ))}
        </fieldset>
      </div>
      <p className="small muted" aria-live="polite">
        {plural(list.length, 'business')}
      </p>

      {directory.isPending ? <Spinner /> : null}
      {directory.data && list.length === 0 ? (
        <div className="card">
          <EmptyState icon={<Users />} title="No vendors match" />
        </div>
      ) : null}

      <div className="grid" style={{ '--min': '20rem' } as React.CSSProperties}>
        {list.map((b) => (
          <article key={b.id} className="card biz-card" aria-labelledby={`biz-${b.id}`}>
            <div className="row" style={{ alignItems: 'flex-start' }}>
              <Avatar name={b.name} size={3} />
              <div className="grow">
                <div className="row spread" style={{ alignItems: 'flex-start' }}>
                  <h2 id={`biz-${b.id}`}>{b.name}</h2>
                  {managesBusiness(
                    me,
                    b.shops.map((s) => s.id),
                  ) ? (
                    <Link
                      to={`/businesses/${b.id}`}
                      className="btn btn-ghost btn-sm"
                      aria-label={`Manage ${b.name}`}
                    >
                      <Pencil aria-hidden /> Manage
                    </Link>
                  ) : null}
                </div>
                {b.craft ? <p className="muted small">{b.craft}</p> : null}
                <div
                  className="row wrap"
                  style={{ '--gap': '0.35rem', marginTop: '0.4rem' } as React.CSSProperties}
                >
                  {b.shops.map((s) => (
                    <span key={s.id} className="pill pill-leaf">
                      {s.name}
                    </span>
                  ))}
                  {b.status !== 'active' ? <span className="pill">{b.status}</span> : null}
                </div>
              </div>
            </div>

            <ul className="list stack" style={{ '--gap': '0.5rem' } as React.CSSProperties}>
              {b.people.map((p) => (
                <li key={p.id} className="person" style={{ borderTop: 0 }}>
                  <Avatar name={p.name} size={2.25} />
                  <div className="grow" style={{ minWidth: 0 }}>
                    <strong className="truncate" style={{ display: 'block' }}>
                      {p.name}
                    </strong>
                    <a href={`mailto:${p.email}`} className="small truncate" style={{ display: 'block' }}>
                      {p.email}
                    </a>
                    {p.phone ? (
                      <a href={`tel:${p.phone.replace(/\s/g, '')}`} className="small">
                        {p.phone}
                      </a>
                    ) : null}
                  </div>
                  <div className="person-actions">
                    {p.phone ? (
                      <a
                        className="icon-btn sm"
                        href={`tel:${p.phone.replace(/\s/g, '')}`}
                        aria-label={`Call ${p.name}`}
                      >
                        <Phone />
                      </a>
                    ) : null}
                    <a className="icon-btn sm" href={`mailto:${p.email}`} aria-label={`Email ${p.name}`}>
                      <Mail />
                    </a>
                    {p.id !== me.id ? (
                      <IconButton label={`Message ${p.name}`} size="sm" onClick={() => void message(p.id)}>
                        <MessagesSquare />
                      </IconButton>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>

            {b.confidential ? (
              <div className="confidential">
                <Lock aria-hidden />
                <div>
                  <span className="visually-hidden">Admin only: </span>
                  <strong>Plan:</strong> {b.confidential.planTier ?? 'Not set'}
                  {b.confidential.privateNotes ? (
                    <p className="small muted" style={{ marginTop: '0.2rem' }}>
                      {b.confidential.privateNotes}
                    </p>
                  ) : null}
                </div>
              </div>
            ) : null}
          </article>
        ))}
      </div>
    </div>
  );
}
