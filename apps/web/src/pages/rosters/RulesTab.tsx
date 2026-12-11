import {
  describeRule,
  hoursLabel,
  isSoftRule,
  minutesOf,
  type RosterDto,
  type RosterRuleDto,
  RULE_KIND_LABELS,
  RULE_KINDS,
  RULE_LIMITS,
  type RuleKind,
  type RuleSuggestionDto,
  timeOf,
  WEEKDAY_NAMES,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Pencil, Plus, ShieldCheck, Sparkles, Trash } from 'lucide-react';
import { type FormEvent, useEffect, useId, useMemo, useState } from 'react';
import { Button, Dialog, EmptyState, FormError, IconButton, Spinner, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { relative } from '../../lib/format';
import { can, errorMessage, rosterKeys, useFeatures } from '../../lib/rostering';
import { useMe } from '../../lib/session';

type Target = 'person' | 'business' | 'everyone';
/** What the dialog edits: a saved rule, a new one, or a suggestion to check first. */
type Editing = RosterRuleDto | 'new' | { draft: RuleSuggestionDto['rule'] } | null;

/** Personal limits the automatic draft never breaks, at this roster's shop. */
export function RulesTab({ roster }: { roster: RosterDto }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const shopId = roster.shop?.id ?? '';
  const rules = useQuery({ queryKey: rosterKeys.rules(shopId), queryFn: () => api.rules.list(shopId) });
  const [editing, setEditing] = useState<Editing>(null);
  const features = useFeatures();
  const [busy, setBusy] = useState<string | null>(null);
  const canChange = (r: RosterRuleDto) => can(me, 'roster.manage', r.shop?.id ?? null);

  async function remove(rule: RosterRuleDto) {
    const who = rule.user?.name ?? rule.business?.name ?? 'everyone';
    if (!window.confirm(`Remove "${describeRule(rule.kind, rule.value)}" for ${who}?`)) return;
    setBusy(rule.id);
    try {
      await api.rules.remove(rule.id);
      await queryClient.invalidateQueries({ queryKey: rosterKeys.rules(shopId) });
      toast('Rule removed');
    } catch (err) {
      toast(errorMessage(err, 'Could not remove the rule.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="stack" aria-label="Rules">
      <div className="row wrap spread">
        <p className="muted" style={{ maxWidth: '46rem' }}>
          Limits the automatic draft never breaks, and preferences it keeps when it can, for one person, a
          business or everyone, at {roster.shop?.name} or every shop. Only admins see them, including the
          reason.
        </p>
        <Button variant="primary" icon={<Plus />} onClick={() => setEditing('new')}>
          Add rule
        </Button>
      </div>

      {features.data?.ai ? <DescribeRule roster={roster} onEdit={(draft) => setEditing({ draft })} /> : null}

      <div className="card table-wrap" style={{ padding: '0.25rem 0.5rem' }}>
        {rules.isPending ? (
          <Spinner />
        ) : rules.isError ? (
          <FormError message={errorMessage(rules.error, 'Could not load the rules.')} />
        ) : rules.data.length === 0 ? (
          <EmptyState icon={<ShieldCheck />} title="No rules yet">
            <p>
              Add one for things like "shifts of 2 hours at most" or "a clear day between shifts, across both
              shops".
            </p>
          </EmptyState>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Applies to</th>
                <th scope="col">Rule</th>
                <th scope="col">Where</th>
                <th scope="col">Reason</th>
                <th scope="col">Last changed</th>
                <th scope="col">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rules.data.map((r) => (
                <tr key={r.id}>
                  <td>
                    <strong>{r.user?.name ?? r.business?.name ?? 'Everyone'}</strong>
                    {r.business ? <span className="small muted"> (business)</span> : null}
                  </td>
                  <td>
                    {describeRule(r.kind, r.value)}
                    {isSoftRule(r.kind) ? <span className="tag soft-tag">Preference</span> : null}
                    {r.self ? <span className="tag">Set by them</span> : null}
                  </td>
                  <td>{r.shop ? r.shop.name : 'Every shop'}</td>
                  <td>{r.reason ?? <span className="muted">–</span>}</td>
                  <td className="small muted">
                    {relative(r.updatedAt)}
                    {r.updatedBy ? ` by ${r.updatedBy.name}` : ''}
                  </td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {r.self ? (
                      <span className="small muted">Only they can change it</span>
                    ) : canChange(r) ? (
                      <>
                        <IconButton
                          label={`Edit rule for ${r.user?.name ?? r.business?.name ?? 'everyone'}`}
                          size="sm"
                          onClick={() => setEditing(r)}
                        >
                          <Pencil />
                        </IconButton>
                        <IconButton
                          label={`Remove rule for ${r.user?.name ?? r.business?.name ?? 'everyone'}`}
                          size="sm"
                          disabled={busy === r.id}
                          onClick={() => void remove(r)}
                        >
                          <Trash />
                        </IconButton>
                      </>
                    ) : (
                      <span className="small muted">Every-shop rule</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <p className="hint">
        The automatic draft never breaks a rule. Preferences it keeps when it can, after covering the shop and
        keeping shares fair, and it says when it couldn't. Shifts you add or change by hand show a warning
        when they go against either.
      </p>

      <RuleDialog roster={roster} rule={editing} onClose={() => setEditing(null)} />
    </section>
  );
}

function RuleDialog({ roster, rule, onClose }: { roster: RosterDto; rule: Editing; onClose: () => void }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const id = useId();
  const shopId = roster.shop?.id ?? '';
  const directory = useQuery({ queryKey: ['directory'], queryFn: api.directory, enabled: rule !== null });
  const everywhereAllowed = can(me, 'roster.manage', null);

  const [target, setTarget] = useState<Target>('person');
  const [userId, setUserId] = useState('');
  const [businessId, setBusinessId] = useState('');
  const [kind, setKind] = useState<RuleKind>('max_shift');
  const [value, setValue] = useState(120);
  const [everywhere, setEverywhere] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!rule) return;
    setError(null);
    if (typeof rule === 'object' && 'draft' in rule) {
      const d = rule.draft;
      setTarget(d.userId ? 'person' : d.businessId ? 'business' : 'everyone');
      setUserId(d.userId ?? '');
      setBusinessId(d.businessId ?? '');
      setKind(d.kind);
      setValue(d.value);
      setEverywhere(!d.shopId);
      setReason(d.reason ?? '');
      return;
    }
    if (rule === 'new') {
      setTarget('person');
      setUserId('');
      setBusinessId('');
      setKind('max_shift');
      setValue(120);
      setEverywhere(false);
      setReason('');
      return;
    }
    setTarget(rule.user ? 'person' : rule.business ? 'business' : 'everyone');
    setUserId(rule.user?.id ?? '');
    setBusinessId(rule.business?.id ?? '');
    setKind(rule.kind);
    setValue(rule.value);
    setEverywhere(!rule.shop);
    setReason(rule.reason ?? '');
  }, [rule]);

  // Businesses and people at this shop first.
  const { here, elsewhere } = useMemo(() => {
    const list = directory.data ?? [];
    const atShop = (b: (typeof list)[number]) => b.shops.some((s) => s.id === shopId);
    return { here: list.filter(atShop), elsewhere: list.filter((b) => !atShop(b)) };
  }, [directory.data, shopId]);
  const peopleOf = (list: typeof here) => {
    const seen = new Map<string, string>();
    for (const b of list)
      for (const p of b.people) if (!seen.has(p.id)) seen.set(p.id, `${p.name} (${b.name})`);
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  };

  function changeKind(next: RuleKind) {
    setKind(next);
    setValue(DEFAULT_VALUES[next]);
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (target === 'person' && !userId) return setError('Choose who the rule is for.');
    if (target === 'business' && !businessId) return setError('Choose the business.');
    setBusy(true);
    setError(null);
    const body = {
      kind,
      value,
      userId: target === 'person' ? userId : null,
      businessId: target === 'business' ? businessId : null,
      shopId: everywhere ? null : shopId,
      reason: reason || null,
    };
    try {
      const saved = rule && rule !== 'new' && 'id' in rule;
      if (saved) await api.rules.update(rule.id, body);
      else await api.rules.create(body);
      await queryClient.invalidateQueries({ queryKey: rosterKeys.all });
      toast(saved ? 'Rule saved' : 'Rule added');
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not save the rule.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={rule !== null}
      onClose={onClose}
      title={rule && rule !== 'new' && 'id' in rule ? 'Edit rule' : 'Add a rule'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={`${id}-form`} busy={busy}>
            {rule && rule !== 'new' && 'id' in rule ? 'Save rule' : 'Add rule'}
          </Button>
        </>
      }
    >
      <form id={`${id}-form`} className="stack" onSubmit={save}>
        <fieldset className="field">
          <legend>Applies to</legend>
          <div className="segmented">
            {(
              [
                ['person', 'One person'],
                ['business', 'A business'],
                ['everyone', 'Everyone'],
              ] as [Target, string][]
            ).map(([key, label]) => (
              <button key={key} type="button" aria-pressed={target === key} onClick={() => setTarget(key)}>
                {label}
              </button>
            ))}
          </div>
        </fieldset>

        {target === 'person' ? (
          <div className="field">
            <label htmlFor={`${id}-person`}>Person</label>
            <select
              id={`${id}-person`}
              className="select"
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
            >
              <option value="">Choose a person</option>
              <optgroup label={`At ${roster.shop?.name ?? 'this shop'}`}>
                {peopleOf(here).map(([pid, label]) => (
                  <option key={pid} value={pid}>
                    {label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Elsewhere">
                {peopleOf(elsewhere).map(([pid, label]) => (
                  <option key={pid} value={pid}>
                    {label}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
        ) : target === 'business' ? (
          <div className="field">
            <label htmlFor={`${id}-business`}>Business</label>
            <select
              id={`${id}-business`}
              className="select"
              value={businessId}
              onChange={(e) => setBusinessId(e.target.value)}
            >
              <option value="">Choose a business</option>
              <optgroup label={`At ${roster.shop?.name ?? 'this shop'}`}>
                {here.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Elsewhere">
                {elsewhere.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
        ) : null}

        <div className="row wrap" style={{ alignItems: 'flex-end' }}>
          <div className="field">
            <label htmlFor={`${id}-kind`}>Rule</label>
            <select
              id={`${id}-kind`}
              className="select"
              value={kind}
              onChange={(e) => changeKind(e.target.value as RuleKind)}
            >
              {RULE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {RULE_KIND_LABELS[k]}
                </option>
              ))}
            </select>
          </div>
          <ValueInput id={`${id}-value`} kind={kind} value={value} onChange={setValue} />
        </div>
        <p className="small" aria-live="polite">
          <strong>{describeRule(kind, value)}</strong>
        </p>

        <div className="field">
          <label htmlFor={`${id}-where`}>Where</label>
          <select
            id={`${id}-where`}
            className="select"
            value={everywhere ? 'all' : 'shop'}
            onChange={(e) => setEverywhere(e.target.value === 'all')}
          >
            <option value="shop">{roster.shop?.name ?? 'This shop'} only</option>
            <option value="all" disabled={!everywhereAllowed}>
              Every shop{everywhereAllowed ? '' : ' (needs roster permission at every shop)'}
            </option>
          </select>
        </div>

        <div className="field">
          <label htmlFor={`${id}-reason`}>
            Reason <span className="muted">(optional, admins only)</span>
          </label>
          <textarea
            id={`${id}-reason`}
            className="textarea"
            rows={2}
            maxLength={300}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="e.g. Medical advice until March"
          />
        </div>
        <FormError message={error} />
      </form>
    </Dialog>
  );
}

const DEFAULT_VALUES: Record<RuleKind, number> = {
  max_shift: 120,
  min_shift: 240,
  max_shifts_per_week: 2,
  max_hours_per_week: 8 * 60,
  rest_days: 1,
  earliest_start: 10 * 60,
  latest_finish: 15 * 60,
  avoid_day: 6,
  prefer_day: 6,
  avoid_start_before: 10 * 60,
  avoid_finish_after: 15 * 60,
  prefer_hours_per_week: 6 * 60,
};

/** The right control for each kind of rule. */
function ValueInput({
  id,
  kind,
  value,
  onChange,
}: {
  id: string;
  kind: RuleKind;
  value: number;
  onChange: (v: number) => void;
}) {
  const [min, max, step] = RULE_LIMITS[kind];
  if (kind === 'avoid_day' || kind === 'prefer_day') {
    return (
      <div className="field">
        <label htmlFor={id}>Day</label>
        <select id={id} className="select" value={value} onChange={(e) => onChange(Number(e.target.value))}>
          {WEEKDAY_NAMES.map((name, i) => (
            <option key={name} value={i + 1}>
              {name}
            </option>
          ))}
        </select>
      </div>
    );
  }
  const isTime = ['earliest_start', 'latest_finish', 'avoid_start_before', 'avoid_finish_after'].includes(
    kind,
  );
  if (isTime) {
    const finish = kind === 'latest_finish' || kind === 'avoid_finish_after';
    const asTime = value >= 24 * 60 ? '00:00' : timeOf(value);
    const label = {
      earliest_start: 'Not before',
      latest_finish: 'Finished by',
      avoid_start_before: 'Rather not before',
      avoid_finish_after: 'Rather not after',
    }[kind as 'earliest_start'];
    return (
      <div className="field">
        <label htmlFor={id}>{label}</label>
        <input
          id={id}
          className="input"
          type="time"
          step={step * 60}
          required
          value={asTime}
          onChange={(e) => {
            const m = minutesOf(e.target.value);
            onChange(finish && m === 0 ? 24 * 60 : m);
          }}
          style={{ width: '9rem' }}
        />
      </div>
    );
  }
  const options: number[] = [];
  const upper = kind === 'max_hours_per_week' || kind === 'prefer_hours_per_week' ? 60 * 60 : max;
  for (let v = min; v <= upper; v += step) options.push(v);
  const label =
    kind === 'max_shifts_per_week'
      ? 'Shifts'
      : kind === 'rest_days'
        ? 'Days'
        : kind === 'max_hours_per_week' || kind === 'prefer_hours_per_week'
          ? 'Hours'
          : 'Length';
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} className="select" value={value} onChange={(e) => onChange(Number(e.target.value))}>
        {options.map((v) => (
          <option key={v} value={v}>
            {kind === 'max_shifts_per_week' || kind === 'rest_days' ? v : hoursLabel(v)}
          </option>
        ))}
      </select>
    </div>
  );
}

/** Describe rules in plain English; the AI assistant suggests them to check and add. */
function DescribeRule({
  roster,
  onEdit,
}: {
  roster: RosterDto;
  onEdit: (draft: RuleSuggestionDto['rule']) => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const id = useId();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    suggestions: (RuleSuggestionDto & { added?: boolean })[];
    questions: string[];
    notCovered: string[];
  } | null>(null);

  async function suggest(e: FormEvent) {
    e.preventDefault();
    setBusy('suggest');
    setError(null);
    try {
      setResult(await api.rules.interpret({ shopId: roster.shop?.id ?? '', text }));
    } catch (err) {
      setError(errorMessage(err, 'Could not read that. Try rewording it, or use Add rule.'));
    } finally {
      setBusy(null);
    }
  }

  async function add(index: number) {
    const s = result?.suggestions[index];
    if (!s || !result) return;
    setBusy(String(index));
    try {
      await api.rules.create(s.rule);
      await queryClient.invalidateQueries({ queryKey: rosterKeys.all });
      setResult({
        ...result,
        suggestions: result.suggestions.map((x, i) => (i === index ? { ...x, added: true } : x)),
      });
      toast('Rule added');
    } catch (err) {
      toast(errorMessage(err, 'Could not add the rule.'), 'error');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card stack" aria-labelledby={`${id}-title`}>
      <div>
        <h2 id={`${id}-title`} style={{ fontSize: '1.05rem' }}>
          <Sparkles aria-hidden className="inline-icon" /> Describe a rule
        </h2>
        <p className="small muted">
          Write it as you'd say it. The assistant suggests rules for you to check; nothing is saved until you
          add it. Names are replaced with codes before anything leaves the Hub.
        </p>
      </div>
      <form className="stack" onSubmit={suggest}>
        <label htmlFor={`${id}-text`} className="visually-hidden">
          Describe the rule
        </label>
        <textarea
          id={`${id}-text`}
          className="textarea"
          rows={2}
          maxLength={1000}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="e.g. Maya can only do 2-hour shifts here, and Hills Honey Co need a clear day between shifts at any shop"
        />
        <div className="row">
          <Button
            type="submit"
            icon={<Sparkles />}
            busy={busy === 'suggest'}
            disabled={text.trim().length < 3}
          >
            Suggest rules
          </Button>
        </div>
      </form>
      <FormError message={error} />
      {result ? (
        <div className="stack" aria-live="polite">
          {result.suggestions.length ? (
            <ul className="suggestions">
              {result.suggestions.map((s, i) => (
                <li
                  key={`${s.rule.kind}-${s.rule.value}-${s.rule.userId ?? s.rule.businessId ?? 'all'}-${s.rule.shopId ?? 'all'}`}
                  className="suggestion"
                >
                  <div className="grow">
                    <strong>{s.description}</strong>
                    <span className="small muted" style={{ display: 'block' }}>
                      {s.who} · {s.where}
                      {s.rule.reason ? ` · ${s.rule.reason}` : ''}
                    </span>
                  </div>
                  {s.added ? (
                    <span className="pill pill-leaf">
                      <Check aria-hidden /> Added
                    </span>
                  ) : (
                    <span className="row" style={{ '--gap': '0.35rem' } as React.CSSProperties}>
                      <Button size="sm" onClick={() => onEdit(s.rule)}>
                        Edit first
                      </Button>
                      <Button
                        size="sm"
                        variant="primary"
                        busy={busy === String(i)}
                        onClick={() => void add(i)}
                      >
                        Add
                      </Button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="small muted">No rules came out of that.</p>
          )}
          {result.questions.length ? (
            <div className="callout">
              <span>
                <strong>To check:</strong> {result.questions.join(' ')}
              </span>
            </div>
          ) : null}
          {result.notCovered.length ? (
            <p className="small muted">
              <strong>Not a rule the engine follows yet:</strong> {result.notCovered.join('; ')}.
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
