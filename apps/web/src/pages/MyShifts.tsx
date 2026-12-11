import {
  ASSIGNMENT_SOURCE_LABELS,
  type AvailabilityDto,
  type AvailabilityMode,
  type AvailabilityRequest,
  addDays,
  type CoverRequestDto,
  coworkersWords,
  dayLabel,
  describeCover,
  hoursLabel,
  longDayLabel,
  type OpenShiftDto,
  type ShiftDto,
  timeRangeLabel,
  WEEKDAY_NAMES,
  WEEKDAYS,
  type Weekday,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarCheck,
  CalendarClock,
  CalendarDays,
  CircleCheck,
  Clock,
  Hand,
  LifeBuoy,
  MapPin,
  Plus,
  StickyNote,
  Trash,
  TriangleAlert,
  Users,
} from 'lucide-react';
import { type FormEvent, useEffect, useId, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Button, EmptyState, FormError, IconButton, PageHeader, Spinner, useToast } from '../components/ui';
import { api } from '../lib/api';
import { plural } from '../lib/format';
import { availabilityRequestKey, byDate, errorMessage, myShiftKeys, percent, today } from '../lib/rostering';
import { CalendarLinkButton } from './CalendarLink';
import { CoverDialog, CoverRequestsTab, useCover } from './Cover';

type Tab = 'upcoming' | 'open' | 'cover' | 'availability' | 'hours';
const TABS: [Tab, string][] = [
  ['upcoming', 'My shifts'],
  ['open', 'Open shifts'],
  ['cover', 'Cover'],
  ['availability', 'Availability'],
  ['hours', 'Hours'],
];

export function MyShiftsPage() {
  const [params, setParams] = useSearchParams();
  const tabParam = params.get('tab') as Tab | null;
  const tab: Tab = TABS.some(([k]) => k === tabParam) ? (tabParam as Tab) : 'upcoming';
  const open = useQuery({ queryKey: myShiftKeys.open(), queryFn: api.myShifts.open });
  const availability = useQuery({ queryKey: myShiftKeys.availability(), queryFn: api.availability.mine });
  const cover = useCover();

  return (
    <div className="page">
      <PageHeader
        eyebrow="Workspace"
        title="My shifts"
        description="Every shift you're on, across all shops and rosters. Acknowledge new ones, pick up open shifts and keep your availability current."
        actions={<CalendarLinkButton />}
      />
      {availability.data && !availability.data.updatedAt && tab !== 'availability' ? (
        <div className="callout">
          <CalendarClock aria-hidden />
          <span>
            Let us know when you can work so you're rostered at times that suit you.{' '}
            <button type="button" className="link-button" onClick={() => setParams({ tab: 'availability' })}>
              Add your availability
            </button>
          </span>
        </div>
      ) : null}
      <div className="segmented" role="tablist" aria-label="Section">
        {TABS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setParams(key === 'upcoming' ? {} : { tab: key }, { replace: true })}
          >
            {label}
            {key === 'open' && open.data?.length ? <span className="count">{open.data.length}</span> : null}
            {key === 'cover' && cover.data?.forMe.length ? (
              <span className="count">{cover.data.forMe.length}</span>
            ) : null}
          </button>
        ))}
      </div>
      {tab === 'upcoming' ? (
        <UpcomingTab />
      ) : tab === 'open' ? (
        <OpenTab shifts={open.data} loading={open.isPending} />
      ) : tab === 'cover' ? (
        <CoverRequestsTab />
      ) : tab === 'availability' ? (
        availability.data ? (
          <div className="stack" style={{ '--gap': '1.5rem' } as React.CSSProperties}>
            <AvailabilityEditor initial={availability.data} />
            <LimitsCard />
          </div>
        ) : (
          <Spinner />
        )
      ) : (
        <HoursTab />
      )}
    </div>
  );
}

// ─── Upcoming ────────────────────────────────────────────────────────────────

function UpcomingTab() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [showPast, setShowPast] = useState(false);
  const from = addDays(today(), showPast ? -14 : 0);
  const to = addDays(today(), 76);
  const shifts = useQuery({
    queryKey: myShiftKeys.list(from, to),
    queryFn: () => api.myShifts.list({ from, to }),
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [coverFor, setCoverFor] = useState<ShiftDto | null>(null);
  const cover = useCover();
  const openCover = new Map(
    (cover.data?.mine ?? [])
      .filter((r) => r.status === 'pending' || r.status === 'escalated')
      .map((r) => [r.shift.id, r]),
  );

  const list = shifts.data ?? [];
  const now = Date.now();
  const unacknowledged = list.filter(
    (s) => !s.assignee?.acknowledgedAt && new Date(s.endsAt).getTime() > now,
  );
  const grouped = useMemo(() => byDate(list), [list]);
  const upcomingMinutes = list
    .filter((s) => new Date(s.startsAt).getTime() > now)
    .reduce((sum, s) => sum + s.minutes, 0);

  async function acknowledge(ids: string[]) {
    setBusy(ids.length === 1 ? (ids[0] ?? null) : 'all');
    try {
      await api.myShifts.acknowledge(ids);
      await queryClient.invalidateQueries({ queryKey: myShiftKeys.all });
      toast(ids.length === 1 ? 'Shift acknowledged' : `${plural(ids.length, 'shift')} acknowledged`);
    } catch (err) {
      toast(errorMessage(err, 'Could not acknowledge.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  if (shifts.isPending) return <Spinner />;

  return (
    <section className="stack" aria-label="My shifts">
      <div className="row wrap spread">
        <div className="row wrap" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
          <span className="pill">
            <Clock aria-hidden /> {hoursLabel(upcomingMinutes)} coming up
          </span>
          {unacknowledged.length ? (
            <span className="pill pill-lemon">{unacknowledged.length} to acknowledge</span>
          ) : null}
        </div>
        <div className="row wrap">
          <label className="check" style={{ padding: '0.25rem' }}>
            <input type="checkbox" checked={showPast} onChange={(e) => setShowPast(e.target.checked)} />
            <span>Show the last fortnight</span>
          </label>
          {unacknowledged.length > 1 ? (
            <Button
              variant="primary"
              icon={<CalendarCheck />}
              busy={busy === 'all'}
              onClick={() => void acknowledge(unacknowledged.map((s) => s.id))}
            >
              Acknowledge all
            </Button>
          ) : null}
        </div>
      </div>

      {list.length === 0 ? (
        <div className="card">
          <EmptyState icon={<CalendarDays />} title="No shifts yet">
            <p>
              When a roster with you on it is published, your shifts show up here and you'll get a
              notification.
            </p>
          </EmptyState>
        </div>
      ) : (
        [...grouped.entries()].map(([date, day]) => (
          <section key={date} className="stack" style={{ '--gap': '0.5rem' } as React.CSSProperties}>
            <h2 className="day-heading">
              {date === today() ? 'Today' : date === addDays(today(), 1) ? 'Tomorrow' : longDayLabel(date)}
            </h2>
            {day.map((s) => (
              <MyShiftCard
                key={s.id}
                shift={s}
                busy={busy === s.id}
                cover={openCover.get(s.id) ?? null}
                onAcknowledge={() => void acknowledge([s.id])}
                onCantWork={() => setCoverFor(s)}
              />
            ))}
          </section>
        ))
      )}
      <CoverDialog shift={coverFor} onClose={() => setCoverFor(null)} />
    </section>
  );
}

function MyShiftCard({
  shift,
  busy,
  cover,
  onAcknowledge,
  onCantWork,
}: {
  shift: ShiftDto;
  busy: boolean;
  cover: CoverRequestDto | null;
  onAcknowledge: () => void;
  onCantWork: () => void;
}) {
  const past = new Date(shift.endsAt).getTime() < Date.now();
  const started = new Date(shift.startsAt).getTime() <= Date.now();
  const needsAck = !past && !shift.assignee?.acknowledgedAt;
  return (
    <article className={needsAck ? 'card my-shift needs-ack' : past ? 'card my-shift past' : 'card my-shift'}>
      <div className="my-shift-time">
        <strong>{timeRangeLabel(shift.start, shift.end)}</strong>
        <span className="small muted">{hoursLabel(shift.minutes)}</span>
      </div>
      <div className="grow stack" style={{ '--gap': '0.2rem', minWidth: 0 } as React.CSSProperties}>
        <strong>
          {shift.roster.name}
          {shift.shop && shift.shop.name !== shift.roster.name ? ` · ${shift.shop.name}` : ''}
        </strong>
        <span className="small muted">
          <MapPin aria-hidden style={{ width: '0.85rem', verticalAlign: '-0.1rem' }} />{' '}
          {[
            shift.shop?.name ?? 'Venue to be confirmed',
            shift.assignee?.business ? `for ${shift.assignee.business.name}` : null,
            shift.assignee && shift.assignee.source !== 'allocated'
              ? ASSIGNMENT_SOURCE_LABELS[shift.assignee.source]
              : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {shift.notes ? (
          <span className="small">
            <StickyNote aria-hidden style={{ width: '0.85rem', verticalAlign: '-0.1rem' }} /> {shift.notes}
          </span>
        ) : null}
        {coworkersWords(shift.coworkers) ? (
          <span className="small muted">
            <Users aria-hidden style={{ width: '0.85rem', verticalAlign: '-0.1rem' }} />{' '}
            {coworkersWords(shift.coworkers)}
          </span>
        ) : null}
        {shift.assignee?.creditedShop && shift.assignee.creditedShop.id !== shift.shop?.id ? (
          <span className="small muted">Hours count towards {shift.assignee.creditedShop.name}</span>
        ) : null}
        {cover ? (
          <span className="small">
            <LifeBuoy aria-hidden style={{ width: '0.85rem', verticalAlign: '-0.1rem' }} />{' '}
            {describeCover(cover, 'requester')}{' '}
            {cover.status === 'escalated' || cover.option === 'lfc'
              ? 'The admins have it.'
              : 'Waiting for an answer.'}
          </span>
        ) : null}
      </div>
      {!started && !cover ? (
        <Button variant="ghost" size="sm" onClick={onCantWork}>
          Can't work it?
        </Button>
      ) : null}
      {past ? (
        <span className="pill">Done</span>
      ) : needsAck ? (
        <Button variant="primary" size="sm" icon={<CircleCheck />} busy={busy} onClick={onAcknowledge}>
          Acknowledge
        </Button>
      ) : (
        <span className="pill pill-leaf">
          <CircleCheck aria-hidden /> Acknowledged
        </span>
      )}
    </article>
  );
}

// ─── Open shifts ─────────────────────────────────────────────────────────────

function OpenTab({ shifts, loading }: { shifts: OpenShiftDto[] | undefined; loading: boolean }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  async function claim(s: OpenShiftDto) {
    setBusy(s.id);
    try {
      await api.shifts.claim(s.id);
      await queryClient.invalidateQueries({ queryKey: myShiftKeys.all });
      toast(`You're on ${dayLabel(s.date)}, ${timeRangeLabel(s.start, s.end)}`);
    } catch (err) {
      toast(errorMessage(err, 'Could not claim that shift.'), 'error');
      await queryClient.invalidateQueries({ queryKey: myShiftKeys.open() });
    } finally {
      setBusy(null);
    }
  }

  if (loading) return <Spinner />;
  if (!shifts?.length) {
    return (
      <div className="card">
        <EmptyState icon={<Hand />} title="No open shifts right now">
          <p>When a shift on a roster you can work needs someone, it appears here for you to claim.</p>
        </EmptyState>
      </div>
    );
  }
  return (
    <section className="stack" aria-label="Open shifts">
      <p className="muted">First in gets the shift. Claiming it puts you on straight away.</p>
      {shifts.map((s) => (
        <article key={s.id} className="card my-shift">
          <div className="my-shift-time">
            <strong>{dayLabel(s.date)}</strong>
            <span className="small">{timeRangeLabel(s.start, s.end)}</span>
          </div>
          <div className="grow stack" style={{ '--gap': '0.2rem', minWidth: 0 } as React.CSSProperties}>
            <strong>
              {s.roster.name}
              {s.shop && s.shop.name !== s.roster.name ? ` · ${s.shop.name}` : ''}
            </strong>
            {s.notes ? <span className="small">{s.notes}</span> : null}
            <span className="row wrap" style={{ '--gap': '0.25rem' } as React.CSSProperties}>
              {s.clash ? (
                <span className="tag danger">You're already on at this time</span>
              ) : s.rules.length ? (
                <span className="tag danger">
                  <TriangleAlert aria-hidden /> Goes against a limit set for you: {s.rules.join('; ')}
                </span>
              ) : s.fit === 'available' ? (
                <span className="tag leaf">Fits your availability</span>
              ) : (
                <span className="tag danger">
                  <TriangleAlert aria-hidden /> {s.fitNote ?? 'Outside your availability'}
                </span>
              )}
              <span className="tag">{hoursLabel(s.minutes)}</span>
            </span>
          </div>
          <Button
            variant="primary"
            size="sm"
            icon={<Hand />}
            busy={busy === s.id}
            disabled={s.clash || s.rules.length > 0 || !!busy}
            onClick={() => void claim(s)}
          >
            Claim
          </Button>
        </article>
      ))}
    </section>
  );
}

// ─── Hours ───────────────────────────────────────────────────────────────────

function HoursTab() {
  const hours = useQuery({ queryKey: myShiftKeys.hours(), queryFn: api.myShifts.hours });
  if (hours.isPending) return <Spinner />;
  if (!hours.data?.length) {
    return (
      <div className="card">
        <EmptyState icon={<Clock />} title="No hours to show yet">
          <p>Your required and rostered hours appear here once a block is set up at your shops.</p>
        </EmptyState>
      </div>
    );
  }
  return (
    <section className="grid" style={{ '--min': '19rem' } as React.CSSProperties} aria-label="Hours">
      {hours.data.map((h) => {
        const done = percent(h.completedMinutes, h.requiredMinutes);
        const ahead = percent(h.completedMinutes + h.allocatedMinutes, h.requiredMinutes) - done;
        const remaining = h.requiredMinutes
          ? Math.max(0, h.requiredMinutes - h.completedMinutes - h.allocatedMinutes)
          : 0;
        return (
          <article
            key={`${h.business.id}:${h.shop.id}`}
            className="card stack"
            style={{ '--gap': '0.6rem' } as React.CSSProperties}
          >
            <div>
              <h2 style={{ fontSize: '1.1rem' }}>{h.shop.name}</h2>
              <span className="small muted">
                {h.business.name} · {h.block.name}, {dayLabel(h.block.startsOn)} – {dayLabel(h.block.endsOn)}
              </span>
            </div>
            {h.requiredMinutes ? (
              <>
                <div
                  className="progress large"
                  role="img"
                  aria-label={`${done}% completed, ${done + ahead}% including rostered shifts`}
                >
                  <span className="done" style={{ width: `${done}%` }} />
                  <span className="ahead" style={{ width: `${ahead}%` }} />
                </div>
                <dl className="details compact">
                  <dt>Required</dt>
                  <dd>{hoursLabel(h.requiredMinutes)}</dd>
                  <dt>Worked</dt>
                  <dd>{hoursLabel(h.completedMinutes)}</dd>
                  <dt>Rostered ahead</dt>
                  <dd>{hoursLabel(h.allocatedMinutes)}</dd>
                  <dt>Still to roster</dt>
                  <dd>
                    {remaining ? (
                      hoursLabel(remaining)
                    ) : (
                      <span style={{ color: 'var(--leaf)' }}>All covered</span>
                    )}
                  </dd>
                </dl>
              </>
            ) : (
              <p className="small muted">
                Required hours haven't been set for this block yet. {hoursLabel(h.completedMinutes)} worked so
                far.
              </p>
            )}
          </article>
        );
      })}
    </section>
  );
}

// ─── Availability ────────────────────────────────────────────────────────────

type Window = { mode: AvailabilityMode; start: string; end: string };
type ExceptionDraft = Window & { date: string; note: string };

const MODE_LABEL: Record<AvailabilityMode, string> = {
  any: 'Any time',
  between: 'Between',
  none: 'Not available',
};

function ModePicker({
  label,
  value,
  onChange,
}: {
  label: string;
  value: AvailabilityMode;
  onChange: (m: AvailabilityMode) => void;
}) {
  return (
    <fieldset className="segmented" aria-label={label}>
      {(['any', 'between', 'none'] as AvailabilityMode[]).map((m) => (
        <button key={m} type="button" aria-pressed={value === m} onClick={() => onChange(m)}>
          {MODE_LABEL[m]}
        </button>
      ))}
    </fieldset>
  );
}

function WindowInputs({ id, w, onChange }: { id: string; w: Window; onChange: (w: Window) => void }) {
  if (w.mode !== 'between') return null;
  return (
    <span className="row" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
      <label htmlFor={`${id}-start`} className="visually-hidden">
        From
      </label>
      <input
        id={`${id}-start`}
        className="input"
        type="time"
        step={900}
        required
        value={w.start}
        onChange={(e) => onChange({ ...w, start: e.target.value })}
        style={{ width: '8.5rem' }}
      />
      <span className="muted">to</span>
      <label htmlFor={`${id}-end`} className="visually-hidden">
        Until
      </label>
      <input
        id={`${id}-end`}
        className="input"
        type="time"
        step={900}
        required
        value={w.end}
        onChange={(e) => onChange({ ...w, end: e.target.value })}
        style={{ width: '8.5rem' }}
      />
    </span>
  );
}

/**
 * The person's usual week plus one-off dates. Saved as a whole: weekdays left on "Any time"
 * aren't stored, and dates replace any upcoming ones.
 */
export function AvailabilityEditor({ initial, onSaved }: { initial: AvailabilityDto; onSaved?: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [weekly, setWeekly] = useState<Record<Weekday, Window>>(() => toWeekly(initial));
  const [exceptions, setExceptions] = useState<ExceptionDraft[]>(() => toExceptions(initial));
  const [note, setNote] = useState(initial.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asked = useQuery({ queryKey: availabilityRequestKey, queryFn: api.availabilityRequests.mine });

  useEffect(() => {
    setWeekly(toWeekly(initial));
    setExceptions(toExceptions(initial));
    setNote(initial.note ?? '');
  }, [initial]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const body: AvailabilityRequest = {
      weekly: WEEKDAYS.filter((d) => weekly[d].mode !== 'any').map((d) => ({
        weekday: d,
        mode: weekly[d].mode,
        start: weekly[d].mode === 'between' ? weekly[d].start : null,
        end: weekly[d].mode === 'between' ? weekly[d].end : null,
      })),
      exceptions: exceptions
        .filter((x) => x.date)
        .map((x) => ({
          date: x.date,
          mode: x.mode,
          start: x.mode === 'between' ? x.start : null,
          end: x.mode === 'between' ? x.end : null,
          note: x.note || null,
        })),
      note: note || null,
    };
    try {
      const saved = await api.availability.save(body);
      queryClient.setQueryData(myShiftKeys.availability(), saved);
      await queryClient.invalidateQueries({ queryKey: myShiftKeys.open() });
      await queryClient.invalidateQueries({ queryKey: availabilityRequestKey });
      toast(asked.data?.length ? "Availability saved, and they know you've checked" : 'Availability saved');
      onSaved?.();
    } catch (err) {
      setError(errorMessage(err, 'Could not save your availability.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={save} aria-label="Availability">
      {asked.data?.length ? (
        <div className="callout">
          <CalendarCheck aria-hidden />
          <span>
            {asked.data
              .map((r) => `${r.shop.name} asked you to check this by ${dayLabel(r.dueOn)}`)
              .join('; ')}
            . Saving it, even if nothing's changed, lets them know you've checked.
            {asked.data.map((r) => (r.note ? <em key={r.id}> “{r.note}”</em> : null))}
          </span>
        </div>
      ) : null}
      <section className="card stack" aria-labelledby="usual-week">
        <div>
          <h2 id="usual-week">Your usual week</h2>
          <p className="small muted">
            Admins see this when rostering and get a warning if they put you on outside it.
            {initial.updatedAt ? ` Last updated ${dayLabel(initial.updatedAt.slice(0, 10))}.` : ''}
          </p>
        </div>
        <ul className="list availability-list">
          {WEEKDAYS.map((d) => (
            <li key={d}>
              <span className="day-name">{WEEKDAY_NAMES[d - 1]}</span>
              <ModePicker
                label={`${WEEKDAY_NAMES[d - 1]} availability`}
                value={weekly[d].mode}
                onChange={(mode) => setWeekly({ ...weekly, [d]: { ...weekly[d], mode } })}
              />
              <WindowInputs
                id={`day-${d}`}
                w={weekly[d]}
                onChange={(w) => setWeekly({ ...weekly, [d]: w })}
              />
            </li>
          ))}
        </ul>
      </section>

      <section className="card stack" aria-labelledby="dates">
        <div className="card-header" style={{ marginBottom: 0 }}>
          <div>
            <h2 id="dates">Particular dates</h2>
            <p className="small muted">
              Holidays, appointments or a day you can do extra. These override your usual week.
            </p>
          </div>
          <Button
            size="sm"
            icon={<Plus />}
            onClick={() =>
              setExceptions([
                ...exceptions,
                { date: addDays(today(), 7), mode: 'none', start: '09:00', end: '13:00', note: '' },
              ])
            }
          >
            Add date
          </Button>
        </div>
        {exceptions.length ? (
          <ul className="list availability-list">
            {exceptions.map((x, i) => {
              const set = (patch: Partial<ExceptionDraft>) =>
                setExceptions(exceptions.map((e, j) => (j === i ? { ...e, ...patch } : e)));
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place and have no id yet
                <li key={i}>
                  <span>
                    <label htmlFor={`ex-${i}-date`} className="visually-hidden">
                      Date
                    </label>
                    <input
                      id={`ex-${i}-date`}
                      className="input"
                      type="date"
                      required
                      min={today()}
                      value={x.date}
                      onChange={(e) => set({ date: e.target.value })}
                      style={{ width: '10.5rem' }}
                    />
                  </span>
                  <ModePicker
                    label="Availability on this date"
                    value={x.mode}
                    onChange={(mode) => set({ mode })}
                  />
                  <WindowInputs id={`ex-${i}`} w={x} onChange={(w) => set(w)} />
                  <span className="row grow" style={{ '--gap': '0.35rem' } as React.CSSProperties}>
                    <label htmlFor={`ex-${i}-note`} className="visually-hidden">
                      Reason
                    </label>
                    <input
                      id={`ex-${i}-note`}
                      className="input grow"
                      maxLength={200}
                      placeholder="Reason (optional)"
                      value={x.note}
                      onChange={(e) => set({ note: e.target.value })}
                    />
                    <IconButton
                      label="Remove date"
                      size="sm"
                      onClick={() => setExceptions(exceptions.filter((_, j) => j !== i))}
                    >
                      <Trash />
                    </IconButton>
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="small muted">No dates added.</p>
        )}
      </section>

      <section className="card stack" aria-labelledby="availability-note">
        <div className="field">
          <label htmlFor="availability-note-input" id="availability-note">
            Anything else admins should know? <span className="muted">(optional)</span>
          </label>
          <textarea
            id="availability-note-input"
            className="textarea"
            rows={2}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="e.g. Happy to do extra weekends during school holidays"
          />
        </div>
      </section>

      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="row">
        <Button type="submit" variant="primary" busy={busy}>
          Save availability
        </Button>
      </div>
    </form>
  );
}

function toWeekly(a: AvailabilityDto): Record<Weekday, Window> {
  return Object.fromEntries(
    WEEKDAYS.map((d) => {
      const w = a.weekly.find((x) => x.weekday === d);
      return [d, { mode: w?.mode ?? 'any', start: w?.start ?? '09:00', end: w?.end ?? '13:00' }];
    }),
  ) as Record<Weekday, Window>;
}

function toExceptions(a: AvailabilityDto): ExceptionDraft[] {
  return a.exceptions
    .filter((x) => x.date >= today())
    .map((x) => ({
      date: x.date,
      mode: x.mode,
      start: x.start ?? '09:00',
      end: x.end ?? '13:00',
      note: x.note ?? '',
    }));
}

/** Half hours up to 12, then whole hours: the choices for a length of time. */
const hourChoices = (most: number) => {
  const out: number[] = [];
  for (let m = 60; m <= most; m += m < 12 * 60 ? 30 : 60) out.push(m);
  return out;
};

/**
 * Their own limits: the longest shift they can do and the most hours a week, which the roster never
 * goes past, and the hours they'd like, which drafts aim for once their business's hours are shared.
 */
function LimitsCard() {
  const id = useId();
  const toast = useToast();
  const queryClient = useQueryClient();
  const limits = useQuery({ queryKey: ['my-limits'], queryFn: api.availability.limits });
  const [shift, setShift] = useState('');
  const [weekly, setWeekly] = useState('');
  const [prefer, setPrefer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!limits.data) return;
    setShift(limits.data.maxShiftMinutes ? String(limits.data.maxShiftMinutes) : '');
    setWeekly(limits.data.maxWeeklyMinutes ? String(limits.data.maxWeeklyMinutes) : '');
    setPrefer(limits.data.preferredWeeklyMinutes ? String(limits.data.preferredWeeklyMinutes) : '');
  }, [limits.data]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const saved = await api.availability.saveLimits({
        maxShiftMinutes: shift ? Number(shift) : null,
        maxWeeklyMinutes: weekly ? Number(weekly) : null,
        preferredWeeklyMinutes: prefer ? Number(prefer) : null,
      });
      queryClient.setQueryData(['my-limits'], saved);
      toast('Saved. Rosters will keep to it.');
    } catch (err) {
      setError(errorMessage(err, 'Could not save your limits.'));
    } finally {
      setBusy(false);
    }
  }

  if (!limits.data) return limits.isPending ? <Spinner /> : null;
  return (
    <form className="card stack" onSubmit={save} aria-labelledby={`${id}-title`}>
      <div>
        <h2 id={`${id}-title`}>Your limits</h2>
        <p className="small muted">For everyone who rosters you, at every shop. Lemon Fizz can see these.</p>
      </div>
      <div className="row wrap" style={{ alignItems: 'flex-end' }}>
        <div className="field">
          <label htmlFor={`${id}-shift`}>Longest shift I can do</label>
          <select
            id={`${id}-shift`}
            className="select"
            value={shift}
            onChange={(e) => setShift(e.target.value)}
          >
            <option value="">No limit</option>
            {hourChoices(12 * 60).map((m) => (
              <option key={m} value={m}>
                {hoursLabel(m)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-weekly`}>Most hours a week</label>
          <select
            id={`${id}-weekly`}
            className="select"
            value={weekly}
            onChange={(e) => setWeekly(e.target.value)}
          >
            <option value="">No limit</option>
            {hourChoices(40 * 60).map((m) => (
              <option key={m} value={m}>
                {hoursLabel(m)}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={`${id}-prefer`}>Hours I'd like a week</label>
          <select
            id={`${id}-prefer`}
            className="select"
            value={prefer}
            onChange={(e) => setPrefer(e.target.value)}
          >
            <option value="">No preference</option>
            {hourChoices(40 * 60).map((m) => (
              <option key={m} value={m}>
                {hoursLabel(m)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <p className="hint">
        You're never rostered past the first two. The hours you'd like are what drafts aim for when your
        business's hours are shared out; your business's required hours come first.
      </p>
      {limits.data.fromLemonFizz.length ? (
        <div className="small">
          Lemon Fizz has also set: {limits.data.fromLemonFizz.join('; ')}. The stricter of each applies.
        </div>
      ) : null}
      <FormError message={error} />
      <div className="row">
        <Button type="submit" variant="primary" busy={busy}>
          Save my limits
        </Button>
      </div>
    </form>
  );
}
