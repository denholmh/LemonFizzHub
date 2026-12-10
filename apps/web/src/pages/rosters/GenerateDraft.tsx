import {
  addDays,
  dayLabel,
  hoursLabel,
  type RosterDto,
  type RosterRunDto,
  RUN_FLAG_HINTS,
  RUN_FLAG_LABELS,
  type RunFlag,
  type ShiftDto,
  timeRangeLabel,
} from '@lemonfizz/shared';
import { useQueryClient } from '@tanstack/react-query';
import { CircleAlert, Sparkles, TriangleAlert, X } from 'lucide-react';
import { useId, useState } from 'react';
import { Button, Dialog, FormError, IconButton, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { plural, relative } from '../../lib/format';
import { errorMessage, percent, rosterKeys, today, useFeatures } from '../../lib/rostering';

const HALF_HOURS = Array.from({ length: 21 }, (_, i) => 120 + i * 30); // 2 to 12 hours

const rangeLabel = (from: string, to: string) =>
  from === to ? dayLabel(from) : `${dayLabel(from)} – ${dayLabel(to)}`;

/**
 * Asks the rostering engine for a draft of one or more weeks. Explains what will be replaced
 * and what stays before anything changes.
 */
export function GenerateDialog({
  roster,
  week,
  weekShifts,
  open,
  onClose,
  onDone,
}: {
  roster: RosterDto;
  week: string;
  weekShifts: ShiftDto[];
  open: boolean;
  onClose: () => void;
  onDone: (run: RosterRunDto) => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const id = useId();
  /** "w2" = this week and the next; "d:2026-12-16" = one day. */
  const [span, setSpan] = useState('w1');
  const [shortest, setShortest] = useState(180);
  const [longest, setLongest] = useState(270);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const firstDay = week < today() ? today() : week;
  const weeks = span.startsWith('w') ? Number(span.slice(1)) : 0;
  const from = weeks ? firstDay : span.slice(2);
  const to = weeks ? addDays(week, weeks * 7 - 1) : from;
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
      const run = await api.rosters.generate(roster.id, {
        from,
        to,
        minShiftMinutes: shortest,
        maxShiftMinutes: Math.max(shortest, longest),
      });
      await queryClient.invalidateQueries({ queryKey: rosterKeys.all });
      toast(
        `Drafted ${plural(run.filled, 'shift')}${run.empty ? `; ${plural(run.empty, 'empty shift')} where nobody could work` : ''}`,
      );
      onDone(run);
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
            {busy ? 'Drafting…' : 'Make the draft'}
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
        {weeks && from > week && !past ? (
          <p className="small muted">Days before today are left as they are.</p>
        ) : null}
        {weeks ? null : <p className="small muted">The rest of the week stays as it is.</p>}
        <div className="callout">
          <CircleAlert aria-hidden />
          <span>
            {weeks <= 1 ? (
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
        {busy ? (
          <p className="small muted" role="status">
            Working out the fairest roster. This usually takes under 15 seconds, up to 30 for four weeks.
          </p>
        ) : null}
        <FormError message={error} />
      </div>
    </Dialog>
  );
}

/** How an automatic draft went: coverage, gaps, and each business against its share. */
export function RunPanel({ run, onDismiss }: { run: RosterRunDto; onDismiss: () => void }) {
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
            {run.status === 'optimal'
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
    </section>
  );
}
