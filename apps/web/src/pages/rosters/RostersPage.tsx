import {
  addDays,
  DATE_RE,
  type DraftProgressDto,
  dayLabel,
  hoursLabel,
  type OpeningHoursDto,
  type RosterDto,
  type RosterRunDto,
  type ShiftDto,
  startOfWeek,
  timeRangeLabel,
  weekdayOf,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarCheck,
  CalendarPlus,
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock,
  Download,
  Lock,
  Plus,
  Printer,
  Send,
  Sparkles,
  TriangleAlert,
} from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Button, Dialog, EmptyState, IconButton, PageHeader, Spinner, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { downloadText } from '../../lib/download';
import { plural } from '../../lib/format';
import {
  byDate,
  can,
  errorMessage,
  rosterKeys,
  shiftState,
  thisWeek,
  today,
  useRosterShifts,
  useRosters,
  weekEnd,
} from '../../lib/rostering';
import { useMe } from '../../lib/session';
import { AvailabilityRequestDialog } from './AvailabilityRequests';
import { DraftProgressPanel, GenerateDialog, RunPanel, seedDraftStatus } from './GenerateDraft';
import { HoursTab } from './HoursTab';
import { RosterDialog } from './RosterDialog';
import { RulesTab } from './RulesTab';
import { SettingsTab } from './SettingsTab';
import { ShiftDialog } from './ShiftDialog';

type Tab = 'week' | 'hours' | 'rules' | 'settings';

const weekLabel = (from: string) => {
  const to = weekEnd(from);
  const [, fm, fd] = from.split('-');
  const [ty, tm, td] = to.split('-');
  const month = (m: string | undefined) =>
    new Date(Date.UTC(2000, Number(m) - 1, 1)).toLocaleDateString('en-AU', {
      month: 'short',
      timeZone: 'UTC',
    });
  return fm === tm
    ? `${Number(fd)}–${Number(td)} ${month(tm)} ${ty}`
    : `${Number(fd)} ${month(fm)} – ${Number(td)} ${month(tm)} ${ty}`;
};

export function RostersPage() {
  const me = useMe();
  const rosters = useRosters();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);

  const list = rosters.data ?? [];
  const roster =
    list.find((r) => r.id === params.get('roster')) ??
    list.find((r) => r.kind === 'shop' && r.shop?.id === params.get('shop')) ??
    list.find((r) => r.canManage) ??
    list[0];
  const weekParam = params.get('week');
  const week = weekParam && DATE_RE.test(weekParam) ? startOfWeek(weekParam) : thisWeek();
  const tabParam = params.get('tab');
  const rulesAllowed = !!roster?.canManage && !!roster?.shop;
  const tab: Tab =
    tabParam === 'hours' || tabParam === 'settings' || (tabParam === 'rules' && rulesAllowed)
      ? tabParam
      : 'week';
  const canSettings = can(me, 'settings.manage');

  const update = (next: Partial<Record<'roster' | 'week' | 'tab', string | null>>) => {
    const merged = new URLSearchParams(params);
    if (next.roster !== undefined) merged.delete('shop');
    for (const [k, v] of Object.entries(next)) {
      if (v === null) merged.delete(k);
      else merged.set(k, v);
    }
    setParams(merged, { replace: true });
  };

  if (rosters.isPending) return <Spinner />;

  return (
    <div className="page">
      <PageHeader
        eyebrow="Manage"
        title="Rosters"
        description="Build each week's roster, check it against availability and hours, then publish it to the team."
        actions={
          <>
            {list.length ? (
              <div className="field" style={{ minWidth: '14rem' }}>
                <label htmlFor="roster-pick" className="visually-hidden">
                  Roster
                </label>
                <select
                  id="roster-pick"
                  className="select"
                  value={roster?.id ?? ''}
                  onChange={(e) => update({ roster: e.target.value })}
                >
                  {list.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                      {r.kind === 'custom' ? ' (custom)' : ''}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            {canSettings ? (
              <Button icon={<Plus />} onClick={() => setCreating(true)}>
                New roster
              </Button>
            ) : null}
          </>
        }
      />

      {!roster ? (
        <div className="card">
          <EmptyState icon={<CalendarRange />} title="No rosters yet">
            <p>Each shop gets a roster automatically. Custom rosters cover workshops, markets and events.</p>
          </EmptyState>
        </div>
      ) : (
        <>
          <div className="segmented" role="tablist" aria-label="Section">
            {(
              [
                ['week', 'Week'],
                ['hours', 'Hours'],
                ...(rulesAllowed ? [['rules', 'Rules']] : []),
                ...(canSettings || roster.canManage ? [['settings', 'Settings']] : []),
              ] as [Tab, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={tab === key}
                onClick={() => update({ tab: key === 'week' ? null : key })}
              >
                {label}
              </button>
            ))}
          </div>
          {tab === 'week' ? (
            <WeekTab
              roster={roster}
              week={week}
              onWeek={(w) => update({ week: w === thisWeek() ? null : w })}
            />
          ) : tab === 'hours' ? (
            <HoursTab roster={roster} />
          ) : tab === 'rules' ? (
            <RulesTab roster={roster} />
          ) : (
            <SettingsTab roster={roster} onDeleted={() => update({ roster: null, tab: null })} />
          )}
        </>
      )}

      <RosterDialog
        open={creating}
        roster={null}
        onClose={() => setCreating(false)}
        onSaved={(r) => {
          setCreating(false);
          update({ roster: r.id, tab: 'settings' });
        }}
      />
    </div>
  );
}

// ─── Week ────────────────────────────────────────────────────────────────────

function WeekTab({ roster, week, onWeek }: { roster: RosterDto; week: string; onWeek: (w: string) => void }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const shifts = useRosterShifts(roster.id, week);
  const hours = useQuery({
    queryKey: rosterKeys.openingHours(roster.shop?.id ?? ''),
    queryFn: () => api.settings.openingHours(roster.shop?.id ?? ''),
    enabled: !!roster.shop,
  });
  const [editing, setEditing] = useState<{ shift: ShiftDto | null; date: string } | null>(null);
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [busy, setBusy] = useState<'fill' | 'publish' | 'export' | null>(null);
  const [generating, setGenerating] = useState(false);
  const [asking, setAsking] = useState(false);
  const [hiddenRuns, setHiddenRuns] = useState<string[]>([]);
  const canGenerate = roster.canManage && roster.kind === 'shop' && !!roster.shop;
  const runs = useQuery({
    queryKey: rosterKeys.runs(roster.id),
    queryFn: () => api.rosters.runs(roster.id),
    enabled: canGenerate,
  });
  const run = runs.data?.find((r) => r.from <= weekEnd(week) && r.to >= week && !hiddenRuns.includes(r.id));
  // A draft being made in the background: one just started here, or one found on opening the page.
  const [draftId, setDraftId] = useState<string | null>(null);
  const drafting = useQuery({
    queryKey: rosterKeys.drafting(roster.id),
    queryFn: () => api.rosters.drafting(roster.id),
    enabled: canGenerate,
  });
  const activeDraft = draftId ?? drafting.data?.progress?.id ?? null;
  const startedDraft = (draft: DraftProgressDto) => {
    seedDraftStatus(queryClient, draft);
    setDraftId(draft.id);
  };
  const endedDraft = useCallback(
    (ended: RosterRunDto | null) => {
      setDraftId(null);
      queryClient.setQueryData(rosterKeys.drafting(roster.id), { progress: null });
      if (ended) setHiddenRuns((hidden) => hidden.filter((id) => id !== ended.id));
    },
    [queryClient, roster.id],
  );

  const list = shifts.data ?? [];
  const grouped = useMemo(() => byDate(list), [list]);
  const days = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const drafts = list.filter((s) => s.status === 'draft');
  const emptyDrafts = drafts.filter((s) => !s.assignee).length;
  const unfilled = list.filter((s) => !s.assignee);
  const unacknowledged = list.filter(
    (s) => s.status === 'published' && s.assignee && !s.assignee.acknowledgedAt,
  );
  const warnings = list.filter((s) => s.warnings?.length);
  const totalMinutes = list.reduce((sum, s) => sum + s.minutes, 0);

  const refresh = () => queryClient.invalidateQueries({ queryKey: rosterKeys.all });

  async function exportWeek() {
    setBusy('export');
    try {
      const { fileName, csv } = await api.rosters.export(roster.id, week, weekEnd(week));
      downloadText(fileName, csv);
    } catch (err) {
      toast(errorMessage(err, 'Could not download the roster.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  async function fill() {
    setBusy('fill');
    try {
      const res = await api.rosters.fill(roster.id, week, weekEnd(week));
      await refresh();
      toast(
        res.created
          ? `Added ${plural(res.created, 'empty shift')} from opening hours`
          : 'Every open day this week already has shifts',
      );
    } catch (err) {
      toast(errorMessage(err, 'Could not fill the week.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  async function publish() {
    setBusy('publish');
    try {
      const res = await api.rosters.publish(roster.id, week, weekEnd(week));
      await refresh();
      setConfirmPublish(false);
      toast(`Published ${plural(res.published, 'shift')} and notified ${plural(res.notified, 'person')}`);
    } catch (err) {
      toast(errorMessage(err, 'Could not publish the roster.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="stack" aria-label="Week">
      <div className="row wrap spread">
        <div className="row" style={{ '--gap': '0.35rem' } as React.CSSProperties}>
          <IconButton label="Previous week" onClick={() => onWeek(addDays(week, -7))}>
            <ChevronLeft />
          </IconButton>
          <h2 className="week-label" aria-live="polite">
            {weekLabel(week)}
          </h2>
          <IconButton label="Next week" onClick={() => onWeek(addDays(week, 7))}>
            <ChevronRight />
          </IconButton>
          {week !== thisWeek() ? (
            <Button size="sm" variant="ghost" onClick={() => onWeek(thisWeek())}>
              This week
            </Button>
          ) : null}
          <IconButton label="Print this week" className="no-print" onClick={() => window.print()}>
            <Printer />
          </IconButton>
          <IconButton
            label="Download this week as a spreadsheet"
            className="no-print"
            disabled={busy === 'export'}
            onClick={() => void exportWeek()}
          >
            <Download />
          </IconButton>
        </div>
        {roster.canManage ? (
          <div className="row wrap">
            {roster.kind === 'shop' && roster.shop ? (
              <Button icon={<CalendarCheck />} onClick={() => setAsking(true)}>
                Ask for availability
              </Button>
            ) : null}
            {canGenerate ? (
              <Button
                icon={<Sparkles />}
                onClick={() => setGenerating(true)}
                disabled={weekEnd(week) < today() || !!activeDraft}
              >
                {activeDraft ? 'Drafting…' : 'Generate draft'}
              </Button>
            ) : null}
            {roster.shop ? (
              <Button icon={<CalendarPlus />} busy={busy === 'fill'} onClick={() => void fill()}>
                Fill from opening hours
              </Button>
            ) : null}
            <Button
              variant="primary"
              icon={<Send />}
              disabled={drafts.length === 0}
              onClick={() => setConfirmPublish(true)}
            >
              {drafts.length ? `Publish ${plural(drafts.length, 'draft')}` : 'All published'}
            </Button>
          </div>
        ) : null}
      </div>

      <div className="row wrap" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
        <span className="pill">
          <Clock aria-hidden /> {plural(list.length, 'shift')} · {hoursLabel(totalMinutes)}
        </span>
        {unfilled.length ? <span className="pill pill-fizz">{unfilled.length} unfilled</span> : null}
        {drafts.length ? <span className="pill pill-lemon">{drafts.length} draft</span> : null}
        {unacknowledged.length ? (
          <span className="pill">{unacknowledged.length} not acknowledged</span>
        ) : null}
        {warnings.length ? (
          <span className="pill pill-danger">
            <TriangleAlert aria-hidden /> {plural(warnings.length, 'shift')} with warnings
          </span>
        ) : null}
        {!roster.canManage ? (
          <span className="pill">
            <Lock aria-hidden /> View only
          </span>
        ) : null}
      </div>

      {activeDraft ? (
        <DraftProgressPanel key={activeDraft} rosterId={roster.id} runId={activeDraft} onEnded={endedDraft} />
      ) : run ? (
        <RunPanel
          run={run}
          roster={roster}
          onDismiss={() => setHiddenRuns([...hiddenRuns, run.id])}
          onDrafting={startedDraft}
        />
      ) : null}

      {shifts.isPending ? (
        <Spinner />
      ) : shifts.isError ? (
        <div className="callout">
          <CircleAlert aria-hidden /> {errorMessage(shifts.error, 'Could not load this roster.')}
        </div>
      ) : (
        <div className="roster-grid">
          {days.map((date) => (
            <DayColumn
              key={date}
              date={date}
              shifts={grouped.get(date) ?? []}
              hours={hours.data}
              canManage={roster.canManage}
              onOpen={(shift) => setEditing({ shift, date })}
              onAdd={() => setEditing({ shift: null, date })}
            />
          ))}
        </div>
      )}

      {roster.canManage && roster.kind === 'shop' && roster.shop ? (
        <AvailabilityRequestDialog shop={roster.shop} open={asking} onClose={() => setAsking(false)} />
      ) : null}

      {canGenerate ? (
        <GenerateDialog
          roster={roster}
          week={week}
          weekShifts={list}
          open={generating}
          onClose={() => setGenerating(false)}
          onStarted={(draft) => {
            setGenerating(false);
            startedDraft(draft);
          }}
          onAsk={
            roster.kind === 'shop' && roster.shop
              ? () => {
                  setGenerating(false);
                  setAsking(true);
                }
              : undefined
          }
        />
      ) : null}

      <ShiftDialog
        roster={roster}
        target={editing}
        canManage={roster.canManage && can(me, 'roster.manage', roster.shop?.id ?? null)}
        onClose={() => setEditing(null)}
      />

      <Dialog
        open={confirmPublish}
        onClose={() => setConfirmPublish(false)}
        title={`Publish ${weekLabel(week)}?`}
        footer={
          <>
            <Button onClick={() => setConfirmPublish(false)}>Not yet</Button>
            <Button
              variant="primary"
              icon={<Send />}
              busy={busy === 'publish'}
              onClick={() => void publish()}
            >
              Publish and notify
            </Button>
          </>
        }
      >
        <div className="stack">
          <p>
            {plural(drafts.length, 'draft shift')} will be published to {roster.name}. Everyone rostered gets
            one notification listing their shifts and is asked to acknowledge them.
          </p>
          {emptyDrafts ? (
            <div className="callout">
              <CircleAlert aria-hidden />
              <span>
                {emptyDrafts === 1
                  ? '1 draft has nobody on it.'
                  : `${emptyDrafts} drafts have nobody on them.`}{' '}
                Mark a shift open if vendors should be able to claim it.
              </span>
            </div>
          ) : null}
          {drafts.some((s) => s.warnings?.length) ? (
            <div className="callout">
              <TriangleAlert aria-hidden />
              <span>Some drafts are outside the person's availability or against their roster rules.</span>
            </div>
          ) : null}
        </div>
      </Dialog>
    </section>
  );
}

function openingFor(hours: OpeningHoursDto | undefined, date: string) {
  if (!hours) return null;
  const o = hours.overrides.find((x) => x.date === date);
  if (o) {
    return o.closed
      ? { label: 'Closed', note: o.note }
      : {
          label: `${timeRangeLabel(o.opensAt ?? '', o.closesAt ?? '')}${o.staff ? ` · ${o.staff} staff` : ''}`,
          note: o.note,
        };
  }
  const w = hours.weekly.find((x) => x.weekday === weekdayOf(date));
  return w
    ? { label: `${timeRangeLabel(w.opensAt, w.closesAt)} · ${w.staff} staff`, note: null }
    : { label: 'Closed', note: null };
}

function DayColumn({
  date,
  shifts,
  hours,
  canManage,
  onOpen,
  onAdd,
}: {
  date: string;
  shifts: ShiftDto[];
  hours: OpeningHoursDto | undefined;
  canManage: boolean;
  onOpen: (s: ShiftDto) => void;
  onAdd: () => void;
}) {
  const opening = openingFor(hours, date);
  const isToday = date === today();
  return (
    <section className={isToday ? 'roster-day today' : 'roster-day'} aria-label={dayLabel(date)}>
      <header>
        <strong>{dayLabel(date)}</strong>
        {opening ? (
          <span className="small muted" title={opening.note ?? undefined}>
            {opening.label}
            {opening.note ? ` · ${opening.note}` : ''}
          </span>
        ) : null}
      </header>
      <ul className="roster-shifts">
        {shifts.map((s) => (
          <li key={s.id}>
            <ShiftCard shift={s} onOpen={() => onOpen(s)} />
          </li>
        ))}
      </ul>
      {canManage ? (
        <button type="button" className="add-shift" onClick={onAdd}>
          <Plus aria-hidden /> Add shift<span className="visually-hidden"> on {dayLabel(date)}</span>
        </button>
      ) : null}
    </section>
  );
}

export function ShiftCard({ shift, onOpen }: { shift: ShiftDto; onOpen: () => void }) {
  const state = shiftState(shift);
  const pending = shift.status === 'published' && shift.assignee && !shift.assignee.acknowledgedAt;
  return (
    <button type="button" className={`shift-card ${state} ${shift.status}`} onClick={onOpen}>
      <span className="row spread" style={{ '--gap': '0.35rem' } as React.CSSProperties}>
        <strong>{timeRangeLabel(shift.start, shift.end)}</strong>
        {shift.status === 'draft' ? <span className="tag">Draft</span> : null}
      </span>
      <span className="who truncate">
        {shift.assignee ? shift.assignee.user.name : state === 'open' ? 'Open to claim' : 'Nobody yet'}
      </span>
      {shift.assignee?.business ? (
        <span className="small muted truncate">{shift.assignee.business.name}</span>
      ) : null}
      {shift.shop && shift.roster.name !== shift.shop.name ? (
        <span className="small muted truncate">{shift.shop.name}</span>
      ) : null}
      <span className="row wrap" style={{ '--gap': '0.25rem' } as React.CSSProperties}>
        {shift.warnings?.map((w) => (
          <span key={w.kind} className="tag danger" title={w.message}>
            <TriangleAlert aria-hidden />{' '}
            {w.kind === 'unavailable'
              ? 'Unavailable'
              : w.kind === 'rule'
                ? 'Against a rule'
                : 'Outside hours'}
          </span>
        ))}
        {pending ? <span className="tag">Not acknowledged</span> : null}
        {shift.assignee?.creditedShop && shift.assignee.creditedShop.id !== shift.shop?.id ? (
          <span className="tag" title={shift.assignee.creditNote ?? undefined}>
            Hours to {shift.assignee.creditedShop.name}
          </span>
        ) : null}
      </span>
    </button>
  );
}
