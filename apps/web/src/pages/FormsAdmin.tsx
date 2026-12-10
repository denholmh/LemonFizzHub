import {
  answerText,
  type FormAssignmentDto,
  type FormDto,
  type FormRequest,
  newQuestionId,
  QUESTION_KIND_LABELS,
  QUESTION_KINDS,
  type QuestionInput,
  type QuestionKind,
  type ResponderKind,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ClipboardList,
  Download,
  Pencil,
  Plus,
  Send,
  Trash,
  X,
} from 'lucide-react';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { Link, useParams } from 'react-router';
import { AudiencePicker, type AudienceTarget, audienceWords } from '../components/AudiencePicker';
import {
  Button,
  Dialog,
  EmptyState,
  FormError,
  IconButton,
  PageHeader,
  Spinner,
  useToast,
} from '../components/ui';
import { api } from '../lib/api';
import { plural, relative } from '../lib/format';
import { formKeys, when } from '../lib/forms';
import { errorMessage } from '../lib/rostering';

/** Saves text as a file in the browser. */
function download(fileName: string, text: string, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportCsv(assignmentId: string) {
  const { fileName, csv } = await api.forms.export(assignmentId);
  download(fileName, csv);
}

// ─── Library ─────────────────────────────────────────────────────────────────

export function FormsLibrary() {
  const list = useQuery({ queryKey: formKeys.library, queryFn: api.forms.list });
  const queryClient = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState<FormDto | null>(null);
  const [sending, setSending] = useState<FormDto | null>(null);

  async function remove(f: FormDto) {
    if (!window.confirm(`Delete "${f.title}"? Forms already sent stay open, with their answers.`)) return;
    try {
      await api.forms.remove(f.id);
      await queryClient.invalidateQueries({ queryKey: ['forms'] });
      toast('Form deleted');
    } catch (err) {
      toast(errorMessage(err, 'Could not delete.'), 'error');
    }
  }

  if (list.isPending) return <Spinner />;
  if (!list.data?.length) {
    return (
      <div className="card">
        <EmptyState icon={<ClipboardList />} title="No forms yet">
          <p>
            Make a form once (a stocktake, insurance details, Christmas hours) and send it whenever you need
            it.
          </p>
        </EmptyState>
      </div>
    );
  }
  return (
    <section className="stack" aria-label="Forms">
      {list.data.map((f) => (
        <article key={f.id} className="card stack" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
          <div className="row spread wrap">
            <strong>{f.title}</strong>
            <span className="small muted">
              {plural(f.questions.length, 'question')} ·{' '}
              {f.sends ? `sent ${plural(f.sends, 'time')}` : 'not sent yet'}
            </span>
          </div>
          {f.description ? <span className="small muted">{f.description}</span> : null}
          <span className="small muted">
            Changed {relative(f.updatedAt)}
            {f.updatedBy ? ` by ${f.updatedBy.name}` : ''}
          </span>
          <div className="row wrap" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
            <Button size="sm" variant="primary" icon={<Send />} onClick={() => setSending(f)}>
              Send
            </Button>
            <Button size="sm" icon={<Pencil />} onClick={() => setEditing(f)}>
              Edit
            </Button>
            <Button size="sm" variant="ghost" icon={<Trash />} onClick={() => void remove(f)}>
              Delete
            </Button>
          </div>
        </article>
      ))}
      <FormBuilder editing={editing} onClose={() => setEditing(null)} />
      <SendForm form={sending} onClose={() => setSending(null)} />
    </section>
  );
}

// ─── Builder ─────────────────────────────────────────────────────────────────

type DraftQuestion = QuestionInput & { optionsText: string };

const blankQuestion = (kind: QuestionKind = 'short_text'): DraftQuestion => ({
  id: newQuestionId(),
  kind,
  label: '',
  help: '',
  required: false,
  options: [],
  optionsText: '',
});

export function FormBuilder({ editing, onClose }: { editing: FormDto | 'new' | null; onClose: () => void }) {
  const id = useId();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [questions, setQuestions] = useState<DraftQuestion[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!editing) return;
    setError(null);
    if (editing === 'new') {
      setTitle('');
      setDescription('');
      setQuestions([blankQuestion()]);
      return;
    }
    setTitle(editing.title);
    setDescription(editing.description ?? '');
    setQuestions(
      editing.questions.map((q) => ({ ...q, help: q.help ?? '', optionsText: q.options.join('\n') })),
    );
  }, [editing]);

  const change = (i: number, patch: Partial<DraftQuestion>) =>
    setQuestions((list) => list.map((q, j) => (j === i ? { ...q, ...patch } : q)));
  const move = (i: number, by: number) =>
    setQuestions((list) => {
      const next = [...list];
      const [q] = next.splice(i, 1);
      if (q) next.splice(i + by, 0, q);
      return next;
    });

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const request: FormRequest = {
      title,
      description,
      questions: questions.map(({ optionsText, ...q }) => ({
        ...q,
        options: optionsText
          .split('\n')
          .map((o) => o.trim())
          .filter(Boolean),
      })),
    };
    try {
      if (editing && editing !== 'new') await api.forms.update(editing.id, request);
      else await api.forms.create(request);
      await queryClient.invalidateQueries({ queryKey: ['forms'] });
      toast('Form saved');
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not save the form.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={editing !== null}
      onClose={onClose}
      wide
      title={editing && editing !== 'new' ? 'Edit form' : 'New form'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={`${id}-form`} busy={busy}>
            Save form
          </Button>
        </>
      }
    >
      <form id={`${id}-form`} className="stack" onSubmit={save}>
        <FormError message={error} />
        {editing && editing !== 'new' && editing.sends ? (
          <p className="small muted">
            Changes apply next time you send it; forms already sent keep their questions.
          </p>
        ) : null}
        <div className="field">
          <label htmlFor={`${id}-title`}>Title</label>
          <input
            id={`${id}-title`}
            className="input"
            maxLength={120}
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor={`${id}-desc`}>What it's for (optional)</label>
          <textarea
            id={`${id}-desc`}
            className="textarea"
            rows={2}
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>

        <ol className="question-list" aria-label="Questions">
          {questions.map((q, i) => {
            const qid = `${id}-q${q.id}`;
            const choices = q.kind === 'choice' || q.kind === 'choices';
            return (
              <li
                key={q.id}
                className="question-card stack"
                style={{ '--gap': '0.6rem' } as React.CSSProperties}
              >
                <div className="row spread">
                  <strong>Question {i + 1}</strong>
                  <span className="row" style={{ '--gap': '0.2rem' } as React.CSSProperties}>
                    <IconButton
                      label={`Move question ${i + 1} up`}
                      size="sm"
                      disabled={i === 0}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp />
                    </IconButton>
                    <IconButton
                      label={`Move question ${i + 1} down`}
                      size="sm"
                      disabled={i === questions.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown />
                    </IconButton>
                    <IconButton
                      label={`Remove question ${i + 1}`}
                      size="sm"
                      disabled={questions.length === 1}
                      onClick={() => setQuestions((list) => list.filter((_, j) => j !== i))}
                    >
                      <X />
                    </IconButton>
                  </span>
                </div>
                <div className="row wrap" style={{ alignItems: 'flex-end' }}>
                  <div className="field grow">
                    <label htmlFor={`${qid}-label`}>Question</label>
                    <input
                      id={`${qid}-label`}
                      className="input"
                      maxLength={200}
                      required
                      value={q.label}
                      onChange={(e) => change(i, { label: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`${qid}-kind`}>Answer</label>
                    <select
                      id={`${qid}-kind`}
                      className="select"
                      value={q.kind}
                      onChange={(e) => change(i, { kind: e.target.value as QuestionKind })}
                    >
                      {QUESTION_KINDS.map((k) => (
                        <option key={k} value={k}>
                          {QUESTION_KIND_LABELS[k]}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                {choices ? (
                  <div className="field">
                    <label htmlFor={`${qid}-options`}>Options, one per line</label>
                    <textarea
                      id={`${qid}-options`}
                      className="textarea"
                      rows={3}
                      value={q.optionsText}
                      onChange={(e) => change(i, { optionsText: e.target.value })}
                    />
                  </div>
                ) : null}
                <div className="field">
                  <label htmlFor={`${qid}-help`}>Hint (optional)</label>
                  <input
                    id={`${qid}-help`}
                    className="input"
                    maxLength={300}
                    value={q.help ?? ''}
                    onChange={(e) => change(i, { help: e.target.value })}
                  />
                </div>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={q.required ?? false}
                    onChange={(e) => change(i, { required: e.target.checked })}
                  />
                  <span>Must be answered</span>
                </label>
              </li>
            );
          })}
        </ol>
        <div>
          <Button
            icon={<Plus />}
            disabled={questions.length >= 50}
            onClick={() => setQuestions((l) => [...l, blankQuestion()])}
          >
            Add a question
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// ─── Sending ─────────────────────────────────────────────────────────────────

function SendForm({ form, onClose }: { form: FormDto | null; onClose: () => void }) {
  const id = useId();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [audience, setAudience] = useState<AudienceTarget[]>([]);
  const [responder, setResponder] = useState<ResponderKind>('person');
  const [later, setLater] = useState(false);
  const [opensAt, setOpensAt] = useState('');
  const [closesAt, setClosesAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!form) return;
    setAudience([]);
    setResponder('person');
    setLater(false);
    setOpensAt('');
    setClosesAt('');
    setError(null);
  }, [form]);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    if (!audience.length) return setError('Choose who it goes to.');
    if (later && !opensAt) return setError('Choose when to send it.');
    setBusy(true);
    setError(null);
    try {
      const sent = await api.forms.send(form.id, {
        audience: audience.map((t) => ({ kind: t.kind, id: t.id })),
        responder,
        opensAt: later && opensAt ? new Date(opensAt).toISOString() : null,
        closesAt: closesAt ? new Date(closesAt).toISOString() : null,
      });
      await queryClient.invalidateQueries({ queryKey: ['forms'] });
      toast(
        sent.state === 'scheduled'
          ? `Scheduled for ${when(sent.opensAt)}`
          : `Sent to ${plural(sent.expected, responder === 'business' ? 'business' : 'person')}`,
      );
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not send the form.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={form !== null}
      onClose={onClose}
      wide
      title={form ? `Send "${form.title}"` : 'Send'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={`${id}-form`} icon={<Send />} busy={busy}>
            {later ? 'Schedule' : 'Send now'}
          </Button>
        </>
      }
    >
      <form id={`${id}-form`} className="stack" onSubmit={send}>
        <FormError message={error} />
        <AudiencePicker value={audience} onChange={setAudience} />
        <fieldset className="field">
          <legend>Who answers</legend>
          <label className="check">
            <input
              type="radio"
              name={`${id}-who`}
              checked={responder === 'person'}
              onChange={() => setResponder('person')}
            />
            <span>Each person</span>
          </label>
          <label className="check">
            <input
              type="radio"
              name={`${id}-who`}
              checked={responder === 'business'}
              onChange={() => setResponder('business')}
            />
            <span>One answer per business (anyone at the business can give it)</span>
          </label>
        </fieldset>
        <label className="check">
          <input type="checkbox" checked={later} onChange={(e) => setLater(e.target.checked)} />
          <span>Send it later</span>
        </label>
        <div className="row wrap">
          {later ? (
            <div className="field">
              <label htmlFor={`${id}-opens`}>Send at</label>
              <input
                id={`${id}-opens`}
                className="input"
                type="datetime-local"
                value={opensAt}
                onChange={(e) => setOpensAt(e.target.value)}
              />
            </div>
          ) : null}
          <div className="field">
            <label htmlFor={`${id}-closes`}>Answers close (optional)</label>
            <input
              id={`${id}-closes`}
              className="input"
              type="datetime-local"
              value={closesAt}
              onChange={(e) => setClosesAt(e.target.value)}
              aria-describedby={`${id}-closes-hint`}
            />
            <span id={`${id}-closes-hint`} className="hint">
              People who haven't answered get a reminder the day before.
            </span>
          </div>
        </div>
      </form>
    </Dialog>
  );
}

// ─── Sent ────────────────────────────────────────────────────────────────────

const STATE_PILL: Record<FormAssignmentDto['state'], string> = {
  scheduled: 'pill pill-lemon',
  open: 'pill pill-leaf',
  closed: 'pill',
};

export function SentForms() {
  const list = useQuery({ queryKey: formKeys.sent, queryFn: api.forms.sent });
  const queryClient = useQueryClient();
  const toast = useToast();

  async function act(a: FormAssignmentDto, action: 'close' | 'cancel') {
    const question =
      action === 'close'
        ? `Close "${a.title}" now? Nobody can answer after that.`
        : `Call off "${a.title}"? It hasn't gone out yet.`;
    if (!window.confirm(question)) return;
    try {
      if (action === 'close') await api.forms.close(a.id);
      else await api.forms.cancel(a.id);
      await queryClient.invalidateQueries({ queryKey: ['forms'] });
      toast(action === 'close' ? 'Closed' : 'Called off');
    } catch (err) {
      toast(errorMessage(err, 'Could not do that.'), 'error');
    }
  }

  if (list.isPending) return <Spinner />;
  if (!list.data?.length) {
    return (
      <div className="card">
        <EmptyState icon={<Send />} title="Nothing sent yet">
          <p>Forms you send show up here, with how many have answered.</p>
        </EmptyState>
      </div>
    );
  }
  return (
    <section className="stack" aria-label="Sent forms">
      {list.data.map((a) => (
        <article key={a.id} className="card stack" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
          <div className="row spread wrap">
            <strong>{a.title}</strong>
            <span className={STATE_PILL[a.state]}>
              {a.state === 'scheduled' ? `Sends ${when(a.opensAt)}` : a.state === 'open' ? 'Open' : 'Closed'}
            </span>
          </div>
          <span className="small muted">
            To {audienceWords(a.audience)}
            {a.responder === 'business' ? ' · one answer per business' : ''}
            {a.closesAt ? ` · ${a.state === 'closed' ? 'closed' : 'closes'} ${when(a.closesAt)}` : ''}
          </span>
          {a.state !== 'scheduled' ? (
            <span className="small">
              {a.answered} of {plural(a.expected, a.responder === 'business' ? 'business' : 'person')}{' '}
              answered
            </span>
          ) : null}
          <div className="row wrap" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
            {a.state !== 'scheduled' ? (
              <>
                <Link className="btn btn-secondary btn-sm" to={`/forms/sent/${a.id}`}>
                  See answers
                </Link>
                <Button
                  size="sm"
                  icon={<Download />}
                  onClick={() => void exportCsv(a.id).catch(() => toast('Could not export.', 'error'))}
                >
                  Export CSV
                </Button>
              </>
            ) : null}
            {a.state === 'open' ? (
              <Button size="sm" variant="ghost" onClick={() => void act(a, 'close')}>
                Close now
              </Button>
            ) : null}
            {a.state === 'scheduled' ? (
              <Button size="sm" variant="ghost" icon={<Trash />} onClick={() => void act(a, 'cancel')}>
                Call off
              </Button>
            ) : null}
          </div>
        </article>
      ))}
    </section>
  );
}

export function FormResponsesPage() {
  const { id = '' } = useParams();
  const toast = useToast();
  const data = useQuery({ queryKey: ['forms', 'responses', id], queryFn: () => api.forms.responses(id) });

  if (data.isPending) return <Spinner />;
  if (!data.data) {
    return (
      <div className="page">
        <EmptyState icon={<ClipboardList />} title="Form not found">
          <Link to="/forms?tab=sent">Back to sent forms</Link>
        </EmptyState>
      </div>
    );
  }
  const { assignment: a, questions, responses } = data.data;
  const who = a.responder === 'business' ? 'Business' : 'Person';
  return (
    <div className="page">
      <Link to="/forms?tab=sent" className="back-link">
        <ArrowLeft aria-hidden="true" /> Sent forms
      </Link>
      <PageHeader
        title={a.title}
        description={`${a.answered} of ${plural(a.expected, a.responder === 'business' ? 'business' : 'person')} answered · to ${audienceWords(a.audience)}`}
        actions={
          <Button
            icon={<Download />}
            onClick={() => void exportCsv(a.id).catch(() => toast('Could not export.', 'error'))}
          >
            Export CSV
          </Button>
        }
      />
      <div className="card table-scroll">
        <table className="table">
          <caption className="visually-hidden">Answers to {a.title}</caption>
          <thead>
            <tr>
              <th scope="col">{who}</th>
              <th scope="col">Answered</th>
              {questions.map((q) => (
                <th key={q.id} scope="col">
                  {q.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {responses.map((r) => (
              <tr key={r.responder.id}>
                <th scope="row">{r.responder.name}</th>
                <td className="small">
                  {r.submittedAt ? (
                    <>
                      {relative(r.submittedAt)}
                      {a.responder === 'business' && r.submittedBy ? (
                        <span className="muted"> by {r.submittedBy.name}</span>
                      ) : null}
                    </>
                  ) : (
                    <span className="muted">Not yet</span>
                  )}
                </td>
                {questions.map((q) => (
                  <td key={q.id} style={{ whiteSpace: q.kind === 'long_text' ? 'pre-wrap' : undefined }}>
                    {answerText(q, r.answers?.[q.id])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
