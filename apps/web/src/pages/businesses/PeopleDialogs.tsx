import {
  BUSINESS_ROLE_LABELS,
  type BusinessDetailDto,
  type BusinessMemberRole,
  type BusinessPersonDto,
} from '@lemonfizz/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Archive, Trash } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button, Dialog, FormError, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { plural } from '../../lib/format';
import { errorMessage } from '../../lib/rostering';
import { invalidateBusinesses } from './common';

function RoleChoice({
  name,
  value,
  onChange,
}: {
  name: string;
  value: BusinessMemberRole;
  onChange: (r: BusinessMemberRole) => void;
}) {
  return (
    <fieldset className="field">
      <legend>Role</legend>
      <div className="row wrap" style={{ '--gap': '0.4rem 1.25rem' } as React.CSSProperties}>
        {(['primary', 'member'] as BusinessMemberRole[]).map((r) => (
          <label key={r} className="check">
            <input type="radio" name={name} checked={value === r} onChange={() => onChange(r)} />
            <span>{BUSINESS_ROLE_LABELS[r]}</span>
          </label>
        ))}
      </div>
      <span className="hint">
        The main contact is who admins go to first. A business can have more than one.
      </span>
    </fieldset>
  );
}

/** Adds someone to the business by email: links an existing login, or creates and invites a new one. */
export function AddPersonDialog({
  business,
  onClose,
}: {
  business: BusinessDetailDto | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<BusinessMemberRole>('member');
  const [sendInvite, setSendInvite] = useState(true);
  const [needsName, setNeedsName] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!business) return;
    setEmail('');
    setName('');
    setPhone('');
    setRole(business.people.length ? 'member' : 'primary');
    setSendInvite(true);
    setNeedsName(false);
    setError(null);
  }, [business]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!business) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await api.businesses.addPerson(business.id, {
        email,
        name: name || undefined,
        phone: phone || null,
        role,
        sendInvite,
      });
      const added = updated.people.find((p) => p.email === email.trim().toLowerCase());
      await invalidateBusinesses(queryClient);
      toast(
        added?.status === 'invited' && sendInvite
          ? `${added.name} added and emailed a sign-in link`
          : `${added?.name ?? 'They'} added to ${business.name}`,
      );
      onClose();
    } catch (err) {
      const message = errorMessage(err, 'Could not add them.');
      if (/name/i.test(message) && !name) setNeedsName(true);
      setError(message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={!!business}
      onClose={onClose}
      title={business ? `Add someone to ${business.name}` : ''}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form="add-person-form" variant="primary" busy={busy}>
            Add person
          </Button>
        </>
      }
    >
      <form id="add-person-form" className="stack" onSubmit={save}>
        <p className="muted small">
          If they already sign in to Lemon Fizz Hub (for another business, say), they're linked to this one.
          Otherwise a login is made for them.
        </p>
        <div className="field">
          <label htmlFor="person-email">Email</label>
          <input
            id="person-email"
            className="input"
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </div>
        <div className="row wrap" style={{ '--gap': '0.75rem' } as React.CSSProperties}>
          <div className="field grow" style={{ minWidth: '12rem' }}>
            <label htmlFor="person-name">
              Name {needsName ? null : <span className="muted">(for a new login)</span>}
            </label>
            <input
              id="person-name"
              className="input"
              maxLength={120}
              required={needsName}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="field" style={{ width: '11rem' }}>
            <label htmlFor="person-phone">
              Phone <span className="muted">(optional)</span>
            </label>
            <input
              id="person-phone"
              className="input"
              type="tel"
              maxLength={40}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </div>
        </div>
        <RoleChoice name="add-role" value={role} onChange={setRole} />
        <label className="check">
          <input type="checkbox" checked={sendInvite} onChange={(e) => setSendInvite(e.target.checked)} />
          <span>Email a sign-in link if they haven't signed in before</span>
        </label>
        <FormError message={error} />
      </form>
    </Dialog>
  );
}

/**
 * A person's role in this business and, for vendor logins, their contact details and whether
 * they can sign in. Admins' logins are managed on Team & access.
 */
export function PersonDialog({
  business,
  person,
  onClose,
}: {
  business: BusinessDetailDto;
  person: BusinessPersonDto | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<BusinessMemberRole>('member');
  const [canSignIn, setCanSignIn] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!person) return;
    setName(person.name);
    setEmail(person.email);
    setPhone(person.phone ?? '');
    setRole(person.role);
    setCanSignIn(person.status !== 'disabled');
    setError(null);
  }, [person]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!person) return;
    setBusy(true);
    setError(null);
    try {
      if (role !== person.role) await api.businesses.setRole(business.id, person.id, role);
      if (!person.isAdmin) {
        const changes = {
          ...(name !== person.name ? { name } : {}),
          ...(email.trim().toLowerCase() !== person.email ? { email } : {}),
          ...(phone !== (person.phone ?? '') ? { phone: phone || null } : {}),
          ...(canSignIn !== (person.status !== 'disabled') ? { canSignIn } : {}),
        };
        if (Object.keys(changes).length) await api.businesses.updateLogin(person.id, changes);
      }
      await invalidateBusinesses(queryClient);
      toast(
        canSignIn === (person.status !== 'disabled')
          ? `${name} saved`
          : canSignIn
            ? `${name} can sign in again`
            : `${name} is signed out and can't sign in`,
      );
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not save.'));
    } finally {
      setBusy(false);
    }
  }

  const others = person?.otherBusinesses ?? [];
  return (
    <Dialog
      open={!!person}
      onClose={onClose}
      title={person ? `Edit ${person.name}` : ''}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form="person-form" variant="primary" busy={busy}>
            Save
          </Button>
        </>
      }
    >
      {person ? (
        <form id="person-form" className="stack" onSubmit={save}>
          <RoleChoice name="edit-role" value={role} onChange={setRole} />
          {person.isAdmin ? (
            <p className="small muted">
              {person.name} is an admin, so their name, email and sign-in are managed on Team & access.
            </p>
          ) : (
            <>
              <div className="field">
                <label htmlFor="edit-name">Name</label>
                <input
                  id="edit-name"
                  className="input"
                  required
                  maxLength={120}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div className="row wrap" style={{ '--gap': '0.75rem' } as React.CSSProperties}>
                <div className="field grow" style={{ minWidth: '14rem' }}>
                  <label htmlFor="edit-email">Email</label>
                  <input
                    id="edit-email"
                    className="input"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
                <div className="field" style={{ width: '11rem' }}>
                  <label htmlFor="edit-phone">Phone</label>
                  <input
                    id="edit-phone"
                    className="input"
                    type="tel"
                    maxLength={40}
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                  />
                </div>
              </div>
              <span className="hint" style={{ marginTop: '-0.5rem' }}>
                They sign in with this email. Contact details show in the vendor directory.
                {others.length ? ` Changes apply to ${others.map((o) => o.name).join(', ')} too.` : ''}
              </span>
              <label className="check" style={{ alignItems: 'flex-start' }}>
                <input type="checkbox" checked={canSignIn} onChange={(e) => setCanSignIn(e.target.checked)} />
                <span>
                  Can sign in
                  <span className="small muted" style={{ display: 'block' }}>
                    Turning this off signs them out everywhere, stops notifications and takes them out of
                    chats. Their shifts and history stay.
                  </span>
                </span>
              </label>
            </>
          )}
          <FormError message={error} />
        </form>
      ) : null}
    </Dialog>
  );
}

/** Deletes a business with no history; one with history is marked Former instead. */
export function RemoveBusinessDialog({
  business,
  onClose,
}: {
  business: BusinessDetailDto | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (business) setError(null);
  }, [business]);

  async function remove() {
    if (!business) return;
    setBusy(true);
    setError(null);
    try {
      if (business.can.delete) {
        await api.businesses.remove(business.id);
        toast(`${business.name} deleted`);
        onClose();
        navigate('/businesses');
      } else {
        await api.businesses.update(business.id, { status: 'former' });
        toast(`${business.name} marked as former. Its history is kept.`);
        onClose();
      }
      await invalidateBusinesses(queryClient);
    } catch (err) {
      setError(errorMessage(err, 'Could not remove the business.'));
    } finally {
      setBusy(false);
    }
  }

  const alreadyFormer = business?.status === 'former' && !business.can.delete;
  return (
    <Dialog
      open={!!business}
      onClose={onClose}
      title={business ? `Remove ${business.name}?` : ''}
      footer={
        <>
          <Button onClick={onClose}>{alreadyFormer ? 'Close' : 'Keep it'}</Button>
          {alreadyFormer ? null : (
            <Button
              variant="danger"
              icon={business?.can.delete ? <Trash /> : <Archive />}
              busy={busy}
              onClick={() => void remove()}
            >
              {business?.can.delete ? 'Delete business' : 'Mark as former'}
            </Button>
          )}
        </>
      }
    >
      {business ? (
        <div className="stack">
          {business.can.delete ? (
            <p>
              {business.name} has no shifts, hours or messages yet, so it will be deleted with its business
              chat. Its people keep their logins.
            </p>
          ) : alreadyFormer ? (
            <p>
              {business.name} is already a former business. It has shifts, hours or messages on record, so
              it's kept for history and can't be deleted.
            </p>
          ) : (
            <>
              <p>
                {business.name} has{' '}
                {business.totalShifts
                  ? `${plural(business.totalShifts, 'shift')} on record`
                  : 'hours or chat messages on record'}
                , so it will be <strong>marked as former</strong> rather than deleted:
              </p>
              <ul
                className="stack"
                style={{ '--gap': '0.35rem', margin: 0, paddingLeft: '1.2rem' } as React.CSSProperties}
              >
                <li>It leaves the directory, and its people leave the shop and business chats.</li>
                <li>Past shifts and hours stay on record for reporting.</li>
                {business.upcomingShifts ? (
                  <li>
                    <strong>{plural(business.upcomingShifts, 'shift')} still to come</strong> stay on the
                    roster until you change them.
                  </li>
                ) : null}
                <li>You can change its status back at any time.</li>
              </ul>
            </>
          )}
          <FormError message={error} />
        </div>
      ) : null}
    </Dialog>
  );
}
