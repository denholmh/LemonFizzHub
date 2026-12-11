import { DEFAULT_TIMEZONE, type LocationDto } from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarRange, LayoutGrid, Lock, MapPin, Pencil, Plus, RotateCcw, Store, Trash } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { Button, Dialog, EmptyState, PageHeader, Spinner, useToast } from '../components/ui';
import { api } from '../lib/api';
import { plural } from '../lib/format';
import { can, errorMessage, rosterKeys } from '../lib/rostering';
import { useMe } from '../lib/session';
import { SpacesDialog } from './agreements/Agreements';

const locationKeys = { list: ['locations'] as const };

/** Australian zones first; anything else the browser knows after them. */
function timezones(current: string): string[] {
  const all: string[] =
    typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [DEFAULT_TIMEZONE];
  const au = all.filter((z) => z.startsWith('Australia/'));
  return [...new Set([current, ...au, ...all.filter((z) => !z.startsWith('Australia/'))])];
}

export function LocationsPage() {
  const me = useMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const locations = useQuery({
    queryKey: locationKeys.list,
    queryFn: api.settings.locations,
    enabled: can(me, 'settings.manage'),
  });
  const [editing, setEditing] = useState<LocationDto | 'new' | null>(null);
  const [spacesOf, setSpacesOf] = useState<LocationDto | null>(null);
  const [removing, setRemoving] = useState<LocationDto | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  if (!can(me, 'settings.manage')) {
    return (
      <div className="page narrow">
        <div className="card">
          <EmptyState icon={<Lock />} title="Only admins who manage settings can see locations" />
        </div>
      </div>
    );
  }

  async function reopen(l: LocationDto) {
    setBusy(l.id);
    try {
      await api.settings.updateShop(l.id, { active: true });
      await invalidateAll(queryClient);
      toast(`${l.name} reopened, with its roster, shop chat and vendors back`);
    } catch (err) {
      toast(errorMessage(err, 'Could not reopen the location.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  const list = locations.data ?? [];
  const open = list.filter((l) => l.active);
  const closed = list.filter((l) => !l.active);

  return (
    <div className="page">
      <PageHeader
        eyebrow="Manage"
        title="Locations"
        description="The shops Lemon Fizz trades from. Each has its own roster, opening hours, blocks and shop chat."
        actions={
          <Button variant="primary" icon={<Plus />} onClick={() => setEditing('new')}>
            Add location
          </Button>
        }
      />
      {locations.isPending ? (
        <Spinner />
      ) : (
        <>
          <div className="card table-wrap" style={{ padding: '0.25rem 0.5rem' }}>
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Location</th>
                  <th scope="col">Time zone</th>
                  <th scope="col">Businesses</th>
                  <th scope="col">Upcoming shifts</th>
                  <th scope="col">
                    <span className="visually-hidden">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {open.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <strong style={{ display: 'block' }}>{l.name}</strong>
                      {l.address ? (
                        <span className="small muted">
                          <MapPin aria-hidden style={{ width: '0.8rem', verticalAlign: '-0.1rem' }} />{' '}
                          {l.address}
                        </span>
                      ) : null}
                    </td>
                    <td className="small">{l.timezone.replace('_', ' ')}</td>
                    <td>{l.businessCount}</td>
                    <td>{l.upcomingShifts}</td>
                    <td>
                      <div
                        className="row"
                        style={{ justifyContent: 'flex-end', '--gap': '0.4rem' } as React.CSSProperties}
                      >
                        <Link to={`/rosters?shop=${l.id}&tab=settings`} className="btn btn-ghost btn-sm">
                          <CalendarRange aria-hidden /> Roster & hours
                        </Link>
                        <Button size="sm" icon={<LayoutGrid />} onClick={() => setSpacesOf(l)}>
                          Spaces
                        </Button>
                        <Button size="sm" icon={<Pencil />} onClick={() => setEditing(l)}>
                          Edit
                        </Button>
                        <Button size="sm" variant="ghost" icon={<Trash />} onClick={() => setRemoving(l)}>
                          Remove
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {open.length === 0 ? (
              <EmptyState icon={<Store />} title="No locations yet">
                <p>Add the first shop to start building its roster.</p>
              </EmptyState>
            ) : null}
          </div>

          {closed.length ? (
            <section
              className="stack"
              aria-labelledby="closed-heading"
              style={{ '--gap': '0.6rem' } as React.CSSProperties}
            >
              <h2 id="closed-heading" style={{ fontSize: '1.05rem' }}>
                Closed
              </h2>
              <div className="card table-wrap" style={{ padding: '0.25rem 0.5rem' }}>
                <table className="table">
                  <tbody>
                    {closed.map((l) => (
                      <tr key={l.id}>
                        <td>
                          <strong style={{ display: 'block' }}>{l.name}</strong>
                          <span className="small muted">
                            {plural(l.totalShifts, 'shift')} on record · hidden from rosters, chats and the
                            directory
                          </span>
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <Button
                            size="sm"
                            icon={<RotateCcw />}
                            busy={busy === l.id}
                            onClick={() => void reopen(l)}
                          >
                            Reopen
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}
        </>
      )}
      <LocationDialog location={editing} onClose={() => setEditing(null)} />
      <RemoveDialog location={removing} onClose={() => setRemoving(null)} />
      <SpacesDialog shop={spacesOf} onClose={() => setSpacesOf(null)} />
    </div>
  );
}

async function invalidateAll(queryClient: ReturnType<typeof useQueryClient>) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: locationKeys.list }),
    queryClient.invalidateQueries({ queryKey: ['shops'] }),
    queryClient.invalidateQueries({ queryKey: rosterKeys.all }),
    queryClient.invalidateQueries({ queryKey: ['conversations'] }),
    queryClient.invalidateQueries({ queryKey: ['directory'] }),
  ]);
}

function LocationDialog({
  location,
  onClose,
}: {
  location: LocationDto | 'new' | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [timezone, setTimezone] = useState(DEFAULT_TIMEZONE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isNew = location === 'new';

  useEffect(() => {
    if (!location) return;
    const l = location === 'new' ? null : location;
    setName(l?.name ?? '');
    setAddress(l?.address ?? '');
    setTimezone(l?.timezone ?? DEFAULT_TIMEZONE);
    setError(null);
  }, [location]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!location) return;
    setBusy(true);
    setError(null);
    try {
      if (location === 'new') {
        const shop = await api.settings.createShop({ name, address: address || null, timezone });
        await invalidateAll(queryClient);
        toast(`${shop.name} added, with its own roster and shop chat. Set its opening hours next.`);
        onClose();
        navigate(`/rosters?shop=${shop.id}&tab=settings`);
      } else {
        await api.settings.updateShop(location.id, { name, address: address || null, timezone });
        await invalidateAll(queryClient);
        toast(`${name} saved`);
        onClose();
      }
    } catch (err) {
      setError(errorMessage(err, 'Could not save the location.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={!!location}
      onClose={onClose}
      title={isNew ? 'Add a location' : 'Edit location'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form="location-form" variant="primary" busy={busy}>
            {isNew ? 'Add location' : 'Save'}
          </Button>
        </>
      }
    >
      <form id="location-form" className="stack" onSubmit={save}>
        {isNew ? (
          <p className="muted">
            A new shop gets its own roster and a shop chat straight away. You'll set its opening hours and
            first block next.
          </p>
        ) : null}
        <div className="field">
          <label htmlFor="location-name">Name</label>
          <input
            id="location-name"
            className="input"
            required
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Hahndorf"
          />
        </div>
        <div className="field">
          <label htmlFor="location-address">
            Address <span className="muted">(optional)</span>
          </label>
          <input
            id="location-address"
            className="input"
            maxLength={300}
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="location-timezone">Time zone</label>
          <select
            id="location-timezone"
            className="select"
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
          >
            {timezones(timezone).map((z) => (
              <option key={z} value={z}>
                {z.replace('_', ' ')}
              </option>
            ))}
          </select>
          <span className="hint">Shift times at this location are in this time zone.</span>
        </div>
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

function RemoveDialog({ location, onClose }: { location: LocationDto | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (location) setError(null);
  }, [location]);

  async function remove() {
    if (!location) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.settings.removeShop(location.id);
      await invalidateAll(queryClient);
      toast(
        res.outcome === 'deleted'
          ? `${location.name} deleted`
          : `${location.name} closed${res.draftsRemoved ? `; ${plural(res.draftsRemoved, 'draft shift')} removed` : ''}`,
      );
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not remove the location.'));
    } finally {
      setBusy(false);
    }
  }

  const unused = location?.totalShifts === 0;
  return (
    <Dialog
      open={!!location}
      onClose={onClose}
      title={location ? `Remove ${location.name}?` : ''}
      footer={
        <>
          <Button onClick={onClose}>Keep it</Button>
          <Button variant="danger" icon={<Trash />} busy={busy} onClick={() => void remove()}>
            {unused ? 'Remove location' : 'Close location'}
          </Button>
        </>
      }
    >
      {location ? (
        <div className="stack">
          {unused ? (
            <p>
              {location.name} hasn't been rostered yet, so it will be deleted along with its roster, opening
              hours, blocks and shop chat. Admin access limited to it is removed too.
            </p>
          ) : (
            <>
              <p>
                {location.name} has shifts on record, so it will be <strong>closed</strong> rather than
                deleted:
              </p>
              <ul
                className="stack"
                style={{ '--gap': '0.35rem', margin: 0, paddingLeft: '1.2rem' } as React.CSSProperties}
              >
                <li>Past shifts and hours stay on record for reporting.</li>
                <li>Its roster is archived and future draft shifts are removed.</li>
                <li>
                  Vendors from the {plural(location.businessCount, 'business')} trading there stop seeing it
                  and leave the shop chat. Its message history is kept.
                </li>
                <li>You can reopen it later from this page, and everything comes back.</li>
              </ul>
              {location.upcomingShifts ? (
                <p className="small muted">
                  Published shifts still to come must be cancelled or moved first. Drafts are removed for you.
                </p>
              ) : null}
            </>
          )}
          {error ? (
            <p className="error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </Dialog>
  );
}
