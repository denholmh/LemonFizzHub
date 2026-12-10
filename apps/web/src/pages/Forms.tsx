import { ApiError } from '@lemonfizz/client';
import {
  type AnswerValue,
  checkAnswers,
  closesSoon,
  hasPermission,
  type MyFormDto,
  type Question,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CircleCheck, ClipboardList, Plus } from 'lucide-react';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { Button, EmptyState, FormError, PageHeader, Spinner, useToast } from '../components/ui';
import { api } from '../lib/api';
import { relative } from '../lib/format';
import { useMyForms, when } from '../lib/forms';
import { errorMessage } from '../lib/rostering';
import { useMe } from '../lib/session';
import { FormBuilder, FormsLibrary, SentForms } from './FormsAdmin';

export function FormsPage() {
  const me = useMe();
  const manager = hasPermission(me.permissions, me.isOwner, 'forms.manage');
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab = manager && (requested === 'library' || requested === 'sent') ? requested : 'todo';
  const [building, setBuilding] = useState(false);

  return (
    <div className="page">
      <PageHeader
        eyebrow="Workspace"
        title="Forms"
        description="Questions from Lemon Fizz to answer, sometimes once for your whole business."
        actions={
          manager ? (
            <Button variant="primary" icon={<Plus />} onClick={() => setBuilding(true)}>
              New form
            </Button>
          ) : null
        }
      />
      {manager ? (
        <div className="segmented" role="tablist" aria-label="Section">
          {(
            [
              ['todo', 'For you'],
              ['library', 'Forms'],
              ['sent', 'Sent'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => setParams(key === 'todo' ? {} : { tab: key }, { replace: true })}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      {tab === 'todo' ? <ToDo /> : tab === 'library' ? <FormsLibrary /> : <SentForms />}
      <FormBuilder
        editing={building ? 'new' : null}
        onClose={() => {
          setBuilding(false);
          if (tab !== 'library') setParams({ tab: 'library' }, { replace: true });
        }}
      />
    </div>
  );
}

function statusOf(f: MyFormDto): { label: string; className: string } {
  if (!f.open) return { label: f.submittedAt ? 'Closed · answered' : 'Closed', className: 'pill' };
  if (f.submittedAt) return { label: 'Answered', className: 'pill pill-leaf' };
  if (closesSoon(f.closesAt)) return { label: 'Due soon', className: 'pill pill-danger' };
  return { label: 'To do', className: 'pill pill-lemon' };
}

function ToDo() {
  const list = useMyForms();
  if (list.isPending) return <Spinner />;
  if (!list.data?.length) {
    return (
      <div className="card">
        <EmptyState icon={<ClipboardList />} title="Nothing to fill in">
          <p>When Lemon Fizz sends you a form, it shows up here and you'll get a notification.</p>
        </EmptyState>
      </div>
    );
  }
  return (
    <ul className="stack" aria-label="Your forms" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
      {list.data.map((f) => {
        const status = statusOf(f);
        return (
          <li key={f.id}>
            <Link
              to={`/forms/${f.id}`}
              className="card stack link-card"
              style={{ '--gap': '0.35rem' } as React.CSSProperties}
            >
              <span className="row spread wrap">
                <strong>{f.title}</strong>
                <span className={status.className}>{status.label}</span>
              </span>
              <span className="small muted">
                {f.business ? `For ${f.business.name} · ` : ''}
                {f.questions.length} {f.questions.length === 1 ? 'question' : 'questions'}
                {f.closesAt ? ` · ${f.open ? 'closes' : 'closed'} ${when(f.closesAt)}` : ''}
                {f.submittedAt
                  ? ` · answered ${relative(f.submittedAt)}${f.business && f.submittedBy ? ` by ${f.submittedBy.name}` : ''}`
                  : ''}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

// ─── Filling in ──────────────────────────────────────────────────────────────

type Draft = Record<string, AnswerValue | undefined>;

export function QuestionField({
  question,
  value,
  onChange,
  error,
  disabled,
}: {
  question: Question;
  value: AnswerValue | undefined;
  onChange: (v: AnswerValue | undefined) => void;
  error?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const describedBy =
    [question.help ? `${id}-help` : null, error ? `${id}-error` : null].filter(Boolean).join(' ') ||
    undefined;
  const label = (
    <>
      {question.label}
      {question.required ? (
        <span className="required" aria-hidden="true">
          {' '}
          *
        </span>
      ) : null}
    </>
  );
  const help = question.help ? (
    <span id={`${id}-help`} className="hint">
      {question.help}
    </span>
  ) : null;
  const problem = error ? (
    <span id={`${id}-error`} className="field-error" role="alert">
      {error}
    </span>
  ) : null;
  const common = {
    id,
    disabled,
    'aria-describedby': describedBy,
    'aria-invalid': error ? true : undefined,
    'aria-required': question.required || undefined,
  };

  if (question.kind === 'yes_no' || question.kind === 'choice' || question.kind === 'choices') {
    const options = question.kind === 'yes_no' ? ['Yes', 'No'] : question.options;
    const many = question.kind === 'choices';
    const picked = (o: string) =>
      question.kind === 'yes_no'
        ? value === (o === 'Yes')
        : many
          ? Array.isArray(value) && value.includes(o)
          : value === o;
    const toggle = (o: string, on: boolean) => {
      if (question.kind === 'yes_no') return onChange(o === 'Yes');
      if (!many) return onChange(o);
      const list = Array.isArray(value) ? value : [];
      const next = on ? [...list, o] : list.filter((x) => x !== o);
      onChange(next.length ? next : undefined);
    };
    return (
      <fieldset className="field" aria-describedby={describedBy} aria-invalid={error ? true : undefined}>
        <legend>{label}</legend>
        {help}
        <div className="stack" style={{ '--gap': '0.35rem' } as React.CSSProperties}>
          {options.map((o) => (
            <label key={o} className="check">
              <input
                type={many ? 'checkbox' : 'radio'}
                name={id}
                disabled={disabled}
                checked={picked(o)}
                onChange={(e) => toggle(o, e.target.checked)}
              />
              <span>{o}</span>
            </label>
          ))}
        </div>
        {problem}
      </fieldset>
    );
  }

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {help}
      {question.kind === 'long_text' ? (
        <textarea
          {...common}
          className="textarea"
          rows={5}
          maxLength={5000}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <input
          {...common}
          className="input"
          type={question.kind === 'number' ? 'number' : question.kind === 'date' ? 'date' : 'text'}
          inputMode={question.kind === 'number' ? 'decimal' : undefined}
          maxLength={question.kind === 'short_text' ? 500 : undefined}
          value={value === undefined ? '' : String(value)}
          onChange={(e) => {
            const v = e.target.value;
            if (v === '') return onChange(undefined);
            onChange(question.kind === 'number' ? Number(v) : v);
          }}
        />
      )}
      {problem}
    </div>
  );
}

export function FormFillPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const form = useQuery({ queryKey: ['forms', 'response', id], queryFn: () => api.forms.get(id) });
  const [draft, setDraft] = useState<Draft>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (form.data) setDraft(form.data.answers ?? {});
  }, [form.data]);

  if (form.isPending) return <Spinner />;
  if (!form.data) {
    return (
      <div className="page">
        <EmptyState icon={<ClipboardList />} title="Form not found">
          <Link to="/forms">Back to forms</Link>
        </EmptyState>
      </div>
    );
  }
  const f = form.data;

  async function submit(e: FormEvent) {
    e.preventDefault();
    const checked = checkAnswers(f.questions, draft);
    if (!checked.ok) {
      setProblems(checked.problems);
      setError('Some answers need another look.');
      document.getElementById('form-error')?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    setProblems({});
    try {
      await api.forms.answer(f.id, checked.answers);
      await queryClient.invalidateQueries({ queryKey: ['forms'] });
      toast(f.submittedAt ? 'Answers updated' : 'Thanks, your answers are in');
      navigate('/forms');
    } catch (err) {
      if (err instanceof ApiError && err.body.details && typeof err.body.details === 'object') {
        setProblems(err.body.details as Record<string, string>);
      }
      setError(errorMessage(err, 'Could not send your answers.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page narrow">
      <Link to="/forms" className="back-link">
        <ArrowLeft aria-hidden="true" /> Forms
      </Link>
      <PageHeader
        title={f.title}
        description={[
          f.business ? `One answer for ${f.business.name}; anyone at the business can fill it in.` : null,
          f.closesAt ? `${f.open ? 'Closes' : 'Closed'} ${when(f.closesAt)}.` : null,
        ]
          .filter(Boolean)
          .join(' ')}
      />
      {f.description ? <p style={{ whiteSpace: 'pre-wrap' }}>{f.description}</p> : null}
      {f.submittedAt ? (
        <p className="notice" role="status">
          <CircleCheck aria-hidden="true" /> Answered {relative(f.submittedAt)}
          {f.submittedBy ? ` by ${f.submittedBy.name}` : ''}.
          {f.open ? ' You can change the answers until it closes.' : ''}
        </p>
      ) : null}
      <form className="card stack" onSubmit={submit} noValidate>
        <div id="form-error" tabIndex={-1}>
          <FormError message={error} />
        </div>
        {f.questions.map((q) => (
          <QuestionField
            key={q.id}
            question={q}
            value={draft[q.id]}
            error={problems[q.id]}
            disabled={!f.open}
            onChange={(v) => {
              setDraft((d) => ({ ...d, [q.id]: v }));
              setProblems(({ [q.id]: _, ...rest }) => rest);
            }}
          />
        ))}
        {f.open ? (
          <div className="row">
            <Button variant="primary" type="submit" busy={busy}>
              {f.submittedAt ? 'Update answers' : 'Send answers'}
            </Button>
          </div>
        ) : (
          <p className="small muted">This form has closed.</p>
        )}
      </form>
    </div>
  );
}
