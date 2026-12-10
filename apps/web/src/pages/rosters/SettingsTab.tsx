import {
  type BlockDto,
  dayLabel,
  type GroupDto,
  type OpeningDayDto,
  type RosterAccessDto,
  type RosterDto,
  timeRangeLabel,
  WEEKDAY_NAMES,
  WEEKDAYS,
  type Weekday,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarX, Pencil, Plus, Trash, Users } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { Button, Dialog, EmptyState, IconButton, Spinner, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { plural } from '../../lib/format';
import { useDirectory, usePeople } from '../../lib/queries';
import { can, errorMessage, rosterKeys, today, useBlocks, useGroups } from '../../lib/rostering';
import { useMe } from '../../lib/session';
import { RosterDialog } from './RosterDialog';

export function SettingsTab({ roster, onDeleted }: { roster: RosterDto; onDeleted: () => void }) {
  const me = useMe();
  const canSettings = can(me, 'settings.manage');
  return (
    <div className="settings-grid">
      <RosterDetails roster={roster} canEdit={canSettings} onDeleted={onDeleted} />
      {roster.shop ? <OpeningHoursCard shopId={roster.shop.id} canEditWeekly={canSettings} /> : null}
      {roster.shop && canSettings ? <BlocksCard shopId={roster.shop.id} /> : null}
      {canSettings ? <AccessCard roster={roster} /> : null}
      {canSettings ? <GroupsCard /> : null}
    </div>
  );
}

// ─── Roster details ──────────────────────────────────────────────────────────

function RosterDetails({
  roster,
  canEdit,
  onDeleted,
}: {
  roster: RosterDto;
  canEdit: boolean;
  onDeleted: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  async function remove() {
    if (!window.confirm(`Delete ${roster.name}? Rosters with shifts are archived so their history is kept.`))
      return;
    setBusy(true);
    try {
      await api.rosters.remove(roster.id);
      await queryClient.invalidateQueries({ queryKey: rosterKeys.all });
      toast(`${roster.name} removed`);
      onDeleted();
    } catch (err) {
      toast(errorMessage(err, 'Could not remove the roster.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="roster-details">
      <div className="card-header">
        <h2 id="roster-details">{roster.name}</h2>
        {canEdit && roster.kind === 'custom' ? (
          <div className="row">
            <Button size="sm" icon={<Pencil />} onClick={() => setEditing(true)}>
              Edit
            </Button>
            <IconButton label="Delete roster" size="sm" onClick={() => void remove()} disabled={busy}>
              <Trash />
            </IconButton>
          </div>
        ) : null}
      </div>
      <dl className="details">
        <dt>Type</dt>
        <dd>{roster.kind === 'shop' ? 'Shop roster' : 'Custom roster'}</dd>
        <dt>Where</dt>
        <dd>{roster.shop?.name ?? roster.venue ?? 'Various'}</dd>
        {roster.description ? (
          <>
            <dt>About</dt>
            <dd>{roster.description}</dd>
          </>
        ) : null}
        <dt>Who can see it</dt>
        <dd>
          {roster.kind === 'shop'
            ? 'Vendors trading at this shop, plus anyone given access below.'
            : 'Only the groups and businesses given access below.'}
        </dd>
      </dl>
      <RosterDialog
        open={editing}
        roster={roster}
        onClose={() => setEditing(false)}
        onSaved={() => setEditing(false)}
      />
    </section>
  );
}

// ─── Opening hours ───────────────────────────────────────────────────────────

type DayDraft = { open: boolean; opensAt: string; closesAt: string; staff: number };

function OpeningHoursCard({ shopId, canEditWeekly }: { shopId: string; canEditWeekly: boolean }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const hours = useQuery({
    queryKey: rosterKeys.openingHours(shopId),
    queryFn: () => api.settings.openingHours(shopId),
  });
  const [draft, setDraft] = useState<Record<Weekday, DayDraft> | null>(null);
  const [busy, setBusy] = useState(false);
  const [overrideOpen, setOverrideOpen] = useState(false);

  const toDraft = (weekly: OpeningDayDto[]) =>
    Object.fromEntries(
      WEEKDAYS.map((d) => {
        const w = weekly.find((x) => x.weekday === d);
        return [
          d,
          w
            ? { open: true, opensAt: w.opensAt, closesAt: w.closesAt, staff: w.staff }
            : { open: false, opensAt: '09:00', closesAt: '17:00', staff: 1 },
        ];
      }),
    ) as Record<Weekday, DayDraft>;

  async function saveWeekly(e: FormEvent) {
    e.preventDefault();
    if (!draft) return;
    setBusy(true);
    try {
      const next = await api.settings.saveOpeningHours(shopId, {
        weekly: WEEKDAYS.filter((d) => draft[d].open).map((d) => ({
          weekday: d,
          opensAt: draft[d].opensAt,
          closesAt: draft[d].closesAt,
          staff: draft[d].staff,
        })),
      });
      queryClient.setQueryData(rosterKeys.openingHours(shopId), next);
      setDraft(null);
      toast('Opening hours saved');
    } catch (err) {
      toast(errorMessage(err, 'Could not save the opening hours.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function removeOverride(date: string) {
    try {
      const next = await api.settings.removeOverride(shopId, date);
      queryClient.setQueryData(rosterKeys.openingHours(shopId), next);
      toast('Special hours removed');
    } catch (err) {
      toast(errorMessage(err, 'Could not remove them.'), 'error');
    }
  }

  if (hours.isPending) return <Spinner />;
  const data = hours.data;
  if (!data) return null;
  const upcoming = data.overrides.filter((o) => o.date >= today());

  return (
    <section className="card stack" aria-labelledby="opening-hours">
      <div className="card-header">
        <h2 id="opening-hours">Opening hours</h2>
        {canEditWeekly && !draft ? (
          <Button size="sm" icon={<Pencil />} onClick={() => setDraft(toDraft(data.weekly))}>
            Edit
          </Button>
        ) : null}
      </div>
      {draft ? (
        <form className="stack" onSubmit={saveWeekly}>
          <table className="table compact">
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col">Opens</th>
                <th scope="col">Closes</th>
                <th scope="col">Staff</th>
              </tr>
            </thead>
            <tbody>
              {WEEKDAYS.map((d) => {
                const day = draft[d];
                const set = (patch: Partial<DayDraft>) => setDraft({ ...draft, [d]: { ...day, ...patch } });
                const name = WEEKDAY_NAMES[d - 1];
                return (
                  <tr key={d}>
                    <td>
                      <label className="check" style={{ padding: 0 }}>
                        <input
                          type="checkbox"
                          checked={day.open}
                          onChange={(e) => set({ open: e.target.checked })}
                        />
                        <span>{name}</span>
                      </label>
                    </td>
                    <td>
                      <input
                        aria-label={`${name} opens`}
                        className="input"
                        type="time"
                        step={900}
                        disabled={!day.open}
                        value={day.opensAt}
                        onChange={(e) => set({ opensAt: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        aria-label={`${name} closes`}
                        className="input"
                        type="time"
                        step={900}
                        disabled={!day.open}
                        value={day.closesAt}
                        onChange={(e) => set({ closesAt: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        aria-label={`${name} staff on`}
                        className="input"
                        type="number"
                        min={1}
                        max={20}
                        disabled={!day.open}
                        value={day.staff}
                        onChange={(e) => set({ staff: Number(e.target.value) || 1 })}
                        style={{ width: '5rem' }}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="row">
            <Button type="submit" variant="primary" busy={busy}>
              Save hours
            </Button>
            <Button onClick={() => setDraft(null)}>Cancel</Button>
          </div>
        </form>
      ) : (
        <ul className="list hours-list">
          {WEEKDAYS.map((d) => {
            const w = data.weekly.find((x) => x.weekday === d);
            return (
              <li key={d} className="row spread">
                <span>{WEEKDAY_NAMES[d - 1]}</span>
                <span className={w ? '' : 'muted'}>
                  {w
                    ? `${timeRangeLabel(w.opensAt, w.closesAt)} · ${plural(w.staff, 'person')} on`
                    : 'Closed'}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      <div className="card-header" style={{ marginTop: '0.5rem' }}>
        <h3>Special hours</h3>
        <Button size="sm" icon={<Plus />} onClick={() => setOverrideOpen(true)}>
          Add date
        </Button>
      </div>
      {upcoming.length ? (
        <ul className="list">
          {upcoming.map((o) => (
            <li key={o.id} className="row spread">
              <span>
                <strong>{dayLabel(o.date)}</strong>
                {o.note ? <span className="muted"> · {o.note}</span> : null}
              </span>
              <span className="row" style={{ '--gap': '0.35rem' } as React.CSSProperties}>
                <span className={o.closed ? 'pill pill-danger' : 'pill'}>
                  {o.closed
                    ? 'Closed'
                    : `${timeRangeLabel(o.opensAt ?? '', o.closesAt ?? '')}${o.staff ? ` · ${o.staff} on` : ''}`}
                </span>
                <IconButton
                  label={`Remove special hours on ${dayLabel(o.date)}`}
                  size="sm"
                  onClick={() => void removeOverride(o.date)}
                >
                  <Trash />
                </IconButton>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="small muted">
          <CalendarX aria-hidden style={{ width: '0.9rem', verticalAlign: '-0.15rem' }} /> No public holidays,
          late nights or closures coming up.
        </p>
      )}
      <OverrideDialog shopId={shopId} open={overrideOpen} onClose={() => setOverrideOpen(false)} />
    </section>
  );
}

function OverrideDialog({ shopId, open, onClose }: { shopId: string; open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [date, setDate] = useState('');
  const [closed, setClosed] = useState(true);
  const [opensAt, setOpensAt] = useState('09:00');
  const [closesAt, setClosesAt] = useState('17:00');
  const [staff, setStaff] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDate(today());
    setClosed(true);
    setOpensAt('09:00');
    setClosesAt('17:00');
    setStaff('');
    setNote('');
    setError(null);
  }, [open]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const next = await api.settings.setOverride(shopId, {
        date,
        closed,
        opensAt: closed ? null : opensAt,
        closesAt: closed ? null : closesAt,
        staff: closed || !staff ? null : Number(staff),
        note: note || null,
      });
      queryClient.setQueryData(rosterKeys.openingHours(shopId), next);
      toast(`Special hours saved for ${dayLabel(date)}`);
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not save the special hours.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Special hours"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form="override-form" variant="primary" busy={busy}>
            Save
          </Button>
        </>
      }
    >
      <form id="override-form" className="stack" onSubmit={save}>
        <div className="field">
          <label htmlFor="override-date">Date</label>
          <input
            id="override-date"
            className="input"
            type="date"
            required
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </div>
        <fieldset className="segmented" aria-label="Open or closed">
          <button type="button" aria-pressed={closed} onClick={() => setClosed(true)}>
            Closed
          </button>
          <button type="button" aria-pressed={!closed} onClick={() => setClosed(false)}>
            Different hours
          </button>
        </fieldset>
        {!closed ? (
          <div className="form-grid">
            <div className="field">
              <label htmlFor="override-opens">Opens</label>
              <input
                id="override-opens"
                className="input"
                type="time"
                step={900}
                required
                value={opensAt}
                onChange={(e) => setOpensAt(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="override-closes">Closes</label>
              <input
                id="override-closes"
                className="input"
                type="time"
                step={900}
                required
                value={closesAt}
                onChange={(e) => setClosesAt(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="override-staff">Staff on</label>
              <input
                id="override-staff"
                className="input"
                type="number"
                min={1}
                max={20}
                placeholder="Usual"
                value={staff}
                onChange={(e) => setStaff(e.target.value)}
              />
            </div>
          </div>
        ) : null}
        <div className="field">
          <label htmlFor="override-note">
            Reason <span className="muted">(optional)</span>
          </label>
          <input
            id="override-note"
            className="input"
            maxLength={200}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. Christmas Day, late-night shopping"
          />
        </div>
        <p className="hint">
          Shifts already on the roster aren't changed. Fill from opening hours uses these hours.
        </p>
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

// ─── Blocks ──────────────────────────────────────────────────────────────────

function BlocksCard({ shopId }: { shopId: string }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const blocks = useBlocks(shopId);
  const [editing, setEditing] = useState<BlockDto | 'new' | null>(null);

  async function remove(b: BlockDto) {
    if (!window.confirm(`Delete ${b.name}? Required hours set for it are deleted too.`)) return;
    try {
      await api.settings.deleteBlock(b.id);
      await queryClient.invalidateQueries({ queryKey: rosterKeys.all });
      toast(`${b.name} deleted`);
    } catch (err) {
      toast(errorMessage(err, 'Could not delete the block.'), 'error');
    }
  }

  return (
    <section className="card stack" aria-labelledby="blocks">
      <div className="card-header">
        <h2 id="blocks">Blocks</h2>
        <Button size="sm" icon={<Plus />} onClick={() => setEditing('new')}>
          Add block
        </Button>
      </div>
      <p className="small muted">
        The periods vendors sign up for. Required hours are set per business for each block.
      </p>
      {blocks.isPending ? (
        <Spinner />
      ) : blocks.data?.length ? (
        <ul className="list">
          {blocks.data.map((b) => {
            const current = b.startsOn <= today() && b.endsOn >= today();
            return (
              <li key={b.id} className="row spread">
                <span>
                  <strong>{b.name}</strong> {current ? <span className="pill pill-leaf">Current</span> : null}
                  <span className="small muted" style={{ display: 'block' }}>
                    {dayLabel(b.startsOn)} – {dayLabel(b.endsOn)}
                    {b.renewalDeadline ? ` · renewals due ${dayLabel(b.renewalDeadline)}` : ''}
                  </span>
                </span>
                <span className="row" style={{ '--gap': '0.25rem' } as React.CSSProperties}>
                  <IconButton label={`Edit ${b.name}`} size="sm" onClick={() => setEditing(b)}>
                    <Pencil />
                  </IconButton>
                  <IconButton label={`Delete ${b.name}`} size="sm" onClick={() => void remove(b)}>
                    <Trash />
                  </IconButton>
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="small muted">No blocks yet.</p>
      )}
      <BlockDialog shopId={shopId} block={editing} onClose={() => setEditing(null)} />
    </section>
  );
}

function BlockDialog({
  shopId,
  block,
  onClose,
}: {
  shopId: string;
  block: BlockDto | 'new' | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [startsOn, setStartsOn] = useState('');
  const [endsOn, setEndsOn] = useState('');
  const [renewal, setRenewal] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!block) return;
    const b = block === 'new' ? null : block;
    setName(b?.name ?? '');
    setStartsOn(b?.startsOn ?? '');
    setEndsOn(b?.endsOn ?? '');
    setRenewal(b?.renewalDeadline ?? '');
    setError(null);
  }, [block]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = { shopId, name, startsOn, endsOn, renewalDeadline: renewal || null };
      if (block === 'new') await api.settings.createBlock(body);
      else if (block) await api.settings.updateBlock(block.id, body);
      await queryClient.invalidateQueries({ queryKey: rosterKeys.all });
      toast(`${name} saved`);
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not save the block.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={!!block}
      onClose={onClose}
      title={block === 'new' ? 'New block' : 'Edit block'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form="block-form" variant="primary" busy={busy}>
            Save
          </Button>
        </>
      }
    >
      <form id="block-form" className="stack" onSubmit={save}>
        <div className="field">
          <label htmlFor="block-name">Name</label>
          <input
            id="block-name"
            className="input"
            required
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Autumn block"
          />
        </div>
        <div className="form-grid">
          <div className="field">
            <label htmlFor="block-start">Starts</label>
            <input
              id="block-start"
              className="input"
              type="date"
              required
              value={startsOn}
              onChange={(e) => setStartsOn(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="block-end">Ends</label>
            <input
              id="block-end"
              className="input"
              type="date"
              required
              min={startsOn || undefined}
              value={endsOn}
              onChange={(e) => setEndsOn(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="block-renewal">
              Renewals due <span className="muted">(optional)</span>
            </label>
            <input
              id="block-renewal"
              className="input"
              type="date"
              value={renewal}
              onChange={(e) => setRenewal(e.target.value)}
            />
          </div>
        </div>
        <p className="hint">Blocks at the same shop can't overlap.</p>
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

// ─── Access ──────────────────────────────────────────────────────────────────

function AccessCard({ roster }: { roster: RosterDto }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const groups = useGroups();
  const directory = useDirectory();
  const [adding, setAdding] = useState('');
  const [busy, setBusy] = useState(false);
  const entries = roster.access ?? [];

  async function save(next: Pick<RosterAccessDto, 'groupId' | 'businessId' | 'canClaim'>[]) {
    setBusy(true);
    try {
      await api.rosters.setAccess(roster.id, { entries: next });
      await queryClient.invalidateQueries({ queryKey: rosterKeys.all });
      toast('Access updated');
    } catch (err) {
      toast(errorMessage(err, 'Could not update access.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  const current = entries.map(({ groupId, businessId, canClaim }) => ({ groupId, businessId, canClaim }));
  const options = [
    ...(groups.data ?? [])
      .filter((g) => !entries.some((e) => e.groupId === g.id))
      .map((g) => ({ key: `g:${g.id}`, label: `Group: ${g.name}` })),
    ...(directory.data ?? [])
      .filter((b) => b.status !== 'former' && !entries.some((e) => e.businessId === b.id))
      .map((b) => ({ key: `b:${b.id}`, label: b.name })),
  ];

  return (
    <section className="card stack" aria-labelledby="roster-access">
      <div className="card-header">
        <h2 id="roster-access">Who else can see this roster</h2>
      </div>
      <p className="small muted">
        {roster.kind === 'shop'
          ? `Vendors trading at ${roster.shop?.name} always see it. Add groups or businesses from other shops, e.g. for cover.`
          : 'Give a group or business access. They see the roster and, if allowed, can claim its open shifts.'}
      </p>
      {entries.length ? (
        <ul className="list">
          {entries.map((e, i) => (
            <li key={e.id} className="row spread">
              <span>
                {e.groupId ? <Users aria-hidden style={{ width: '1rem', verticalAlign: '-0.2rem' }} /> : null}{' '}
                {e.label}
              </span>
              <span className="row" style={{ '--gap': '0.25rem' } as React.CSSProperties}>
                <label className="check" style={{ padding: '0.25rem' }}>
                  <input
                    type="checkbox"
                    checked={e.canClaim}
                    disabled={busy}
                    onChange={(ev) =>
                      void save(current.map((c, j) => (j === i ? { ...c, canClaim: ev.target.checked } : c)))
                    }
                  />
                  <span className="small">Can claim open shifts</span>
                </label>
                <IconButton
                  label={`Remove ${e.label}`}
                  size="sm"
                  disabled={busy}
                  onClick={() => void save(current.filter((_, j) => j !== i))}
                >
                  <Trash />
                </IconButton>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="small muted">Nobody extra yet.</p>
      )}
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (!adding) return;
          const [kind, id] = adding.split(':');
          void save([
            ...current,
            {
              groupId: kind === 'g' ? (id ?? null) : null,
              businessId: kind === 'b' ? (id ?? null) : null,
              canClaim: true,
            },
          ]).then(() => setAdding(''));
        }}
      >
        <label htmlFor="access-add" className="visually-hidden">
          Group or business
        </label>
        <select
          id="access-add"
          className="select grow"
          value={adding}
          onChange={(e) => setAdding(e.target.value)}
        >
          <option value="">Choose a group or business…</option>
          {options.map((o) => (
            <option key={o.key} value={o.key}>
              {o.label}
            </option>
          ))}
        </select>
        <Button type="submit" icon={<Plus />} disabled={!adding} busy={busy}>
          Add
        </Button>
      </form>
    </section>
  );
}

// ─── Groups ──────────────────────────────────────────────────────────────────

function GroupsCard() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const groups = useGroups();
  const [editing, setEditing] = useState<GroupDto | 'new' | null>(null);

  async function remove(g: GroupDto) {
    if (!window.confirm(`Delete the ${g.name} group? Rosters shared with it lose that access.`)) return;
    try {
      await api.settings.deleteGroup(g.id);
      await queryClient.invalidateQueries({ queryKey: rosterKeys.all });
      toast(`${g.name} deleted`);
    } catch (err) {
      toast(errorMessage(err, 'Could not delete the group.'), 'error');
    }
  }

  return (
    <section className="card stack" aria-labelledby="groups">
      <div className="card-header">
        <h2 id="groups">Groups</h2>
        <Button size="sm" icon={<Plus />} onClick={() => setEditing('new')}>
          New group
        </Button>
      </div>
      <p className="small muted">Named sets of people, like workshop hosts, for sharing custom rosters.</p>
      {groups.isPending ? (
        <Spinner />
      ) : groups.data?.length ? (
        <ul className="list">
          {groups.data.map((g) => (
            <li key={g.id} className="row spread">
              <span style={{ minWidth: 0 }}>
                <strong>{g.name}</strong>
                <span className="small muted truncate" style={{ display: 'block' }}>
                  {g.members.length ? g.members.map((m) => m.name).join(', ') : 'No members yet'}
                </span>
              </span>
              <span className="row" style={{ '--gap': '0.25rem' } as React.CSSProperties}>
                <IconButton label={`Edit ${g.name}`} size="sm" onClick={() => setEditing(g)}>
                  <Pencil />
                </IconButton>
                <IconButton label={`Delete ${g.name}`} size="sm" onClick={() => void remove(g)}>
                  <Trash />
                </IconButton>
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState title="No groups yet" />
      )}
      <GroupDialog group={editing} onClose={() => setEditing(null)} />
    </section>
  );
}

function GroupDialog({ group, onClose }: { group: GroupDto | 'new' | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const people = usePeople();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [members, setMembers] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!group) return;
    const g = group === 'new' ? null : group;
    setName(g?.name ?? '');
    setDescription(g?.description ?? '');
    setMembers(new Set(g?.members.map((m) => m.id) ?? []));
    setFilter('');
    setError(null);
  }, [group]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = { name, description: description || null, memberIds: [...members] };
      if (group === 'new') await api.settings.createGroup(body);
      else if (group) await api.settings.updateGroup(group.id, body);
      await queryClient.invalidateQueries({ queryKey: rosterKeys.all });
      toast(`${name} saved`);
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not save the group.'));
    } finally {
      setBusy(false);
    }
  }

  const q = filter.trim().toLowerCase();
  const list = (people.data ?? []).filter((p) => !q || `${p.name} ${p.label}`.toLowerCase().includes(q));

  return (
    <Dialog
      open={!!group}
      onClose={onClose}
      title={group === 'new' ? 'New group' : 'Edit group'}
      footer={
        <>
          <span className="small muted grow">{plural(members.size, 'member')}</span>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form="group-form" variant="primary" busy={busy}>
            Save
          </Button>
        </>
      }
    >
      <form id="group-form" className="stack" onSubmit={save}>
        <div className="field">
          <label htmlFor="group-name">Name</label>
          <input
            id="group-name"
            className="input"
            required
            maxLength={80}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="group-description">
            Description <span className="muted">(optional)</span>
          </label>
          <input
            id="group-description"
            className="input"
            maxLength={500}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
        <fieldset
          className="stack"
          style={{ '--gap': '0.4rem', border: 0, padding: 0, margin: 0 } as React.CSSProperties}
        >
          <legend className="label">Members</legend>
          <input
            className="input"
            aria-label="Filter people"
            placeholder="Filter people"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
          <div className="member-picker">
            {list.map((p) => (
              <label key={p.id} className="check">
                <input
                  type="checkbox"
                  checked={members.has(p.id)}
                  onChange={(e) => {
                    const next = new Set(members);
                    if (e.target.checked) next.add(p.id);
                    else next.delete(p.id);
                    setMembers(next);
                  }}
                />
                <span>
                  {p.name} <span className="small muted">{p.label}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>
        {error ? (
          <p className="error" role="alert">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}
