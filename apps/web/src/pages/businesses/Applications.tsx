import { type AcceptResultDto, type ApplicationDto, dayLabel } from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Clock, Inbox, X } from 'lucide-react';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { Link } from 'react-router';
import { Button, Dialog, EmptyState, FormError, PageHeader, Spinner, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { shortTime } from '../../lib/format';
import { useShops } from '../../lib/queries';
import { errorMessage, today } from '../../lib/rostering';

export const applicationKeys = {
  all: ['applications'] as const,
  list: (status: string) => ['applications', status] as const,
};

/** People applying to join: accept (which sets the business up) or decline. */
export function ApplicationsPage() {
  const [tab, setTab] = useState<'new' | 'waiting' | 'all'>('new');
  const list = useQuery({ queryKey: applicationKeys.list(tab), queryFn: () => api.applications.list(tab) });
  const [accepting, setAccepting] = useState<ApplicationDto | null>(null);
  const [declining, setDeclining] = useState<ApplicationDto | null>(null);
  const [result, setResult] = useState<AcceptResultDto | null>(null);
  const queryClient = useQueryClient();
  const toast = useToast();

  async function toWaitingList(a: ApplicationDto) {
    try {
      await api.applications.wait(a.id);
      await queryClient.invalidateQueries({ queryKey: applicationKeys.all });
      toast(`${a.businessName} is on the waiting list`);
    } catch (err) {
      toast(errorMessage(err, 'Could not move it.'), 'error');
    }
  }

  return (
    <div className="page">
      <PageHeader
        eyebrow="Manage"
        title="Applications"
        description="People applying to join, from the form at /apply (the website can link to it). Accepting sets the business up: its login, shops, chats and a draft agreement to sign, which brings its onboarding."
      />
      <div className="segmented" role="tablist" aria-label="Which applications">
        {(['new', 'waiting', 'all'] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {t === 'new' ? 'New' : t === 'waiting' ? 'Waiting list' : 'All'}
          </button>
        ))}
      </div>
      {list.isPending ? (
        <Spinner />
      ) : list.isError ? (
        <p className="muted">{errorMessage(list.error, 'Could not load the applications.')}</p>
      ) : list.data.length === 0 ? (
        <div className="card">
          <EmptyState
            icon={<Inbox />}
            title={tab === 'new' ? 'No applications waiting' : 'No applications yet'}
          >
            New ones appear here, and you're told when one arrives.
          </EmptyState>
        </div>
      ) : (
        <div className="stack">
          {list.data.map((a) => (
            <article key={a.id} className="card stack" style={{ '--gap': '0.5rem' } as React.CSSProperties}>
              <div className="card-header" style={{ marginBottom: 0 }}>
                <h2>
                  {a.businessName}
                  {a.craft ? <span className="muted small"> · {a.craft}</span> : null}
                </h2>
                <span
                  className={
                    a.status === 'new'
                      ? 'pill pill-lemon'
                      : a.status === 'accepted'
                        ? 'pill pill-leaf'
                        : 'pill'
                  }
                >
                  {a.status === 'new'
                    ? `Applied ${shortTime(a.createdAt)}`
                    : a.status === 'accepted'
                      ? 'Accepted'
                      : 'Declined'}
                </span>
              </div>
              <p className="small">
                {a.contactName} · <a href={`mailto:${a.email}`}>{a.email}</a>
                {a.phone ? ` · ${a.phone}` : ''}
              </p>
              <p className="small muted">
                {[
                  a.shops.length ? `Shops: ${a.shops.map((s) => s.name).join(', ')}` : 'No shop chosen',
                  a.agreementType ? `Wants: ${a.agreementType.name}` : null,
                  a.startsOn ? `From ${dayLabel(a.startsOn)}` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {a.links ? <p className="small">Links: {a.links}</p> : null}
              {a.message ? <p className="apply-message">{a.message}</p> : null}
              {a.status === 'new' || a.status === 'waiting' ? (
                <div className="row wrap">
                  <Button variant="primary" icon={<Check />} onClick={() => setAccepting(a)}>
                    {a.status === 'waiting' ? 'Offer a space and set up' : 'Accept and set up'}
                  </Button>
                  {a.status === 'new' ? (
                    <Button icon={<Clock />} onClick={() => void toWaitingList(a)}>
                      Waiting list
                    </Button>
                  ) : null}
                  <Button icon={<X />} onClick={() => setDeclining(a)}>
                    Decline
                  </Button>
                </div>
              ) : a.business ? (
                <p className="small">
                  Now <Link to={`/businesses/${a.business.id}`}>{a.business.name}</Link>
                  {a.decidedBy ? `, accepted by ${a.decidedBy.name}` : ''}
                </p>
              ) : a.decidedBy ? (
                <p className="small muted">Declined by {a.decidedBy.name}</p>
              ) : null}
            </article>
          ))}
        </div>
      )}
      <AcceptDialog application={accepting} onClose={() => setAccepting(null)} onDone={setResult} />
      <DeclineDialog application={declining} onClose={() => setDeclining(null)} />
      <Dialog
        open={!!result}
        onClose={() => setResult(null)}
        title={`${result?.business.name ?? ''} is set up`}
      >
        <ul className="plain-list">
          {(result?.steps ?? []).map((s) => (
            <li key={s.step} className={s.ok ? 'signed-line' : 'text-danger'}>
              {s.ok ? '✓' : '✗'} {s.step}
              {s.message ? <span className="small"> ({s.message})</span> : null}
            </li>
          ))}
        </ul>
        {result ? (
          <p>
            <Link to={`/businesses/${result.business.id}`}>Open {result.business.name}</Link>
            {result.steps.some((s) => !s.ok) ? ' to finish what didn’t go through.' : '.'}
          </p>
        ) : null}
      </Dialog>
    </div>
  );
}

function AcceptDialog({
  application: a,
  onClose,
  onDone,
}: {
  application: ApplicationDto | null;
  onClose: () => void;
  onDone: (r: AcceptResultDto) => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const shops = useShops();
  const types = useQuery({
    queryKey: ['agreements', 'type-names'],
    queryFn: api.agreements.typeNames,
    enabled: !!a,
  });
  const [name, setName] = useState('');
  const [craft, setCraft] = useState('');
  const [shopIds, setShopIds] = useState<string[]>([]);
  const [contactName, setContactName] = useState('');
  const [email, setEmail] = useState('');
  const [typeId, setTypeId] = useState('');
  const [agreementShop, setAgreementShop] = useState('');
  const [startsOn, setStartsOn] = useState(today());
  const [askToSign, setAskToSign] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!a) return;
    setName(a.businessName);
    setCraft(a.craft ?? '');
    setShopIds(a.shops.map((s) => s.id));
    setContactName(a.contactName);
    setEmail(a.email);
    setTypeId(a.agreementType?.id ?? '');
    setAgreementShop(a.shops[0]?.id ?? '');
    setStartsOn(a.startsOn && a.startsOn > today() ? a.startsOn : today());
    setAskToSign(true);
    setError(null);
  }, [a]);

  async function accept(e: FormEvent) {
    e.preventDefault();
    if (!a) return;
    if (typeId && !agreementShop) return setError('Choose the shop for the agreement.');
    setBusy(true);
    setError(null);
    try {
      const result = await api.applications.accept(a.id, {
        name,
        craft,
        shopIds: [...new Set([...shopIds, ...(typeId ? [agreementShop] : [])])],
        contactName,
        email,
        agreement: typeId ? { shopId: agreementShop, typeId, startsOn, askToSign } : null,
      });
      await queryClient.invalidateQueries({ queryKey: applicationKeys.all });
      await queryClient.invalidateQueries({ queryKey: ['businesses'] });
      onClose();
      onDone(result);
    } catch (err) {
      setError(errorMessage(err, 'Could not set the business up.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={!!a}
      onClose={onClose}
      wide
      title={`Accept ${a?.businessName ?? ''}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={`${id}-form`} variant="primary" icon={<Check />} busy={busy}>
            Accept and set up
          </Button>
        </>
      }
    >
      <form id={`${id}-form`} className="stack" onSubmit={accept}>
        <div className="row wrap" style={{ alignItems: 'flex-end' }}>
          <div className="field grow">
            <label htmlFor={`${id}-name`}>Business name</label>
            <input
              id={`${id}-name`}
              className="input"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="field grow">
            <label htmlFor={`${id}-craft`}>Makes</label>
            <input
              id={`${id}-craft`}
              className="input"
              value={craft}
              onChange={(e) => setCraft(e.target.value)}
            />
          </div>
        </div>
        <fieldset className="field">
          <legend>Trades at</legend>
          <div className="row wrap">
            {(shops.data ?? []).map((s) => (
              <label key={s.id} className="check">
                <input
                  type="checkbox"
                  checked={shopIds.includes(s.id)}
                  onChange={(e) =>
                    setShopIds((ids) => (e.target.checked ? [...ids, s.id] : ids.filter((x) => x !== s.id)))
                  }
                />
                <span>{s.name}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <div className="row wrap" style={{ alignItems: 'flex-end' }}>
          <div className="field grow">
            <label htmlFor={`${id}-contact`}>Their login: name</label>
            <input
              id={`${id}-contact`}
              className="input"
              required
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
            />
          </div>
          <div className="field grow">
            <label htmlFor={`${id}-email`}>Email</label>
            <input
              id={`${id}-email`}
              className="input"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
        </div>
        <fieldset className="field stack" style={{ '--gap': '0.5rem' } as React.CSSProperties}>
          <legend>Agreement</legend>
          <div className="row wrap" style={{ alignItems: 'flex-end' }}>
            <div className="field">
              <label htmlFor={`${id}-type`}>Type</label>
              <select
                id={`${id}-type`}
                className="select"
                value={typeId}
                onChange={(e) => setTypeId(e.target.value)}
              >
                <option value="">No agreement yet</option>
                {(types.data ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
            {typeId ? (
              <>
                <div className="field">
                  <label htmlFor={`${id}-ashop`}>At</label>
                  <select
                    id={`${id}-ashop`}
                    className="select"
                    value={agreementShop}
                    onChange={(e) => setAgreementShop(e.target.value)}
                  >
                    <option value="">Choose…</option>
                    {(shops.data ?? []).map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor={`${id}-start`}>Starts</label>
                  <input
                    id={`${id}-start`}
                    className="input"
                    type="date"
                    value={startsOn}
                    onChange={(e) => setStartsOn(e.target.value)}
                  />
                </div>
              </>
            ) : null}
          </div>
          {typeId ? (
            <label className="check">
              <input type="checkbox" checked={askToSign} onChange={(e) => setAskToSign(e.target.checked)} />
              <span>
                Ask them to sign it in the app (add documents and a space on their page first if you like)
              </span>
            </label>
          ) : null}
          <span className="hint">
            It starts as a draft. Onboarding tasks set for this agreement type reach them once they're asked
            to sign.
          </span>
        </fieldset>
        <FormError message={error} />
      </form>
    </Dialog>
  );
}

function DeclineDialog({
  application: a,
  onClose,
}: {
  application: ApplicationDto | null;
  onClose: () => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (a) {
      setMessage(
        `Thanks for applying to Lemon Fizz. We're not able to offer ${a.businessName} a place at the moment, but you're welcome to apply again later.`,
      );
      setError(null);
    }
  }, [a]);

  async function decline(e: FormEvent) {
    e.preventDefault();
    if (!a) return;
    setBusy(true);
    try {
      await api.applications.decline(a.id, { message });
      await queryClient.invalidateQueries({ queryKey: applicationKeys.all });
      toast(message.trim() ? 'Declined, and they’ve been emailed' : 'Declined');
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not decline it.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={!!a}
      onClose={onClose}
      title={`Decline ${a?.businessName ?? ''}`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" form={`${id}-form`} variant="danger" busy={busy}>
            Decline
          </Button>
        </>
      }
    >
      <form id={`${id}-form`} className="stack" onSubmit={decline}>
        <div className="field">
          <label htmlFor={`${id}-message`}>
            Email to {a?.contactName ?? 'them'} <span className="muted">(leave empty to send nothing)</span>
          </label>
          <textarea
            id={`${id}-message`}
            className="textarea"
            rows={5}
            maxLength={2000}
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
        </div>
        <FormError message={error} />
      </form>
    </Dialog>
  );
}
