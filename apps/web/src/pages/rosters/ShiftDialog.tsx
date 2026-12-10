import { ApiError } from '@lemonfizz/client';
import {
  ASSIGNMENT_SOURCE_LABELS,
  type CandidateDto,
  hoursLabel,
  longDayLabel,
  minutesOf,
  type RosterDto,
  type ShiftDto,
  timeRangeLabel,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, Search, Trash, TriangleAlert, UserMinus } from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Avatar, Button, Dialog, Spinner, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { relative } from '../../lib/format';
import { useShops } from '../../lib/queries';
import { can, errorMessage, rosterKeys } from '../../lib/rostering';
import { useMe } from '../../lib/session';

const FIT_LABEL: Record<CandidateDto['fit'], string> = {
  available: 'Available',
  outside_window: 'Outside their hours',
  unavailable: 'Unavailable',
};

/** Create a shift, or view and edit one: times, who's on it, and where its hours count. */
export function ShiftDialog({
  roster,
  target,
  canManage,
  onClose,
}: {
  roster: RosterDto;
  target: { shift: ShiftDto | null; date: string } | null;
  canManage: boolean;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const shops = useShops();
  // After creating, the dialog switches to the new shift so someone can be put on it.
  const [shift, setShift] = useState<ShiftDto | null>(null);
  const [date, setDate] = useState('');
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('13:00');
  const [notes, setNotes] = useState('');
  const [open, setOpen] = useState(false);
  const [shopId, setShopId] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** Shows a shift as the server has it, discarding unsaved edits to the form. */
  const adopt = useCallback(
    (s: ShiftDto | null, fallbackDate: string) => {
      setShift(s);
      setDate(s?.date ?? fallbackDate);
      setStart(s?.start ?? '09:00');
      setEnd(s?.end ?? '13:00');
      setNotes(s?.notes ?? '');
      setOpen(s?.open ?? false);
      setShopId(s?.shop?.id ?? roster.shop?.id ?? '');
    },
    [roster.shop?.id],
  );

  useEffect(() => {
    if (!target) return;
    adopt(target.shift, target.date);
    setError(null);
  }, [target, adopt]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: rosterKeys.all });
  const changed =
    !shift ||
    shift.date !== date ||
    shift.start !== start ||
    shift.end !== end ||
    (shift.notes ?? '') !== notes ||
    shift.open !== open ||
    (roster.kind === 'custom' && (shift.shop?.id ?? '') !== shopId);
  const lengthOk = minutesOf(end) > minutesOf(start);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!lengthOk) {
      setError('The shift must end after it starts.');
      return;
    }
    setBusy('save');
    setError(null);
    try {
      const shop = roster.kind === 'custom' ? shopId || null : undefined;
      const next = shift
        ? await api.shifts.update(shift.id, { date, start, end, notes: notes || null, open, shopId: shop })
        : await api.rosters.createShift(roster.id, {
            date,
            start,
            end,
            notes: notes || null,
            open,
            shopId: shop,
          });
      await refresh();
      adopt(next, next.date);
      toast(shift ? 'Shift updated' : 'Shift added. Choose who is on it below.');
      if (shift && next.status === 'published' && next.assignee) {
        toast(`${next.assignee.user.name} has been told about the change`);
      }
    } catch (err) {
      setError(errorMessage(err, 'Could not save the shift.'));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!shift) return;
    setBusy('remove');
    setError(null);
    try {
      await api.shifts.remove(shift.id);
      await refresh();
      toast(shift.status === 'draft' ? 'Shift deleted' : 'Shift cancelled');
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not remove the shift.'));
    } finally {
      setBusy(null);
    }
  }

  const title = !target
    ? ''
    : shift
      ? `${longDayLabel(shift.date)}, ${timeRangeLabel(shift.start, shift.end)}`
      : `New shift on ${roster.name}`;

  return (
    <Dialog
      open={!!target}
      onClose={onClose}
      title={title}
      wide
      footer={
        canManage ? (
          <>
            {shift ? (
              <Button
                variant="danger"
                icon={<Trash />}
                busy={busy === 'remove'}
                onClick={() => void remove()}
              >
                {shift.status === 'draft' ? 'Delete shift' : 'Cancel shift'}
              </Button>
            ) : null}
            <span className="grow" />
            <Button onClick={onClose}>Close</Button>
            <Button
              type="submit"
              form="shift-form"
              variant="primary"
              busy={busy === 'save'}
              disabled={!changed}
            >
              {shift ? 'Save changes' : 'Add shift'}
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>Close</Button>
        )
      }
    >
      <div className="shift-dialog">
        <form id="shift-form" className="stack" onSubmit={save}>
          {shift ? (
            <div className="row wrap" style={{ '--gap': '0.35rem' } as React.CSSProperties}>
              <span className={shift.status === 'draft' ? 'pill pill-lemon' : 'pill pill-leaf'}>
                {shift.status === 'draft' ? 'Draft' : 'Published'}
              </span>
              <span className="pill">{hoursLabel(shift.minutes)}</span>
              {shift.shop ? <span className="pill">{shift.shop.name}</span> : null}
            </div>
          ) : null}
          <div className="form-grid">
            <div className="field">
              <label htmlFor="shift-date">Date</label>
              <input
                id="shift-date"
                className="input"
                type="date"
                required
                disabled={!canManage}
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="shift-start">Starts</label>
              <input
                id="shift-start"
                className="input"
                type="time"
                step={900}
                required
                disabled={!canManage}
                value={start}
                onChange={(e) => setStart(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="shift-end">Ends</label>
              <input
                id="shift-end"
                className="input"
                type="time"
                step={900}
                required
                disabled={!canManage}
                value={end}
                onChange={(e) => setEnd(e.target.value)}
                aria-invalid={!lengthOk || undefined}
              />
            </div>
          </div>
          {roster.kind === 'custom' ? (
            <div className="field">
              <label htmlFor="shift-shop">Shop</label>
              <select
                id="shift-shop"
                className="select"
                disabled={!canManage}
                value={shopId}
                onChange={(e) => setShopId(e.target.value)}
              >
                <option value="">Not at a shop ({roster.venue ?? 'venue'})</option>
                {(shops.data ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <span className="hint">Hours worked at a shop count towards that shop's requirements.</span>
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="shift-notes">
              Notes <span className="muted">(optional)</span>
            </label>
            <textarea
              id="shift-notes"
              className="textarea"
              rows={2}
              maxLength={500}
              disabled={!canManage}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g. Set up from 8:30am"
            />
          </div>
          {shift?.assignee ? null : (
            <label className="check">
              <input
                type="checkbox"
                disabled={!canManage}
                checked={open}
                onChange={(e) => setOpen(e.target.checked)}
              />
              <span>
                Open for claiming
                <span className="hint" style={{ display: 'block' }}>
                  While nobody is on it, vendors who can claim from this roster see it in Open shifts once
                  published.
                </span>
              </span>
            </label>
          )}
          {error ? (
            <p className="error" role="alert">
              {error}
            </p>
          ) : null}
        </form>

        {shift ? (
          <Assignment shift={shift} canManage={canManage} onChanged={(s) => adopt(s, s.date)} />
        ) : (
          <div className="callout">
            <CircleCheck aria-hidden />
            <span>
              Add the shift first, then pick who is on it from people ranked by availability and hours.
            </span>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function Assignment({
  shift,
  canManage,
  onChanged,
}: {
  shift: ShiftDto;
  canManage: boolean;
  onChanged: (s: ShiftDto) => void;
}) {
  const me = useMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [reopen, setReopen] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{
    candidate: CandidateDto;
    message: string;
    canOverride: boolean;
  } | null>(null);
  const shopId = shift.shop?.id ?? null;
  const canOverride = can(me, 'roster.assign_override', shopId);
  const lockedPublished = shift.status === 'published' && !!shift.assignee && !canOverride;

  const candidates = useQuery({
    queryKey: rosterKeys.candidates(shift.id),
    queryFn: () => api.shifts.candidates(shift.id),
    enabled: canManage,
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when a different shift opens
  useEffect(() => {
    setConflict(null);
    setError(null);
    setQuery('');
  }, [shift.id]);

  const refresh = async (next: ShiftDto) => {
    onChanged(next);
    await queryClient.invalidateQueries({ queryKey: rosterKeys.all });
  };

  async function assign(c: CandidateDto, override = false) {
    setBusy(c.user.id);
    setError(null);
    try {
      const next = await api.shifts.assign(shift.id, { userId: c.user.id, override });
      setConflict(null);
      await refresh(next);
      toast(
        next.status === 'published'
          ? `${c.user.name} is on and has been notified`
          : `${c.user.name} is on this draft shift`,
      );
    } catch (err) {
      if (err instanceof ApiError && err.body.error === 'availability_conflict') {
        const details = err.body.details as { canOverride?: boolean } | undefined;
        setConflict({ candidate: c, message: err.body.message, canOverride: !!details?.canOverride });
      } else {
        setError(errorMessage(err, 'Could not put them on this shift.'));
      }
    } finally {
      setBusy(null);
    }
  }

  async function unassign() {
    setBusy('unassign');
    setError(null);
    try {
      const next = await api.shifts.unassign(shift.id, reopen);
      await refresh(next);
      toast(reopen ? 'Removed and opened for claiming' : 'Removed from the shift');
    } catch (err) {
      setError(errorMessage(err, 'Could not take them off the shift.'));
    } finally {
      setBusy(null);
    }
  }

  const q = query.trim().toLowerCase();
  const list = (candidates.data ?? []).filter(
    (c) =>
      c.user.id !== shift.assignee?.user.id &&
      (!q || `${c.user.name} ${c.businesses.map((b) => b.name).join(' ')}`.toLowerCase().includes(q)),
  );

  return (
    <div className="stack" style={{ '--gap': '0.75rem' } as React.CSSProperties}>
      <h3>Who's on</h3>
      {shift.assignee ? (
        <div className="card assignee-card">
          <div className="row">
            <Avatar name={shift.assignee.user.name} />
            <div className="grow" style={{ minWidth: 0 }}>
              <strong style={{ display: 'block' }}>{shift.assignee.user.name}</strong>
              <span className="small muted">
                {shift.assignee.business?.name ?? 'No business'} ·{' '}
                {ASSIGNMENT_SOURCE_LABELS[shift.assignee.source]}
              </span>
            </div>
            {shift.status === 'published' ? (
              shift.assignee.acknowledgedAt ? (
                <span className="pill pill-leaf">
                  <CircleCheck aria-hidden /> Acknowledged {relative(shift.assignee.acknowledgedAt)}
                </span>
              ) : (
                <span className="pill pill-lemon">Not acknowledged yet</span>
              )
            ) : null}
          </div>
          {shift.warnings?.map((w) => (
            <p key={w.kind} className="small" style={{ color: 'var(--danger)' }}>
              <TriangleAlert aria-hidden style={{ width: '0.9rem', verticalAlign: '-0.15rem' }} /> {w.message}
            </p>
          ))}
          {canManage ? (
            <div className="row wrap spread">
              <label className="check" style={{ padding: 0 }}>
                <input type="checkbox" checked={reopen} onChange={(e) => setReopen(e.target.checked)} />
                <span>Open it for claiming</span>
              </label>
              <Button
                size="sm"
                icon={<UserMinus />}
                busy={busy === 'unassign'}
                disabled={lockedPublished}
                title={lockedPublished ? 'Needs Override allocations on a published shift' : undefined}
                onClick={() => void unassign()}
              >
                Take off shift
              </Button>
            </div>
          ) : null}
          {lockedPublished ? (
            <p className="hint">
              This shift is published. Changing who is on it needs the Override allocations permission, or the
              vendor can arrange a swap.
            </p>
          ) : null}
          <CreditHours shift={shift} onChanged={(s) => void refresh(s)} />
        </div>
      ) : (
        <p className="muted">
          {shift.open ? 'Nobody yet. Vendors can claim it once published.' : 'Nobody yet.'}
        </p>
      )}

      {conflict ? (
        <div className="callout" role="alert">
          <TriangleAlert aria-hidden />
          <div className="stack" style={{ '--gap': '0.5rem' } as React.CSSProperties}>
            <span>{conflict.message}</span>
            {conflict.canOverride ? (
              <div className="row wrap">
                <Button
                  size="sm"
                  variant="primary"
                  busy={busy === conflict.candidate.user.id}
                  onClick={() => void assign(conflict.candidate, true)}
                >
                  Assign anyway
                </Button>
                <Button size="sm" onClick={() => setConflict(null)}>
                  Choose someone else
                </Button>
              </div>
            ) : (
              <span className="small">
                Only an admin with Override allocations can roster them outside their availability.
              </span>
            )}
          </div>
        </div>
      ) : null}
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}

      {canManage && !lockedPublished ? (
        <>
          <div className="row spread">
            <h3>{shift.assignee ? 'Swap to someone else' : 'Suggested people'}</h3>
            <div className="input-icon" style={{ width: '14rem' }}>
              <Search aria-hidden />
              <label htmlFor="candidate-search" className="visually-hidden">
                Search people
              </label>
              <input
                id="candidate-search"
                className="input"
                placeholder="Search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          </div>
          {candidates.isPending ? (
            <Spinner />
          ) : (
            <ul className="list candidates">
              {list.slice(0, q ? 50 : 12).map((c) => (
                <li key={c.user.id}>
                  <CandidateRow
                    c={c}
                    busy={busy === c.user.id}
                    onAssign={() => void assign(c)}
                    disabled={!!busy}
                  />
                </li>
              ))}
              {list.length === 0 ? <li className="muted small">No one matches.</li> : null}
            </ul>
          )}
        </>
      ) : null}
    </div>
  );
}

function CandidateRow({
  c,
  busy,
  disabled,
  onAssign,
}: {
  c: CandidateDto;
  busy: boolean;
  disabled: boolean;
  onAssign: () => void;
}) {
  const blocked = !!c.clash;
  return (
    <div className={blocked ? 'list-row candidate blocked' : 'list-row candidate'}>
      <Avatar name={c.user.name} size={2.25} />
      <div className="grow" style={{ minWidth: 0 }}>
        <strong className="truncate" style={{ display: 'block' }}>
          {c.user.name}
        </strong>
        <span className="small muted truncate" style={{ display: 'block' }}>
          {c.businesses.map((b) => b.name).join(', ') || 'No business'}
          {c.hours?.requiredMinutes
            ? ` · ${hoursLabel(c.hours.allocatedMinutes)} of ${hoursLabel(c.hours.requiredMinutes)} this block`
            : ''}
        </span>
        <span
          className="row wrap"
          style={{ '--gap': '0.25rem', marginTop: '0.25rem' } as React.CSSProperties}
        >
          {c.clash ? (
            <span className="tag danger">
              On {c.clash.roster} {timeRangeLabel(c.clash.start, c.clash.end)}
            </span>
          ) : c.availabilityMissing ? (
            <span className="tag">No availability entered</span>
          ) : (
            <span
              className={c.fit === 'available' ? 'tag leaf' : 'tag danger'}
              title={c.fitNote ?? undefined}
            >
              {FIT_LABEL[c.fit]}
              {c.fit !== 'available' && c.fitNote ? `: ${c.fitNote}` : ''}
            </span>
          )}
          {c.rules.length ? (
            <span className="tag danger">
              Breaks their rule{c.rules.length === 1 ? '' : 's'}: {c.rules.join('; ')}
            </span>
          ) : null}
          {!c.hasAccess ? <span className="tag">Doesn't trade here</span> : null}
        </span>
      </div>
      <Button size="sm" busy={busy} disabled={blocked || disabled} onClick={onAssign}>
        {blocked ? 'Busy' : 'Assign'}
      </Button>
    </div>
  );
}

function CreditHours({ shift, onChanged }: { shift: ShiftDto; onChanged: (s: ShiftDto) => void }) {
  const me = useMe();
  const shops = useShops();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [shopId, setShopId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const a = shift.assignee;
  if (!a || !shift.shop) return null;
  const worked = shift.shop;
  const credited = a.creditedShop;
  const elsewhere = !!credited && credited.id !== worked.id;
  if (!can(me, 'hours.manage', worked.id)) {
    return elsewhere ? (
      <p className="small muted">
        Hours count towards {credited?.name}: {a.creditNote}
      </p>
    ) : null;
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!a) return;
    setBusy(true);
    setError(null);
    try {
      const next = await api.hours.credit(a.assignmentId, {
        creditedShopId: shopId === worked.id ? null : shopId,
        note,
      });
      onChanged(next);
      setEditing(false);
      toast('Hours credit updated');
    } catch (err) {
      setError(errorMessage(err, 'Could not change where the hours count.'));
    } finally {
      setBusy(false);
    }
  }

  if (!editing) {
    return (
      <div className="row wrap spread">
        <span className="small muted">
          Hours count towards <strong>{credited?.name ?? worked.name}</strong>
          {elsewhere && a.creditNote ? ` (${a.creditNote})` : ''}
        </span>
        <button
          type="button"
          className="link-button small"
          onClick={() => {
            setShopId(credited?.id ?? worked.id);
            setNote('');
            setError(null);
            setEditing(true);
          }}
        >
          Change
        </button>
      </div>
    );
  }

  return (
    <form className="stack credit-form" style={{ '--gap': '0.5rem' } as React.CSSProperties} onSubmit={save}>
      <div className="form-grid">
        <div className="field">
          <label htmlFor="credit-shop">Count the hours towards</label>
          <select
            id="credit-shop"
            className="select"
            value={shopId}
            onChange={(e) => setShopId(e.target.value)}
          >
            {(shops.data ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
                {s.id === worked.id ? ' (where it is worked)' : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="field" style={{ gridColumn: 'span 2' }}>
          <label htmlFor="credit-note">Reason</label>
          <input
            id="credit-note"
            className="input"
            required
            maxLength={300}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. Covering a Blackwood obligation"
          />
        </div>
      </div>
      {error ? (
        <p className="error" role="alert">
          <CircleAlert aria-hidden style={{ width: '0.9rem', verticalAlign: '-0.15rem' }} /> {error}
        </p>
      ) : null}
      <div className="row">
        <Button size="sm" type="submit" variant="primary" busy={busy}>
          Save
        </Button>
        <Button size="sm" onClick={() => setEditing(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
