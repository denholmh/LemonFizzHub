import {
  hasPermission,
  type MyTaskDto,
  newQuestionId,
  type ResponderKind,
  type TaskDto,
  taskDueSoon,
  taskProgressWords,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ListChecks, Pencil, Plus, Trash, Users, X } from 'lucide-react';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  AudiencePicker,
  type AudienceTarget,
  audienceRequest,
  audienceWords,
} from '../components/AudiencePicker';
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
import { when } from '../lib/forms';
import { errorMessage } from '../lib/rostering';
import { useMe } from '../lib/session';

export const taskKeys = { mine: ['tasks', 'mine'] as const, sent: ['tasks', 'sent'] as const };
export const useMyTasks = () => useQuery({ queryKey: taskKeys.mine, queryFn: api.tasks.mine });
export const tasksToDo = (list: MyTaskDto[] | undefined) => (list ?? []).filter((t) => !t.completedAt);

export function TasksPage() {
  const me = useMe();
  const manager = hasPermission(me.permissions, me.isOwner, 'forms.manage');
  const [params, setParams] = useSearchParams();
  const tab = manager && params.get('tab') === 'sent' ? 'sent' : 'todo';
  const [editing, setEditing] = useState<TaskDto | 'new' | null>(null);

  return (
    <div className="page">
      <PageHeader
        eyebrow="Workspace"
        title="Tasks"
        description="Things to do for Lemon Fizz, some with a checklist. Tick them off as you go."
        actions={
          manager ? (
            <Button variant="primary" icon={<Plus />} onClick={() => setEditing('new')}>
              New task
            </Button>
          ) : null
        }
      />
      {manager ? (
        <div className="segmented" role="tablist" aria-label="Section">
          {(
            [
              ['todo', 'For you'],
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
      {tab === 'todo' ? <MyTasks /> : <SentTasks onEdit={setEditing} />}
      <TaskEditor
        editing={editing}
        onClose={() => setEditing(null)}
        onCreated={() => setParams({ tab: 'sent' }, { replace: true })}
      />
    </div>
  );
}

// ─── For you ─────────────────────────────────────────────────────────────────

function MyTasks() {
  const list = useMyTasks();
  if (list.isPending) return <Spinner />;
  const open = (list.data ?? []).filter((t) => !t.completedAt);
  const done = (list.data ?? []).filter((t) => t.completedAt);
  if (open.length === 0 && done.length === 0) {
    return (
      <div className="card">
        <EmptyState icon={<ListChecks />} title="Nothing to do">
          <p>Tasks from Lemon Fizz show up here, and you'll get a notification.</p>
        </EmptyState>
      </div>
    );
  }
  return (
    <div className="stack">
      {open.length ? (
        <section className="stack" aria-label="To do">
          {open.map((t) => (
            <TaskCard key={t.id} task={t} />
          ))}
        </section>
      ) : (
        <p className="notice">All done. Nice work.</p>
      )}
      {done.length ? (
        <section className="stack" aria-labelledby="done-heading">
          <h2 id="done-heading" className="section-title">
            Done recently
          </h2>
          {done.map((t) => (
            <TaskCard key={t.id} task={t} />
          ))}
        </section>
      ) : null}
    </div>
  );
}

function TaskCard({ task: t }: { task: MyTaskDto }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  async function tick(itemId: string | null, done: boolean) {
    setBusy(itemId ?? 'task');
    try {
      const saved = await api.tasks.check(t.id, itemId, done);
      queryClient.setQueryData<MyTaskDto[]>(taskKeys.mine, (list) =>
        list?.map((x) => (x.id === saved.id ? saved : x)),
      );
      if (saved.completedAt && !t.completedAt) toast(`Done: ${t.title}`);
    } catch (err) {
      toast(errorMessage(err, 'Could not save that.'), 'error');
    } finally {
      setBusy(null);
      void queryClient.invalidateQueries({ queryKey: ['tasks'] });
    }
  }

  const progress = taskProgressWords(t);
  const meta = [
    t.business ? `For ${t.business.name}` : null,
    t.dueAt ? `Due ${when(t.dueAt)}` : null,
    progress || null,
    t.completedAt
      ? `Done ${relative(t.completedAt)}${t.completedBy ? ` by ${t.completedBy.name}` : ''}`
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <article className={t.completedAt ? 'card stack task-card done' : 'card stack task-card'}>
      <div className="row spread wrap">
        <h3 className="task-title">{t.title}</h3>
        {t.completedAt ? (
          <span className="pill pill-leaf">Done</span>
        ) : taskDueSoon(t) ? (
          <span className="pill pill-danger">Due soon</span>
        ) : null}
      </div>
      {meta ? <span className="small muted">{meta}</span> : null}
      {t.description ? <p style={{ whiteSpace: 'pre-wrap' }}>{t.description}</p> : null}
      {t.items.length ? (
        <ul className="checklist" aria-label={`Steps for ${t.title}`}>
          {t.items.map((i) => (
            <li key={i.id}>
              <label className="check">
                <input
                  type="checkbox"
                  checked={t.done.includes(i.id)}
                  disabled={busy !== null}
                  onChange={(e) => void tick(i.id, e.target.checked)}
                />
                <span>{i.label}</span>
              </label>
            </li>
          ))}
        </ul>
      ) : (
        <label className="check">
          <input
            type="checkbox"
            checked={t.completedAt !== null}
            disabled={busy !== null}
            onChange={(e) => void tick(null, e.target.checked)}
          />
          <span>Done</span>
        </label>
      )}
    </article>
  );
}

// ─── Sent ────────────────────────────────────────────────────────────────────

function SentTasks({ onEdit }: { onEdit: (t: TaskDto) => void }) {
  const list = useQuery({ queryKey: taskKeys.sent, queryFn: api.tasks.list });
  const queryClient = useQueryClient();
  const toast = useToast();
  const [progressOf, setProgressOf] = useState<TaskDto | null>(null);

  async function remove(t: TaskDto) {
    if (!window.confirm(`Delete "${t.title}"? It disappears from everyone's tasks.`)) return;
    try {
      await api.tasks.remove(t.id);
      await queryClient.invalidateQueries({ queryKey: ['tasks'] });
      toast('Task deleted');
    } catch (err) {
      toast(errorMessage(err, 'Could not delete.'), 'error');
    }
  }

  if (list.isPending) return <Spinner />;
  if (!list.data?.length) {
    return (
      <div className="card">
        <EmptyState icon={<ListChecks />} title="No tasks sent yet">
          <p>Tasks you send show up here, with who has finished them.</p>
        </EmptyState>
      </div>
    );
  }
  return (
    <section className="stack" aria-label="Sent tasks">
      {list.data.map((t) => (
        <article key={t.id} className="card stack" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
          <div className="row spread wrap">
            <strong>{t.title}</strong>
            <span className={t.completed === t.assigned && t.assigned > 0 ? 'pill pill-leaf' : 'pill'}>
              {t.completed} of {plural(t.assigned, t.responder === 'business' ? 'business' : 'person')} done
            </span>
          </div>
          <span className="small muted">
            To {audienceWords(t.audience)}
            {t.responder === 'business' ? ' · once per business' : ''}
            {t.items.length ? ` · ${plural(t.items.length, 'step')}` : ''}
            {t.dueAt ? ` · due ${when(t.dueAt)}` : ''}
            {t.autoAdd ? ' · newcomers get it too' : ''}
          </span>
          <div className="row wrap" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
            <Button size="sm" icon={<Users />} onClick={() => setProgressOf(t)}>
              Who's done it
            </Button>
            <Button size="sm" icon={<Pencil />} onClick={() => onEdit(t)}>
              Edit
            </Button>
            <Button size="sm" variant="ghost" icon={<Trash />} onClick={() => void remove(t)}>
              Delete
            </Button>
          </div>
        </article>
      ))}
      <Progress task={progressOf} onClose={() => setProgressOf(null)} />
    </section>
  );
}

function Progress({ task, onClose }: { task: TaskDto | null; onClose: () => void }) {
  const data = useQuery({
    queryKey: ['tasks', 'progress', task?.id],
    queryFn: () => api.tasks.progress(task?.id ?? ''),
    enabled: task !== null,
  });
  return (
    <Dialog open={task !== null} onClose={onClose} title={task ? task.title : 'Progress'} wide>
      {data.isPending ? (
        <Spinner />
      ) : (
        <table className="table">
          <caption className="visually-hidden">Who has done {task?.title}</caption>
          <thead>
            <tr>
              <th scope="col">{task?.responder === 'business' ? 'Business' : 'Person'}</th>
              {task?.items.length ? <th scope="col">Steps</th> : null}
              <th scope="col">Done</th>
            </tr>
          </thead>
          <tbody>
            {data.data?.rows.map((r) => (
              <tr key={r.assignee.id}>
                <th scope="row">{r.assignee.name}</th>
                {task?.items.length ? (
                  <td>
                    {task.items.filter((i) => r.done.includes(i.id)).length} of {task.items.length}
                  </td>
                ) : null}
                <td>
                  {r.completedAt ? (
                    <>
                      {relative(r.completedAt)}
                      {task?.responder === 'business' && r.completedBy ? (
                        <span className="muted"> by {r.completedBy.name}</span>
                      ) : null}
                    </>
                  ) : (
                    <span className="muted">Not yet</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Dialog>
  );
}

// ─── New and edit ────────────────────────────────────────────────────────────

const localInput = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

function TaskEditor({
  editing,
  onClose,
  onCreated,
}: {
  editing: TaskDto | 'new' | null;
  onClose: () => void;
  onCreated: () => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [items, setItems] = useState<{ id: string; label: string }[]>([]);
  const [dueAt, setDueAt] = useState('');
  const [audience, setAudience] = useState<AudienceTarget[]>([]);
  const [responder, setResponder] = useState<ResponderKind>('person');
  const [autoAdd, setAutoAdd] = useState(false);
  const [newcomersOnly, setNewcomersOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isNew = editing === 'new';

  useEffect(() => {
    if (!editing) return;
    setError(null);
    if (editing === 'new') {
      setTitle('');
      setDescription('');
      setItems([]);
      setDueAt('');
      setAudience([]);
      setResponder('person');
      setAutoAdd(false);
      setNewcomersOnly(false);
      return;
    }
    setAutoAdd(editing.autoAdd);
    setTitle(editing.title);
    setDescription(editing.description ?? '');
    setItems(editing.items);
    setDueAt(localInput(editing.dueAt));
  }, [editing]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!editing) return;
    if (isNew && !audience.length) return setError('Choose who it goes to.');
    setBusy(true);
    setError(null);
    const details = {
      title,
      description,
      items: items.filter((i) => i.label.trim()),
      dueAt: dueAt ? new Date(dueAt).toISOString() : null,
    };
    try {
      if (editing === 'new') {
        const sent = await api.tasks.create({
          ...details,
          audience: audienceRequest(audience),
          responder,
          autoAdd,
          newcomersOnly: autoAdd && newcomersOnly,
        });
        toast(
          autoAdd && newcomersOnly
            ? 'Saved: people who join from now will get it'
            : `Sent to ${plural(sent.assigned, responder === 'business' ? 'business' : 'person')}`,
        );
        onCreated();
      } else {
        await api.tasks.update(editing.id, { ...details, autoAdd });
        toast('Task saved');
      }
      await queryClient.invalidateQueries({ queryKey: ['tasks'] });
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not save the task.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={editing !== null}
      onClose={onClose}
      wide
      title={isNew ? 'New task' : 'Edit task'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={`${id}-form`} busy={busy}>
            {isNew && !(autoAdd && newcomersOnly) ? 'Send task' : 'Save task'}
          </Button>
        </>
      }
    >
      <form id={`${id}-form`} className="stack" onSubmit={save}>
        <FormError message={error} />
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
          <label htmlFor={`${id}-desc`}>Details (optional)</label>
          <textarea
            id={`${id}-desc`}
            className="textarea"
            rows={3}
            maxLength={2000}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
        <fieldset className="field">
          <legend>Checklist (optional)</legend>
          {items.length ? (
            <ol
              className="stack"
              style={{ '--gap': '0.4rem', paddingLeft: '1.25rem' } as React.CSSProperties}
            >
              {items.map((item, i) => (
                <li key={item.id}>
                  <div className="row" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
                    <label htmlFor={`${id}-step-${item.id}`} className="visually-hidden">
                      Step {i + 1}
                    </label>
                    <input
                      id={`${id}-step-${item.id}`}
                      className="input grow"
                      maxLength={200}
                      value={item.label}
                      onChange={(e) =>
                        setItems((list) =>
                          list.map((x) => (x.id === item.id ? { ...x, label: e.target.value } : x)),
                        )
                      }
                    />
                    <IconButton
                      label={`Remove step ${i + 1}`}
                      size="sm"
                      onClick={() => setItems((list) => list.filter((x) => x.id !== item.id))}
                    >
                      <X />
                    </IconButton>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="small muted">No steps: people tick the whole task when it's done.</p>
          )}
          <div>
            <Button
              size="sm"
              icon={<Plus />}
              disabled={items.length >= 30}
              onClick={() => setItems((list) => [...list, { id: newQuestionId(), label: '' }])}
            >
              Add a step
            </Button>
          </div>
        </fieldset>
        <div className="field">
          <label htmlFor={`${id}-due`}>Due (optional)</label>
          <input
            id={`${id}-due`}
            className="input"
            type="datetime-local"
            value={dueAt}
            onChange={(e) => setDueAt(e.target.value)}
            aria-describedby={`${id}-due-hint`}
          />
          <span id={`${id}-due-hint`} className="hint">
            Anyone who hasn't finished gets a reminder the day before.
          </span>
        </div>
        {isNew ? (
          <>
            <AudiencePicker value={audience} onChange={setAudience} />
            <fieldset className="field">
              <legend>Who does it</legend>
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
                <span>Once per business (anyone at the business can tick it off)</span>
              </label>
            </fieldset>
            <fieldset className="field stack" style={{ '--gap': '0.35rem' } as React.CSSProperties}>
              <legend>Newcomers</legend>
              <label className="check">
                <input type="checkbox" checked={autoAdd} onChange={(e) => setAutoAdd(e.target.checked)} />
                <span>Also give it to people who join later, such as a shop's onboarding checklist</span>
              </label>
              {autoAdd ? (
                <>
                  <label className="check">
                    <input
                      type="radio"
                      name={`${id}-now`}
                      checked={!newcomersOnly}
                      onChange={() => setNewcomersOnly(false)}
                    />
                    <span>Send it now to everyone already included too</span>
                  </label>
                  <label className="check">
                    <input
                      type="radio"
                      name={`${id}-now`}
                      checked={newcomersOnly}
                      onChange={() => setNewcomersOnly(true)}
                    />
                    <span>Only people who join from now</span>
                  </label>
                  <span className="hint">
                    Newcomers get it within a few minutes of joining a business, or of their business starting
                    at the shop; for an agreement type, as soon as their business gets that agreement.
                  </span>
                </>
              ) : null}
            </fieldset>
          </>
        ) : (
          <>
            <p className="small muted">
              It stays with the people it went to. Ticks on steps you remove are dropped.
            </p>
            <label className="check">
              <input type="checkbox" checked={autoAdd} onChange={(e) => setAutoAdd(e.target.checked)} />
              <span>Keep giving it to people who join later</span>
            </label>
          </>
        )}
      </form>
    </Dialog>
  );
}
