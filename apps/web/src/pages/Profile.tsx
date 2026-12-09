import { PERMISSION_KEYS, PERMISSIONS } from '@lemonfizz/shared';
import { useQuery } from '@tanstack/react-query';
import { LogOut, Save } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { Avatar, Button, PageHeader, useToast } from '../components/ui';
import { api } from '../lib/api';
import { useMe, useSession } from '../lib/session';

export function ProfilePage() {
  const me = useMe();
  const { setUser, signOut } = useSession();
  const toast = useToast();
  const shops = useQuery({ queryKey: ['shops'], queryFn: api.shops });
  const [name, setName] = useState(me.name);
  const [phone, setPhone] = useState(me.phone ?? '');
  const [busy, setBusy] = useState(false);
  const dirty = name.trim() !== me.name || (phone.trim() || null) !== me.phone;

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      setUser(await api.updateMe({ name: name.trim(), phone: phone.trim() || null }));
      toast('Profile saved');
    } catch {
      toast('Could not save your profile', 'error');
    } finally {
      setBusy(false);
    }
  }

  const shopName = (id: string) => shops.data?.find((s) => s.id === id)?.name ?? id;
  const granted = PERMISSION_KEYS.filter((k) => me.permissions[k] !== undefined);

  return (
    <div className="page narrow">
      <PageHeader
        title="Your profile"
        description="Your contact details are shown to other vendors in the directory."
      />
      <section className="card stack" aria-labelledby="details-heading">
        <div className="row">
          <Avatar name={me.name} size={3.5} />
          <div>
            <h2 id="details-heading">{me.name}</h2>
            <p className="muted small">{me.email}</p>
          </div>
        </div>
        <form className="stack" onSubmit={save}>
          <div className="field">
            <label htmlFor="name">Name</label>
            <input
              id="name"
              className="input"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="phone">Mobile</label>
            <input
              id="phone"
              className="input"
              type="tel"
              autoComplete="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="email">Email</label>
            <input id="email" className="input" value={me.email} disabled aria-describedby="email-hint" />
            <span id="email-hint" className="hint">
              To change your sign-in email, ask an admin.
            </span>
          </div>
          <div>
            <Button type="submit" variant="primary" icon={<Save />} busy={busy} disabled={!dirty}>
              Save changes
            </Button>
          </div>
        </form>
      </section>

      {me.businesses.length ? (
        <section className="card" aria-labelledby="biz-heading">
          <h2 id="biz-heading" style={{ marginBottom: '0.5rem' }}>
            Your business
          </h2>
          {me.businesses.map((b) => (
            <p key={b.id}>
              <strong>{b.name}</strong> <span className="muted small">({b.role} contact)</span>
            </p>
          ))}
          <p className="small muted">Shops: {me.shops.map((s) => s.name).join(', ')}</p>
        </section>
      ) : null}

      {me.isAdmin ? (
        <section className="card" aria-labelledby="access-heading">
          <h2 id="access-heading" style={{ marginBottom: '0.5rem' }}>
            Your admin access
          </h2>
          {me.isOwner ? (
            <p>You're the owner, so you can do everything.</p>
          ) : (
            <ul
              className="stack small"
              style={{ '--gap': '0.3rem', margin: 0, paddingLeft: '1.1rem' } as React.CSSProperties}
            >
              {granted.map((k) => {
                const scope = me.permissions[k];
                return (
                  <li key={k}>
                    {PERMISSIONS[k].label}
                    <span className="muted">
                      {' '}
                      — {scope === 'all' ? 'all shops' : (scope ?? []).map(shopName).join(', ')}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}

      <div>
        <Button icon={<LogOut />} onClick={() => void signOut()}>
          Sign out
        </Button>
      </div>
    </div>
  );
}
