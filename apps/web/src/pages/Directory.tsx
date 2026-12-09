import { useMutation, useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { api } from '../lib/api';
import { useMe } from '../lib/session';

export function DirectoryPage() {
  const me = useMe();
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const directory = useQuery({ queryKey: ['directory'], queryFn: api.directory });
  const openChat = useMutation({
    mutationFn: (userId: string) => api.conversations.openDirect(userId),
    onSuccess: (c) => navigate(`/messages/${c.id}`),
  });

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = directory.data ?? [];
    if (!q) return all;
    return all.filter((b) =>
      [b.name, b.craft ?? '', ...b.people.map((p) => p.name), ...b.shops.map((s) => s.name)]
        .join(' ')
        .toLowerCase()
        .includes(q),
    );
  }, [directory.data, query]);

  return (
    <div className="page">
      <h1>Directory</h1>
      <label htmlFor="search" className="visually-hidden">
        Search makers, crafts and shops
      </label>
      <input
        id="search"
        type="search"
        placeholder="Search makers, crafts and shops"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <p className="muted" role="status">
        {directory.isLoading ? 'Loading…' : `${results.length} businesses`}
      </p>
      <ul className="directory">
        {results.map((b) => (
          <li key={b.id} className="card">
            <h2>{b.name}</h2>
            <p className="muted">
              {b.craft} · {b.shops.map((s) => s.name).join(', ')}
            </p>
            {b.people.map((p) => (
              <div key={p.id} className="person">
                <strong>{p.name}</strong>
                <a href={`mailto:${p.email}`}>{p.email}</a>
                {p.phone && <a href={`tel:${p.phone.replace(/\s/g, '')}`}>{p.phone}</a>}
                {p.id !== me.id && (
                  <button type="button" onClick={() => openChat.mutate(p.id)}>
                    Message {p.name.split(' ')[0]}
                  </button>
                )}
              </div>
            ))}
            {b.confidential && (
              <dl className="confidential" aria-label="Confidential">
                <dt>Plan</dt>
                <dd>{b.confidential.planTier ?? '—'}</dd>
                {b.confidential.privateNotes && (
                  <>
                    <dt>Private notes</dt>
                    <dd>{b.confidential.privateNotes}</dd>
                  </>
                )}
              </dl>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
