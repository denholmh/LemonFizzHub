import {
  type AvailabilitySummaryDto,
  addDays,
  type DraftProgressDto,
  type DraftStatusDto,
  dayLabel,
  draftParts,
  hoursLabel,
  type RosterDto,
  type RosterRunDto,
  RUN_FLAG_HINTS,
  RUN_FLAG_LABELS,
  type RuleInterpretationDto,
  type RunFlag,
  type ShiftDto,
  timeRangeLabel,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarCheck, CircleAlert, LoaderCircle, Sparkles, TriangleAlert, X } from 'lucide-react';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { Button, Dialog, FormError, IconButton, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { plural, relative } from '../../lib/format';
import { errorMessage, percent, rosterKeys, today, useBlocks, useFeatures } from '../../lib/rostering';
import { useMe } from '../../lib/session';

const HALF_HOURS = Array.from({ length: 21 }, (_, i) => 120 + i * 30); // 2 to 12 hours

const rangeLabel = (from: string, to: string) =>
  from === to ? dayLabel(from) : `${dayLabel(from)} – ${dayLabel(to)}`;

/**
 * Asks the rostering engine for a draft of one or more weeks. Explains what will be replaced
 * and what stays before anything changes. The draft is made in the background: the page shows
 * how it's going, and the admin can carry on meanwhile.
 */
export function GenerateDialog({
  roster,
  week,
  weekShifts,
  open,
  onClose,
  onStarted,
  onAsk,
}: {
  roster: RosterDto;
  week: string;
  weekShifts: ShiftDto[];
  open: boolean;
  onClose: () => void;
  onStarted: (draft: DraftProgressDto) => void;
  /** Opens Ask for availability instead. */
  onAsk?: () => void;
}) {
  const id = useId();
  const summary = useQuery({
    queryKey: ['rosters', 'availability-summary', roster.shop?.id ?? ''],
    queryFn: () => api.availabilityRequests.summary(roster.shop?.id ?? ''),
    enabled: open && !!roster.shop && roster.canManage,
  });
  /** "w2" = this week and the next; "d:2026-12-16" = one day; "b:<id>" = the rest of a block. */
  const [span, setSpan] = useState('w1');
  const blockList = useBlocks(open ? (roster.shop?.id ?? undefined) : undefined);
  const [shortest, setShortest] = useState(180);
  const [longest, setLongest] = useState(270);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const firstDay = week < today() ? today() : week;
  // The block this week is in, or the next one to come.
  const block =
    (blockList.data ?? []).find((b) => b.startsOn <= firstDay && b.endsOn >= firstDay) ??
    [...(blockList.data ?? [])]
      .filter((b) => b.startsOn > today())
      .sort((a, b) => a.startsOn.localeCompare(b.startsOn))[0];
  const wholeBlock = span.startsWith('b:') && block ? block : null;
  const weeks = span.startsWith('w') ? Number(span.slice(1)) : 0;
  const from = wholeBlock
    ? ([today(), wholeBlock.startsOn].sort()[1] ?? today())
    : weeks
      ? firstDay
      : span.slice(2);
  const to = wholeBlock ? wholeBlock.endsOn : weeks ? addDays(week, weeks * 7 - 1) : from;
  const parts = wholeBlock ? draftParts(from, to) : [];
  const remainingDays = Array.from({ length: 7 }, (_, i) => addDays(week, i)).filter((d) => d >= today());
  const past = to < today();
  const inRange = weekShifts.filter((s) => s.date >= from && s.date <= to);
  const replaced = inRange.filter((s) => s.status === 'draft' && !s.locked);
  const locked = inRange.filter((s) => s.status === 'draft' && s.locked);
  const published = inRange.filter((s) => s.status === 'published');

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      const lengths = { minShiftMinutes: shortest, maxShiftMinutes: Math.max(shortest, longest) };
      const draft = wholeBlock
        ? await api.rosters.generateBlock(roster.id, { blockId: wholeBlock.id, ...lengths })
        : await api.rosters.generate(roster.id, { from, to, ...lengths });
      onStarted(draft);
    } catch (err) {
      setError(errorMessage(err, 'Could not make a draft.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title={`Draft ${roster.name} automatically`}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            icon={<Sparkles />}
            busy={busy}
            disabled={past}
            onClick={() => void generate()}
          >
            {busy ? 'Starting…' : wholeBlock ? 'Draft the rest of the block' : 'Make the draft'}
          </Button>
        </>
      }
    >
      <div className="stack">
        <p>
          The engine fills the opening hours with people who can work, keeping each business close to its fair
          share of the block's hours. Nothing is published: you check the draft, change anything you like,
          then publish it as usual.
        </p>
        <div className="row wrap" style={{ alignItems: 'flex-end' }}>
          <div className="field">
            <label htmlFor={`${id}-weeks`}>Dates</label>
            <select
              id={`${id}-weeks`}
              className="select"
              value={span}
              onChange={(e) => setSpan(e.target.value)}
            >
              <optgroup label="Weeks">
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={`w${n}`}>
                    {n === 1 ? 'This week' : `This week and the next ${n - 1}`}
                  </option>
                ))}
              </optgroup>
              {block && block.endsOn >= today() ? (
                <optgroup label="Block">
                  <option value={`b:${block.id}`}>
                    The rest of {block.name}, to {dayLabel(block.endsOn)}
                  </option>
                </optgroup>
              ) : null}
              {remainingDays.length > 1 ? (
                <optgroup label="One day">
                  {remainingDays.map((d) => (
                    <option key={d} value={`d:${d}`}>
                      {dayLabel(d)}
                    </option>
                  ))}
                </optgroup>
              ) : null}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${id}-min`}>Shortest shift</label>
            <select
              id={`${id}-min`}
              className="select"
              value={shortest}
              onChange={(e) => {
                const v = Number(e.target.value);
                setShortest(v);
                if (longest < v) setLongest(v);
              }}
            >
              {HALF_HOURS.filter((m) => m <= 480).map((m) => (
                <option key={m} value={m}>
                  {hoursLabel(m)}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${id}-max`}>Longest shift</label>
            <select
              id={`${id}-max`}
              className="select"
              value={longest}
              onChange={(e) => setLongest(Number(e.target.value))}
            >
              {HALF_HOURS.filter((m) => m >= shortest).map((m) => (
                <option key={m} value={m}>
                  {hoursLabel(m)}
                </option>
              ))}
            </select>
          </div>
        </div>
        <p className="small muted">{past ? 'These dates have passed.' : rangeLabel(from, to)}</p>
        {wholeBlock && parts.length > 1 ? (
          <p className="small">
            Drafted in {parts.length} parts, one after another:{' '}
            {parts.map((p) => rangeLabel(p.from, p.to)).join('; ')}. Each part counts the hours the ones
            before it gave out, so shares even out across the block. It carries on if you leave this page.
          </p>
        ) : null}
        {weeks && from > week && !past ? (
          <p className="small muted">Days before today are left as they are.</p>
        ) : null}
        {weeks || wholeBlock ? null : <p className="small muted">The rest of the week stays as it is.</p>}
        <div className="callout">
          <CircleAlert aria-hidden />
          <span>
            {weeks <= 1 && !wholeBlock ? (
              <>
                {replaced.length
                  ? `${plural(replaced.length, 'unlocked draft')} will be replaced. `
                  : 'There are no unlocked drafts to replace. '}
                {published.length || locked.length
                  ? `${[
                      published.length ? plural(published.length, 'published shift') : null,
                      locked.length ? plural(locked.length, 'locked draft') : null,
                    ]
                      .filter(Boolean)
                      .join(' and ')} stay as they are.`
                  : ''}
              </>
            ) : (
              'Unlocked drafts on these dates are replaced; published shifts and locked drafts stay as they are.'
            )}{' '}
            Lock a draft first to keep it.
          </span>
        </div>
        {summary.data ? <AvailabilityNote summary={summary.data} onAsk={onAsk} /> : null}
        <p className="small muted">
          {wholeBlock && parts.length > 1
            ? `Each part takes up to 30 seconds, so about ${parts.length * 30 >= 60 ? `${Math.ceil((parts.length * 30) / 60)} minutes` : '30 seconds'} in all. Stopping keeps the part in hand and skips the rest.`
            : 'Drafting usually takes under 15 seconds, up to 30 for four weeks.'}{' '}
          You can carry on while it works, and stop it early to keep the best draft so far.
        </p>
        <FormError message={error} />
      </div>
    </Dialog>
  );
}

/**
 * Before drafting: people who never entered availability are treated as free any time, so say
 * who, and how many haven't checked since the last request, with a way to ask.
 */
function AvailabilityNote({ summary, onAsk }: { summary: AvailabilitySummaryDto; onAsk?: () => void }) {
  const never = summary.neverEntered;
  const last = summary.lastRequest;
  const waiting = last ? last.total - last.done : 0;
  if (never.length === 0 && waiting === 0) return null;
  const names = never.map((p) => p.user.name.split(' ')[0]);
  const shown =
    names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
  return (
    <div className="callout">
      <CalendarCheck aria-hidden />
      <span>
        {never.length ? (
          <>
            {never.length === 1 ? '1 person has' : `${never.length} people have`} never entered availability,
            so the draft treats {never.length === 1 ? 'them' : 'them all'} as free any time: {shown}.{' '}
          </>
        ) : null}
        {last && waiting ? (
          <>
            {waiting} of {last.total} haven't checked theirs since you asked on{' '}
            {dayLabel(last.createdAt.slice(0, 10))}.{' '}
          </>
        ) : null}
        {onAsk ? (
          <button type="button" className="link-button" onClick={onAsk}>
            Ask for availability
          </button>
        ) : null}
      </span>
    </div>
  );
}

const draftStatusKey = (rosterId: string, runId: string) => ['rosters', 'draft', rosterId, runId] as const;

/** Shows a draft just started without waiting for the first check. */
export function seedDraftStatus(queryClient: ReturnType<typeof useQueryClient>, draft: DraftProgressDto) {
  queryClient.setQueryData<DraftStatusDto>(draftStatusKey(draft.rosterId, draft.id), {
    state: 'running',
    progress: draft,
  });
}

const PHASE_LABELS = {
  preparing: 'Gathering who can work, and their rules',
  waiting: 'Waiting for another draft to finish',
  drafting: 'Looking for a first draft',
  saving: 'Saving the draft',
} as const;

/**
 * A draft being made in the background: how far the best draft so far covers the opening hours,
 * and a way to stop early and keep it. Checks every second until the draft ends.
 */
export function DraftProgressPanel({
  rosterId,
  runId,
  onEnded,
}: {
  rosterId: string;
  runId: string;
  /** The saved run, or null when it was stopped before finding one or failed and was dismissed. */
  onEnded: (run: RosterRunDto | null) => void;
}) {
  const titleId = useId();
  const me = useMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [stopError, setStopError] = useState<string | null>(null);
  const status = useQuery({
    queryKey: draftStatusKey(rosterId, runId),
    queryFn: () => api.rosters.draftStatus(rosterId, runId),
    refetchInterval: (q) => (q.state.data && q.state.data.state !== 'running' ? false : 1000),
  });
  const data = status.data;
  const ended = useRef(false);

  useEffect(() => {
    if (!data || ended.current) return;
    if (data.state === 'done') {
      ended.current = true;
      const runs = data.runs ?? [data.run];
      const filled = runs.reduce((n, r) => n + r.filled, 0);
      const empty = runs.reduce((n, r) => n + r.empty, 0);
      void queryClient.invalidateQueries({ queryKey: rosterKeys.all });
      toast(
        `Drafted ${plural(filled, 'shift')}${runs.length > 1 ? ` in ${runs.length} parts` : ''}${empty ? `; ${plural(empty, 'empty shift')} where nobody could work` : ''}${data.note ? `. ${data.note}` : ''}`,
        data.note ? 'error' : undefined,
      );
      onEnded(data.run);
    } else if (data.state === 'cancelled') {
      ended.current = true;
      toast('Stopped before a draft was found. Nothing was changed.');
      onEnded(null);
    }
  }, [data, onEnded, queryClient, toast]);

  async function stop() {
    setStopError(null);
    try {
      const next = await api.rosters.stopDraft(rosterId, runId);
      queryClient.setQueryData(draftStatusKey(rosterId, runId), next);
    } catch (err) {
      setStopError(errorMessage(err, 'Could not stop the draft.'));
    }
  }

  if (data?.state === 'failed') {
    return (
      <section className="card stack run-panel" aria-labelledby={titleId}>
        <div className="card-header" style={{ marginBottom: 0 }}>
          <h2 id={titleId} style={{ fontSize: '1.1rem' }}>
            The draft didn't finish
          </h2>
          <IconButton label="Dismiss" size="sm" onClick={() => onEnded(null)}>
            <X />
          </IconButton>
        </div>
        <div className="callout" role="alert">
          <CircleAlert aria-hidden /> <span>{data.message} Nothing was changed.</span>
        </div>
      </section>
    );
  }

  const progress = data?.state === 'running' ? data.progress : null;
  const found = progress?.unfilledMinutes !== null && progress?.unfilledMinutes !== undefined;
  const needed = progress?.neededMinutes ?? 0;
  const covered = found ? Math.max(0, needed - (progress?.unfilledMinutes ?? 0)) : 0;
  const phase = progress?.phase ?? 'preparing';
  const headline = progress?.stopping
    ? found
      ? 'Stopping, and keeping the best draft so far'
      : 'Stopping'
    : phase === 'drafting' && found
      ? covered >= needed
        ? 'Every opening hour is covered; now making the shares fairer'
        : 'Improving the draft'
      : PHASE_LABELS[phase];
  const limit = progress?.limitSeconds ?? 0;
  const seconds = Math.min(progress?.seconds ?? 0, limit);

  return (
    <section className="card stack run-panel" aria-labelledby={titleId} aria-busy="true">
      <div className="card-header" style={{ marginBottom: 0 }}>
        <div>
          <h2 id={titleId} style={{ fontSize: '1.1rem' }}>
            <LoaderCircle aria-hidden className="inline-icon spin" /> Drafting
            {progress ? ` ${rangeLabel(progress.from, progress.to)}` : '…'}
          </h2>
          <p className="small muted">
            {progress && progress.startedBy.id !== me.id ? `Started by ${progress.startedBy.name}. ` : ''}
            You can carry on while it works.
          </p>
        </div>
        <Button
          size="sm"
          disabled={!progress || progress.stopping || phase === 'saving'}
          onClick={() => void stop()}
        >
          {progress?.stopping ? 'Stopping…' : found ? 'Stop and keep this draft' : 'Stop'}
        </Button>
      </div>
      {/* Announced when the step changes, not every second. */}
      <p className="small" role="status">
        {progress && progress.parts > 1
          ? `Part ${progress.part} of ${progress.parts}, ${rangeLabel(progress.partFrom, progress.partTo)}: `
          : ''}
        {headline}
      </p>
      <div
        className="progress large"
        role="progressbar"
        aria-label="Time spent drafting"
        aria-valuemin={0}
        aria-valuemax={limit || 1}
        aria-valuenow={seconds}
        aria-valuetext={limit ? `${Math.round(seconds)} of up to ${limit} seconds` : 'Starting'}
      >
        <div className="draft" style={{ width: `${limit ? (seconds / limit) * 100 : 0}%` }} />
      </div>
      <p className="small muted">
        {found
          ? `The best draft so far covers ${hoursLabel(covered)} of ${hoursLabel(needed)} (${percent(covered, needed)}%).`
          : needed
            ? `The opening hours need ${hoursLabel(needed)} of shifts.`
            : null}{' '}
        {limit ? `It stops by itself within ${limit} seconds, often much sooner.` : null}
      </p>
      <FormError message={stopError} />
    </section>
  );
}

/** How an automatic draft went: coverage, gaps, and each business against its share. */
export function RunPanel({
  run,
  roster,
  onDismiss,
  onDrafting,
}: {
  run: RosterRunDto;
  roster: RosterDto;
  onDismiss: () => void;
  /** A new draft of these dates has started. */
  onDrafting: (draft: DraftProgressDto) => void;
}) {
  const titleId = useId();
  const queryClient = useQueryClient();
  const features = useFeatures();
  const [explaining, setExplaining] = useState(false);
  const [explainError, setExplainError] = useState<string | null>(null);
  const covered = percent(run.coveredMinutes, run.neededMinutes);
  const flags = [...new Set(run.businesses.flatMap((b) => b.flags))] as RunFlag[];

  async function explain() {
    setExplaining(true);
    setExplainError(null);
    try {
      await api.rosters.explainRun(run.rosterId, run.id);
      await queryClient.invalidateQueries({ queryKey: rosterKeys.runs(run.rosterId) });
    } catch (err) {
      setExplainError(errorMessage(err, 'Could not explain this draft.'));
    } finally {
      setExplaining(false);
    }
  }
  return (
    <section className="card stack run-panel" aria-labelledby={titleId}>
      <div className="card-header" style={{ marginBottom: 0 }}>
        <div>
          <h2 id={titleId} style={{ fontSize: '1.1rem' }}>
            <Sparkles aria-hidden className="inline-icon" /> Automatic draft, {rangeLabel(run.from, run.to)}
          </h2>
          <p className="small muted">
            {run.createdBy ? `By ${run.createdBy.name}, ` : ''}
            {relative(run.createdAt)} ·{' '}
            {run.stoppedEarly
              ? 'stopped early: the best draft found by then'
              : run.status === 'optimal'
                ? 'the best possible draft'
                : 'the best draft found in the time allowed'}{' '}
            · figures as drafted, before any changes since
          </p>
        </div>
        <IconButton label="Hide the draft summary" size="sm" onClick={onDismiss}>
          <X />
        </IconButton>
      </div>

      <div className="row wrap" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
        <span className={covered >= 100 ? 'pill pill-leaf' : 'pill pill-fizz'}>
          {hoursLabel(run.coveredMinutes)} of {hoursLabel(run.neededMinutes)} covered ({covered}%)
        </span>
        <span className="pill">{plural(run.filled, 'shift')} drafted</span>
        {run.empty ? <span className="pill pill-fizz">{plural(run.empty, 'empty shift')}</span> : null}
        {run.replaced ? <span className="pill">{plural(run.replaced, 'old draft')} replaced</span> : null}
        {run.kept ? <span className="pill">{plural(run.kept, 'shift')} kept</span> : null}
        {run.sameAsBefore ? (
          <span className="pill">
            {run.sameAsBefore.shifts} of {run.sameAsBefore.of} people on the same days as the last draft
          </span>
        ) : null}
      </div>

      {run.explanation ? (
        <div className="explanation" role="note" aria-label="What the assistant says about this draft">
          <Sparkles aria-hidden className="inline-icon" />
          <p>{run.explanation}</p>
        </div>
      ) : features.data?.ai ? (
        <div className="row wrap">
          <Button size="sm" icon={<Sparkles />} busy={explaining} onClick={() => void explain()}>
            Explain this draft
          </Button>
          <FormError message={explainError} />
        </div>
      ) : null}

      {run.demandRatio !== null && Math.abs(run.demandRatio - 1) >= 0.01 ? (
        <div className="callout">
          <CircleAlert aria-hidden />
          <span>
            {run.demandRatio < 1
              ? `This block needs ${Math.round(run.demandRatio * 100)}% of the hours businesses are required to do, so each business's fair share is ${Math.round(run.demandRatio * 100)}% of its requirement.`
              : `This block needs ${Math.round(run.demandRatio * 100)}% of the hours businesses are required to do. The extra is shared in proportion, so each business's fair share is ${Math.round(run.demandRatio * 100)}% of its requirement. Add required hours, or leave shifts open to claim, if that's too much.`}
          </span>
        </div>
      ) : null}

      {run.gaps.length ? (
        <details>
          <summary>
            <TriangleAlert aria-hidden className="inline-icon" /> {plural(run.gaps.length, 'gap')} nobody
            could cover, left as empty shifts
          </summary>
          <ul className="plain-list">
            {run.gaps.map((g) => (
              <li key={`${g.date}-${g.start}`}>
                {dayLabel(g.date)}, {timeRangeLabel(g.start, g.end)}
                {g.missing > 1 ? `: ${g.missing} people short` : ''}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {run.preferencesMissed?.length ? (
        <details>
          <summary>
            {plural(run.preferencesMissed.length, 'shift')} against someone's preference, because nobody else
            could do {run.preferencesMissed.length === 1 ? 'it' : 'them'}
          </summary>
          <ul className="plain-list">
            {run.preferencesMissed.map((m) => (
              <li key={`${m.person.id}-${m.date}-${m.start}-${m.preference}`}>
                {m.person.name}, {dayLabel(m.date)} {timeRangeLabel(m.start, m.end)}:{' '}
                <span className="muted">{m.preference.charAt(0).toLowerCase() + m.preference.slice(1)}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {run.businesses.length ? (
        <div className="table-wrap">
          <table className="table">
            <caption className="visually-hidden">
              Each business's hours in this draft against its fair share
            </caption>
            <thead>
              <tr>
                <th scope="col">Business</th>
                <th scope="col">Share of these dates</th>
                <th scope="col">Drafted</th>
                <th scope="col">Block required</th>
                <th scope="col">Block fair share</th>
                <th scope="col">Had already</th>
                <th scope="col">Notes</th>
              </tr>
            </thead>
            <tbody>
              {run.businesses.map((b) => (
                <tr key={b.business.id}>
                  <th scope="row">{b.business.name}</th>
                  <td>
                    {b.requiredMinutes ? hoursLabel(b.targetMinutes) : <span className="muted">–</span>}
                  </td>
                  <td>
                    {hoursLabel(b.assignedMinutes)}
                    {b.targetMinutes >= run.minShiftMinutes ? (
                      <span className="small muted">
                        {' '}
                        ({Math.round((b.assignedMinutes / b.targetMinutes) * 100)}% of share)
                      </span>
                    ) : null}
                  </td>
                  <td>
                    {b.requiredMinutes === null ? (
                      <span className="muted">Not set</span>
                    ) : (
                      hoursLabel(b.requiredMinutes)
                    )}
                  </td>
                  <td>
                    {b.blockTargetMinutes === null ? (
                      <span className="muted">–</span>
                    ) : (
                      hoursLabel(b.blockTargetMinutes)
                    )}
                  </td>
                  <td>{hoursLabel(b.priorMinutes)}</td>
                  <td>
                    <span className="row wrap" style={{ '--gap': '0.25rem' } as React.CSSProperties}>
                      {b.flags.map((f) => (
                        <span
                          key={f}
                          className={
                            f === 'limited_availability' || f === 'coverage_tradeoff' ? 'tag danger' : 'tag'
                          }
                        >
                          {RUN_FLAG_LABELS[f]}
                        </span>
                      ))}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {flags.length ? (
        <ul className="plain-list small muted">
          {flags.map((f) => (
            <li key={f}>
              <strong>{RUN_FLAG_LABELS[f]}:</strong> {RUN_FLAG_HINTS[f]}
            </li>
          ))}
        </ul>
      ) : null}
      <AdjustDraft run={run} roster={roster} onDrafting={onDrafting} />
    </section>
  );
}

/**
 * Changing a draft: draft the same dates again (after adding rules or locking shifts), or, with
 * the assistant, say what to change in plain words. What it suggests is shown to check; the chosen
 * rules are saved and the dates drafted again.
 */
function AdjustDraft({
  run,
  roster,
  onDrafting,
}: {
  run: RosterRunDto;
  roster: RosterDto;
  onDrafting: (draft: DraftProgressDto) => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const toast = useToast();
  const features = useFeatures();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<'suggest' | 'redraft' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RuleInterpretationDto | null>(null);
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  // Dates are YYYY-MM-DD strings, so the later one sorts last; past days can't be drafted.
  const now = today();
  const from = [run.from, now].sort()[1] ?? run.from;
  const canRedraft = run.to >= now && !!roster.shop;

  async function suggest(e: FormEvent) {
    e.preventDefault();
    setBusy('suggest');
    setError(null);
    try {
      const r = await api.rules.interpret({ shopId: roster.shop?.id ?? '', text });
      setResult(r);
      setChosen(new Set(r.suggestions.map((_, i) => i)));
    } catch (err) {
      setError(errorMessage(err, 'Could not read that. Try rewording it.'));
    } finally {
      setBusy(null);
    }
  }

  async function redraft() {
    setBusy('redraft');
    setError(null);
    try {
      const rules = (result?.suggestions ?? []).filter((_, i) => chosen.has(i));
      for (const s of rules) await api.rules.create(s.rule);
      if (rules.length)
        await queryClient.invalidateQueries({ queryKey: rosterKeys.rules(roster.shop?.id ?? '') });
      const draft = await api.rosters.generate(roster.id, {
        from,
        to: run.to,
        minShiftMinutes: run.minShiftMinutes,
        maxShiftMinutes: run.maxShiftMinutes,
      });
      if (rules.length) toast(`Saved ${plural(rules.length, 'new rule')}. Drafting again…`);
      setResult(null);
      setText('');
      onDrafting(draft);
    } catch (err) {
      setError(errorMessage(err, 'Could not draft again.'));
    } finally {
      setBusy(null);
    }
  }

  if (!canRedraft) return null;
  return (
    <div className="adjust-draft stack" style={{ '--gap': '0.6rem' } as React.CSSProperties}>
      <h3 id={`${id}-title`} className="small-heading">
        Change this draft
      </h3>
      {features.data?.ai ? (
        <form className="stack" style={{ '--gap': '0.5rem' } as React.CSSProperties} onSubmit={suggest}>
          <label htmlFor={`${id}-text`} className="small muted">
            Say what to change, as you'd say it. The assistant suggests rules or preferences to check; nothing
            is saved until you draft again, and the rest of the draft stays as it is where it can.
          </label>
          <div className="row" style={{ alignItems: 'flex-start' }}>
            <textarea
              id={`${id}-text`}
              className="textarea grow"
              rows={1}
              maxLength={1000}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="e.g. Give Sam fewer Saturdays, and Maya can't start before 10"
            />
            <Button
              type="submit"
              icon={<Sparkles />}
              busy={busy === 'suggest'}
              disabled={text.trim().length < 3}
            >
              Suggest
            </Button>
          </div>
        </form>
      ) : (
        <p className="small muted">
          Add rules or preferences on the Rules tab, or lock the shifts you want to keep, then draft these
          dates again. The rest of the draft stays as it is where it can.
        </p>
      )}

      {result ? (
        <div className="stack" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
          {result.suggestions.length ? (
            <fieldset className="field">
              <legend className="small">Rules to save before drafting again</legend>
              {result.suggestions.map((s, i) => (
                <label key={`${s.rule.kind}-${s.rule.value}-${s.who}`} className="check">
                  <input
                    type="checkbox"
                    checked={chosen.has(i)}
                    onChange={(e) => {
                      const next = new Set(chosen);
                      if (e.target.checked) next.add(i);
                      else next.delete(i);
                      setChosen(next);
                    }}
                  />
                  <span>
                    <strong>{s.who}</strong>: {s.description} <span className="small muted">({s.where})</span>
                  </span>
                </label>
              ))}
            </fieldset>
          ) : (
            <p className="small muted">No rule or preference came out of that.</p>
          )}
          {result.questions.length ? (
            <ul className="plain-list small">
              {result.questions.map((q) => (
                <li key={q}>Question: {q}</li>
              ))}
            </ul>
          ) : null}
          {result.notCovered.length ? (
            <p className="small muted">Not something a rule can do yet: {result.notCovered.join('; ')}</p>
          ) : null}
        </div>
      ) : null}

      <FormError message={error} />
      <div className="row wrap" style={{ alignItems: 'center' }}>
        <Button
          variant={result?.suggestions.length ? 'primary' : 'secondary'}
          busy={busy === 'redraft'}
          onClick={() => void redraft()}
        >
          {result && chosen.size
            ? `Save ${plural(chosen.size, 'rule')} and draft again`
            : 'Draft these dates again'}
        </Button>
        <span className="small muted">
          {rangeLabel(from, run.to)}. Unlocked drafts are replaced; published and locked shifts stay.
        </span>
      </div>
    </div>
  );
}
