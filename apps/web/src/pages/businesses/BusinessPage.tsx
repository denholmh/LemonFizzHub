import {
  BUSINESS_ROLE_LABELS,
  BUSINESS_STATUS_HINTS,
  BUSINESS_STATUS_LABELS,
  type BusinessDetailDto,
  type BusinessPersonDto,
  dayLabel,
  hoursLabel,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  CalendarRange,
  Lock,
  Mail,
  MailPlus,
  Pencil,
  Phone,
  Star,
  Store,
  Trash,
  UserMinus,
  UserPlus,
  Users,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { Avatar, Button, EmptyState, Spinner, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { plural, relative } from '../../lib/format';
import { can, errorMessage, percent } from '../../lib/rostering';
import { useMe } from '../../lib/session';
import { AgreementsCard } from '../agreements/Agreements';
import { BusinessDialog } from './BusinessDialog';
import { businessKeys, invalidateBusinesses, STATUS_PILL } from './common';
import { BusinessDocumentsCard } from './Documents';
import { AddPersonDialog, PersonDialog, RemoveBusinessDialog } from './PeopleDialogs';

export function BusinessPage() {
  const { id = '' } = useParams();
  const business = useQuery({ queryKey: businessKeys.detail(id), queryFn: () => api.businesses.get(id) });
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const me = useMe();
  const seesAgreements = can(me, 'agreements.manage') || can(me, 'people.view_confidential');

  if (business.isPending) return <Spinner />;
  if (!business.data) {
    return (
      <div className="page narrow">
        <BackLink />
        <div className="card">
          <EmptyState icon={<Lock />} title="You can't open this business">
            <p>
              {errorMessage(
                business.error,
                'It may have been deleted, or it trades only at shops you don’t manage.',
              )}
            </p>
          </EmptyState>
        </div>
      </div>
    );
  }
  const b = business.data;

  return (
    <div className="page">
      <BackLink />
      <header className="page-header">
        <div className="row" style={{ '--gap': '1rem' } as React.CSSProperties}>
          <Avatar name={b.name} size={3.5} />
          <div>
            <h1>{b.name}</h1>
            <div className="row wrap" style={{ '--gap': '0.5rem' } as React.CSSProperties}>
              {b.craft ? <span className="muted">{b.craft}</span> : null}
              <span className={STATUS_PILL[b.status]}>{BUSINESS_STATUS_LABELS[b.status]}</span>
            </div>
          </div>
        </div>
        <div className="row wrap">
          <Button icon={<Pencil />} onClick={() => setEditing(true)}>
            Edit details
          </Button>
          <Button variant="ghost" icon={<Trash />} onClick={() => setRemoving(true)}>
            Remove
          </Button>
        </div>
      </header>
      {b.status === 'inactive' || b.status === 'former' ? (
        <div className="callout">
          <span>{BUSINESS_STATUS_HINTS[b.status]}</span>
        </div>
      ) : null}

      <div className="settings-grid">
        <PeopleCard business={b} />
        <div className="stack">
          <ShopsCard business={b} />
          {seesAgreements ? <AgreementsCard businessId={b.id} businessName={b.name} /> : null}
          {seesAgreements ? <BusinessDocumentsCard businessId={b.id} canChange={b.can.edit} /> : null}
          <HoursCard business={b} />
        </div>
        <DetailsCard business={b} onEdit={() => setEditing(true)} />
      </div>

      <BusinessDialog open={editing} business={b} onClose={() => setEditing(false)} />
      <RemoveBusinessDialog business={removing ? b : null} onClose={() => setRemoving(false)} />
    </div>
  );
}

function BackLink() {
  return (
    <Link to="/businesses" className="back-link">
      <ArrowLeft aria-hidden /> Businesses
    </Link>
  );
}

// ─── People ──────────────────────────────────────────────────────────────────

function PeopleCard({ business: b }: { business: BusinessDetailDto }) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<BusinessPersonDto | null>(null);
  return (
    <section className="card stack" aria-labelledby="people-heading">
      <div className="card-header" style={{ marginBottom: 0 }}>
        <div>
          <h2 id="people-heading">People</h2>
          <p className="small muted">
            Logins that work for this business: they get its shifts, hours and chats.
          </p>
        </div>
        <Button size="sm" icon={<UserPlus />} onClick={() => setAdding(true)}>
          Add person
        </Button>
      </div>
      {b.people.length === 0 ? (
        <EmptyState icon={<Users />} title="No one yet">
          <p>Add the main contact so they can sign in, see shifts and join the shop chats.</p>
        </EmptyState>
      ) : (
        <ul className="list stack" style={{ '--gap': '0.25rem' } as React.CSSProperties}>
          {b.people.map((p) => (
            <PersonRow key={p.id} business={b} person={p} onEdit={() => setEditing(p)} />
          ))}
        </ul>
      )}
      <AddPersonDialog business={adding ? b : null} onClose={() => setAdding(false)} />
      <PersonDialog business={b} person={editing} onClose={() => setEditing(null)} />
    </section>
  );
}

function PersonRow({
  business: b,
  person: p,
  onEdit,
}: {
  business: BusinessDetailDto;
  person: BusinessPersonDto;
  onEdit: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  async function run(kind: string, action: () => Promise<unknown>, done: string) {
    setBusy(kind);
    try {
      await action();
      await invalidateBusinesses(queryClient);
      toast(done);
    } catch (err) {
      toast(errorMessage(err, 'That didn’t work.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  const state =
    p.status === 'disabled'
      ? 'Sign-in turned off'
      : p.status === 'invited'
        ? 'Hasn’t signed in yet'
        : p.lastActiveAt
          ? `Active ${relative(p.lastActiveAt)}`
          : 'Active';

  return (
    <li className="person" style={{ alignItems: 'flex-start' }}>
      <Avatar name={p.name} size={2.5} />
      <div className="grow stack" style={{ '--gap': '0.15rem', minWidth: 0 } as React.CSSProperties}>
        <div className="row wrap" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
          <strong>{p.name}</strong>
          <span className={p.role === 'primary' ? 'tag leaf' : 'tag'}>
            {p.role === 'primary' ? <Star aria-hidden /> : null}
            {BUSINESS_ROLE_LABELS[p.role]}
          </span>
          {p.isAdmin ? <span className="tag">Admin</span> : null}
        </div>
        <div className="row wrap small" style={{ '--gap': '0.1rem 0.9rem' } as React.CSSProperties}>
          <span className="contact-line">
            <Mail aria-hidden /> {p.email}
          </span>
          {p.phone ? (
            <span className="contact-line">
              <Phone aria-hidden /> {p.phone}
            </span>
          ) : null}
        </div>
        <span className={p.status === 'disabled' ? 'small error' : 'small muted'}>
          {state}
          {p.otherBusinesses.length ? ` · Also with ${p.otherBusinesses.map((o) => o.name).join(', ')}` : ''}
        </span>
        <div className="row wrap" style={{ '--gap': '0.3rem', marginTop: '0.35rem' } as React.CSSProperties}>
          {p.status === 'invited' && !p.isAdmin ? (
            <Button
              size="sm"
              variant="ghost"
              icon={<MailPlus />}
              busy={busy === 'invite'}
              onClick={() =>
                void run('invite', () => api.businesses.resendInvite(p.id), `Sign-in link sent to ${p.email}`)
              }
            >
              Resend link
            </Button>
          ) : null}
          <Button size="sm" icon={<Pencil />} onClick={onEdit} aria-label={`Edit ${p.name}`}>
            Edit
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={<UserMinus />}
            busy={busy === 'remove'}
            aria-label={`Remove ${p.name} from ${b.name}`}
            onClick={() => {
              if (
                !window.confirm(
                  `Take ${p.name} off ${b.name}? Their login stays, and shifts already rostered stay on the roster.`,
                )
              )
                return;
              void run(
                'remove',
                () => api.businesses.removePerson(b.id, p.id),
                `${p.name} removed from ${b.name}`,
              );
            }}
          >
            Remove
          </Button>
        </div>
      </div>
    </li>
  );
}

// ─── Shops ───────────────────────────────────────────────────────────────────

function ShopsCard({ business: b }: { business: BusinessDetailDto }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const shops = useQuery({ queryKey: ['shops'], queryFn: api.shops });
  const current = b.shops.map((s) => s.id);
  const [selected, setSelected] = useState<string[]>(current);
  const [busy, setBusy] = useState(false);
  const currentKey = current.join(',');

  useEffect(() => setSelected(currentKey ? currentKey.split(',') : []), [currentKey]);

  const options = (shops.data ?? []).filter(
    (s) => b.editableShopIds.includes(s.id) || current.includes(s.id),
  );
  const dirty = [...selected].sort().join(',') !== [...current].sort().join(',');

  async function save() {
    setBusy(true);
    try {
      await api.businesses.setShops(b.id, selected);
      await invalidateBusinesses(queryClient);
      toast(`${b.name}'s shops saved. Shop chats updated.`);
    } catch (err) {
      toast(errorMessage(err, 'Could not save the shops.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="shops-heading">
      <div>
        <h2 id="shops-heading">Shops</h2>
        <p className="small muted">
          Where they trade. Their people join each shop's chat and can be rostered there.
        </p>
      </div>
      <fieldset aria-labelledby="shops-heading" style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="row wrap" style={{ '--gap': '0.4rem 1.25rem' } as React.CSSProperties}>
          {options.map((s) => {
            const locked = !b.editableShopIds.includes(s.id);
            return (
              <label key={s.id} className="check" title={locked ? 'You don’t manage this shop' : undefined}>
                <input
                  type="checkbox"
                  checked={selected.includes(s.id)}
                  disabled={locked}
                  onChange={() =>
                    setSelected(
                      selected.includes(s.id) ? selected.filter((x) => x !== s.id) : [...selected, s.id],
                    )
                  }
                />
                <span>
                  {s.name}
                  {locked ? <span className="muted"> (another admin's shop)</span> : null}
                </span>
              </label>
            );
          })}
        </div>
      </fieldset>
      {dirty ? (
        <div className="row">
          <Button variant="primary" size="sm" busy={busy} onClick={() => void save()}>
            Save shops
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(current)}>
            Undo
          </Button>
        </div>
      ) : null}
    </section>
  );
}

// ─── Hours ───────────────────────────────────────────────────────────────────

function HoursCard({ business: b }: { business: BusinessDetailDto }) {
  return (
    <section className="card stack" aria-labelledby="hours-heading">
      <div>
        <h2 id="hours-heading">Hours this block</h2>
        <p className="small muted">
          {plural(b.upcomingShifts, 'shift')} still to come · {plural(b.totalShifts, 'shift')} on record
        </p>
      </div>
      {b.hours.length === 0 ? (
        <p className="small muted">No current block at their shops yet.</p>
      ) : (
        <ul className="list stack" style={{ '--gap': '0.75rem' } as React.CSSProperties}>
          {b.hours.map((h) => {
            const done = percent(h.completedMinutes, h.requiredMinutes);
            const ahead = percent(h.completedMinutes + h.allocatedMinutes, h.requiredMinutes) - done;
            return (
              <li key={h.shop.id} className="stack" style={{ '--gap': '0.35rem' } as React.CSSProperties}>
                <div className="row spread">
                  <strong>{h.shop.name}</strong>
                  <Link to={`/rosters?shop=${h.shop.id}&tab=hours`} className="small">
                    <CalendarRange aria-hidden style={{ width: '0.85rem', verticalAlign: '-0.1rem' }} />{' '}
                    {h.requiredMinutes === null ? 'Set required hours' : 'Hours & roster'}
                  </Link>
                </div>
                <span className="small muted">
                  {h.block.name}, {dayLabel(h.block.startsOn)} – {dayLabel(h.block.endsOn)}
                </span>
                {h.requiredMinutes !== null ? (
                  <>
                    <div
                      className="progress"
                      role="img"
                      aria-label={`${done}% worked, ${done + ahead}% including rostered shifts`}
                    >
                      <span className="done" style={{ width: `${done}%` }} />
                      <span className="ahead" style={{ width: `${ahead}%` }} />
                    </div>
                    <span className="small">
                      {hoursLabel(h.completedMinutes)} worked · {hoursLabel(h.allocatedMinutes)} rostered ·{' '}
                      {hoursLabel(h.requiredMinutes)} required
                    </span>
                  </>
                ) : (
                  <span className="small">
                    {hoursLabel(h.completedMinutes + h.allocatedMinutes)} worked or rostered; no requirement
                    set
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

// ─── Details ─────────────────────────────────────────────────────────────────

function DetailsCard({ business: b, onEdit }: { business: BusinessDetailDto; onEdit: () => void }) {
  return (
    <section className="card stack" aria-labelledby="details-heading">
      <div className="card-header" style={{ marginBottom: 0 }}>
        <h2 id="details-heading">Details</h2>
        <Button size="sm" variant="ghost" icon={<Pencil />} onClick={onEdit}>
          Edit
        </Button>
      </div>
      <dl className="details">
        <dt>Status</dt>
        <dd>
          {BUSINESS_STATUS_LABELS[b.status]}
          <span className="small muted" style={{ display: 'block' }}>
            {BUSINESS_STATUS_HINTS[b.status]}
          </span>
        </dd>
        <dt>Makes</dt>
        <dd>{b.craft ?? <span className="muted">Not set</span>}</dd>
        <dt>Marketplace ID</dt>
        <dd>{b.marketplaceVendorId ?? <span className="muted">Not linked</span>}</dd>
        <dt>Added</dt>
        <dd>{dayLabel(b.createdAt.slice(0, 10))}</dd>
      </dl>
      {b.confidential ? (
        <div className="confidential">
          <Lock aria-hidden />
          <div className="stack" style={{ '--gap': '0.2rem' } as React.CSSProperties}>
            <span className="visually-hidden">Confidential: </span>
            <span>
              <strong>Plan:</strong> {b.confidential.planTier ?? 'Not set'}
            </span>
            {b.confidential.privateNotes ? (
              <p className="small" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>
                {b.confidential.privateNotes}
              </p>
            ) : (
              <span className="small muted">No private notes.</span>
            )}
          </div>
        </div>
      ) : null}
      {b.shops.length === 0 ? (
        <p className="small muted">
          <Store aria-hidden style={{ width: '0.85rem', verticalAlign: '-0.1rem' }} /> Not trading at any open
          shop.
        </p>
      ) : null}
    </section>
  );
}
