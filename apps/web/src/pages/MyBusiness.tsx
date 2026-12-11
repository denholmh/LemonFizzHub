import {
  type AgreementDto,
  type BusinessShiftDto,
  dayLabel,
  FREQUENCY_LABELS,
  hoursLabel,
  type MyBusinessDto,
  type MyRenewalDto,
  moneyLabel,
  RENEWAL_DECISIONS,
  RENEWAL_LABELS,
  RENT_STATUS_LABELS,
  type RenewalDecision,
  type RentStatus,
  signatureWords,
  timeRangeLabel,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Briefcase, CircleAlert, FileSignature, Mail, MessagesSquare, Phone } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Link } from 'react-router';
import { MessageAttachments } from '../components/Attachments';
import { Avatar, Button, EmptyState, FormError, PageHeader, Spinner, useToast } from '../components/ui';
import { api } from '../lib/api';
import { plural } from '../lib/format';
import { errorMessage, percent } from '../lib/rostering';
import { useMe } from '../lib/session';
import { DocumentsCard } from './businesses/Documents';

export const myBusinessKey = ['my-businesses'] as const;

/**
 * A vendor's own business: its people, the shops it trades at, its hours this block, and who
 * is on which shift in the next fortnight, so a business with several people can see the whole
 * picture in one place.
 */
export function MyBusinessPage() {
  const list = useQuery({ queryKey: myBusinessKey, queryFn: api.myBusinesses });
  const many = (list.data?.length ?? 0) > 1;

  return (
    <div className="page">
      <PageHeader
        title={many ? 'My businesses' : 'My business'}
        description="Your people, your shops, your hours this block, and who's on which shift."
      />
      {list.isPending ? (
        <Spinner />
      ) : list.isError ? (
        <div className="callout">
          <CircleAlert aria-hidden /> {errorMessage(list.error, 'Could not load your business.')}
        </div>
      ) : list.data.length === 0 ? (
        <EmptyState icon={<Briefcase />} title="You're not part of a business">
          Businesses are set up by Lemon Fizz. Ask an admin if yours should be here.
        </EmptyState>
      ) : (
        <div className="stack" style={{ '--gap': '2rem' } as React.CSSProperties}>
          <NextBlock />
          {list.data.map((b) => (
            <BusinessSection key={b.id} business={b} />
          ))}
        </div>
      )}
    </div>
  );
}

function BusinessSection({ business: b }: { business: MyBusinessDto }) {
  const titleId = `business-${b.id}`;
  return (
    <section className="stack" aria-labelledby={titleId}>
      <div className="row wrap" style={{ justifyContent: 'space-between', alignItems: 'flex-end' }}>
        <div>
          <h2 id={titleId}>{b.name}</h2>
          <p className="small muted">
            {[b.craft, b.shops.length ? `Trades at ${b.shops.map((s) => s.name).join(', ')}` : null]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        {b.conversationId ? (
          <Link to={`/messages/${b.conversationId}`} className="btn btn-secondary">
            <MessagesSquare aria-hidden /> Chat with Lemon Fizz
          </Link>
        ) : null}
      </div>

      <div className="grid my-business-grid">
        <ComingUp business={b} />
        <div className="stack">
          <Hours business={b} />
          {b.rent.length ? <Rent business={b} /> : null}
          <DocumentsCard
            businessId={b.id}
            documents={b.documents}
            canChange
            headingLevel="h3"
            note="Only your business and Lemon Fizz admins see these. We'll remind you a month before one runs out."
          />
          {b.agreements.length ? <Agreements business={b} /> : null}
          <People business={b} />
        </div>
      </div>
    </section>
  );
}

function ComingUp({ business: b }: { business: MyBusinessDto }) {
  const shifts = b.upcoming;
  const businessId = b.id;
  const ours = new Set(b.people.map((p) => p.id));
  const me = useMe();
  // Already in time order.
  const days = new Map<string, BusinessShiftDto[]>();
  for (const s of shifts) days.set(s.date, [...(days.get(s.date) ?? []), s]);
  return (
    <section
      className="card stack"
      aria-labelledby={`coming-up-${businessId}`}
      style={{ '--gap': '0.75rem' } as React.CSSProperties}
    >
      <div className="card-header" style={{ marginBottom: 0 }}>
        <h3 id={`coming-up-${businessId}`}>Next two weeks</h3>
        <span className="small muted">{plural(shifts.length, 'shift')}</span>
      </div>
      {shifts.length === 0 ? (
        <p className="muted">No published shifts for your business in the next two weeks.</p>
      ) : (
        [...days.entries()].map(([date, list]) => (
          <div key={date} className="stack" style={{ '--gap': '0.35rem' } as React.CSSProperties}>
            <h4 className="small-heading">{dayLabel(date)}</h4>
            <ul className="list">
              {list.map((s) => {
                const mine = s.person.id === me.id;
                return (
                  <li key={s.id} className="list-row">
                    <span className="grow">
                      <strong>{timeRangeLabel(s.start, s.end)}</strong>{' '}
                      <span className="muted">
                        {s.shop && s.shop.name !== s.roster.name
                          ? `${s.roster.name}, ${s.shop.name}`
                          : s.roster.name}
                      </span>
                      <span className="small" style={{ display: 'block' }}>
                        {mine ? 'You' : s.person.name}
                        {ours.has(s.person.id) ? null : <span className="muted">, covering for you</span>}
                      </span>
                    </span>
                    {s.acknowledged ? (
                      <span className="tag leaf">Confirmed</span>
                    ) : mine ? (
                      <Link to="/shifts" className="tag danger">
                        Confirm it
                      </Link>
                    ) : (
                      <span className="tag">Not confirmed yet</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))
      )}
    </section>
  );
}

function Hours({ business: b }: { business: MyBusinessDto }) {
  return (
    <section
      className="card stack"
      aria-labelledby={`hours-${b.id}`}
      style={{ '--gap': '0.75rem' } as React.CSSProperties}
    >
      <h3 id={`hours-${b.id}`}>Hours this block</h3>
      {b.hours.length === 0 ? (
        <p className="muted">No blocks running at your shops right now.</p>
      ) : (
        b.hours.map((h) => {
          const done = percent(h.completedMinutes, h.requiredMinutes);
          const ahead = percent(h.completedMinutes + h.allocatedMinutes, h.requiredMinutes) - done;
          return (
            <div key={h.shop.id} className="stack" style={{ '--gap': '0.3rem' } as React.CSSProperties}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <strong>{h.shop.name}</strong>
                <span className="small muted">{h.block.name}</span>
              </div>
              {h.requiredMinutes ? (
                <>
                  <div
                    className="progress"
                    role="img"
                    aria-label={`${done}% worked, ${done + ahead}% including rostered shifts`}
                  >
                    <span className="done" style={{ width: `${done}%` }} />
                    <span className="ahead" style={{ width: `${ahead}%` }} />
                  </div>
                  <span className="small muted">
                    {hoursLabel(h.completedMinutes)} worked and {hoursLabel(h.allocatedMinutes)} rostered, of{' '}
                    {hoursLabel(h.requiredMinutes)} required
                  </span>
                </>
              ) : (
                <span className="small muted">
                  {hoursLabel(h.completedMinutes + h.allocatedMinutes)} so far; no required hours set
                </span>
              )}
            </div>
          );
        })
      )}
      <Link to="/shifts?tab=hours" className="small">
        More on My shifts
      </Link>
    </section>
  );
}

function People({ business: b }: { business: MyBusinessDto }) {
  return (
    <section
      className="card stack"
      aria-labelledby={`people-${b.id}`}
      style={{ '--gap': '0.5rem' } as React.CSSProperties}
    >
      <h3 id={`people-${b.id}`}>People</h3>
      <ul className="list">
        {b.people.map((p) => (
          <li key={p.id} className="list-row">
            <Avatar name={p.name} size={2.25} />
            <span className="grow" style={{ minWidth: 0 }}>
              <strong style={{ display: 'block' }}>
                {p.name}
                {p.role === 'primary' ? <span className="muted small"> · main contact</span> : null}
              </strong>
              <span className="small row wrap" style={{ '--gap': '0.75rem' } as React.CSSProperties}>
                <a
                  href={`mailto:${p.email}`}
                  className="row"
                  style={{ '--gap': '0.25rem' } as React.CSSProperties}
                >
                  <Mail aria-hidden className="inline-icon" /> {p.email}
                </a>
                {p.phone ? (
                  <a
                    href={`tel:${p.phone.replace(/\s+/g, '')}`}
                    className="row"
                    style={{ '--gap': '0.25rem' } as React.CSSProperties}
                  >
                    <Phone aria-hidden className="inline-icon" /> {p.phone}
                  </a>
                ) : null}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const RENT_PILLS: Record<RentStatus, string> = {
  nothing: 'pill',
  unpaid: 'pill pill-danger',
  part: 'pill pill-lemon',
  paid: 'pill pill-leaf',
};

/** Rent at each shop this block: due, paid, and what's still to pay. */
function Rent({ business: b }: { business: MyBusinessDto }) {
  return (
    <section
      className="card stack"
      aria-labelledby={`rent-${b.id}`}
      style={{ '--gap': '0.5rem' } as React.CSSProperties}
    >
      <h3 id={`rent-${b.id}`}>Rent this block</h3>
      <ul className="list">
        {b.rent.map((r) => (
          <li key={r.block.id} className="list-row">
            <span className="grow">
              <strong>{r.shop.name}</strong> <span className="muted">{r.block.name}</span>
              <span className="small" style={{ display: 'block' }}>
                {moneyLabel(r.dueCents)} due
                {r.paidCents ? ` · ${moneyLabel(r.paidCents)} paid` : ''}
                {r.outstandingCents && r.paidCents ? ` · ${moneyLabel(r.outstandingCents)} to pay` : ''}
                {r.upliftPercent ? ` · includes a ${r.upliftPercent}% seasonal uplift` : ''}
              </span>
            </span>
            <span className={RENT_PILLS[r.status]}>{RENT_STATUS_LABELS[r.status]}</span>
          </li>
        ))}
      </ul>
      <p className="small muted">Something not right? Ask in your chat with Lemon Fizz.</p>
    </section>
  );
}

function Agreements({ business: b }: { business: MyBusinessDto }) {
  return (
    <section
      className="card stack"
      aria-labelledby={`agreements-${b.id}`}
      style={{ '--gap': '0.5rem' } as React.CSSProperties}
    >
      <h3 id={`agreements-${b.id}`}>Agreements</h3>
      <ul className="list">
        {b.agreements.map((a) => {
          const toSign = a.signature.requestedAt && !a.signature.signedAt && a.status !== 'ended';
          return (
            <li key={a.id} className="stack" style={{ '--gap': '0.5rem' } as React.CSSProperties}>
              <div className="list-row">
                <span className="grow agreement-docs">
                  <strong>{a.type.name}</strong>{' '}
                  <span className="muted">
                    {a.shop.name}
                    {a.space ? `, ${a.space.name}` : ''}
                  </span>
                  <span className="small" style={{ display: 'block' }}>
                    {[
                      a.endsOn
                        ? `${dayLabel(a.startsOn)} – ${dayLabel(a.endsOn)}`
                        : `From ${dayLabel(a.startsOn)}`,
                      a.priceCents != null
                        ? `${moneyLabel(a.priceCents)} ${FREQUENCY_LABELS[a.frequency]}`
                        : null,
                      a.discountPercent ? `${a.discountPercent}% off` : null,
                      a.minutesPerWeek ? `${hoursLabel(a.minutesPerWeek)} a week on the roster` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  {a.signature.signedAt ? (
                    <span className="small signed-line" style={{ display: 'block' }}>
                      <FileSignature aria-hidden /> {signatureWords(a)}
                    </span>
                  ) : null}
                  {a.documents.length ? <MessageAttachments attachments={a.documents} /> : null}
                </span>
                {a.status === 'ended' ? (
                  <span className="tag">Ended</span>
                ) : toSign ? (
                  <span className="pill pill-lemon">To sign</span>
                ) : null}
              </div>
              {toSign ? <SignAgreement agreement={a} /> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Signing in the app: tick that you've read it and agree, and type your name. It's kept with who
 * you are, when and from where, and Lemon Fizz is told.
 */
function SignAgreement({ agreement: a }: { agreement: AgreementDto }) {
  const id = useId();
  const me = useMe();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [agree, setAgree] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function sign(e: FormEvent) {
    e.preventDefault();
    if (!agree) return setError('Tick to say you’ve read it and agree.');
    if (name.trim().length < 3) return setError('Type your full name to sign.');
    setBusy(true);
    setError(null);
    try {
      await api.agreements.sign(a.id, { name: name.trim(), agree: true });
      await queryClient.invalidateQueries({ queryKey: myBusinessKey });
      toast('Signed. Thanks, Lemon Fizz has been told.');
    } catch (err) {
      setError(errorMessage(err, 'Could not sign it.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="stack sign-form"
      onSubmit={sign}
      aria-labelledby={`${id}-title`}
      style={{ '--gap': '0.5rem' } as React.CSSProperties}
    >
      <h4 id={`${id}-title`} className="small-heading">
        Lemon Fizz has asked you to sign this
      </h4>
      <p className="small muted">
        {a.documents.length
          ? 'Read the terms above and the documents first.'
          : 'Read the terms above first. Ask in your chat with Lemon Fizz if anything’s unclear.'}{' '}
        Signing here is the same as signing on paper.
      </p>
      <label className="check">
        <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
        <span>I’ve read this agreement and agree to it on behalf of {a.business.name}.</span>
      </label>
      <div className="row wrap" style={{ alignItems: 'flex-end' }}>
        <div className="field">
          <label htmlFor={`${id}-name`}>Type your full name to sign</label>
          <input
            id={`${id}-name`}
            className="input"
            autoComplete="name"
            maxLength={120}
            placeholder={me.name}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <Button type="submit" variant="primary" icon={<FileSignature />} busy={busy}>
          Sign agreement
        </Button>
      </div>
      <FormError message={error} />
    </form>
  );
}

/** Renewal deadlines coming up: stay, leave or change, for each agreement. No answer means staying. */
function NextBlock() {
  const renewals = useQuery({
    queryKey: ['agreements', 'renewals', 'mine'],
    queryFn: api.agreements.myRenewals,
  });
  if (!renewals.data?.length) return null;
  return (
    <>
      {renewals.data.map((r) => (
        <section
          key={r.block.id}
          className="card stack next-block"
          aria-labelledby={`renew-${r.block.id}`}
          style={{ '--gap': '0.75rem' } as React.CSSProperties}
        >
          <div>
            <h2 id={`renew-${r.block.id}`} style={{ fontSize: '1.15rem' }}>
              Staying at {r.shop.name} after {r.block.name}?
            </h2>
            <p className="small muted">
              Tell us by {dayLabel(r.deadline)} for each of your agreements there. If we don't hear, you stay
              on the same terms.
            </p>
          </div>
          {r.agreements.map((a) => (
            <RenewalAnswer key={a.id} blockId={r.block.id} agreement={a} />
          ))}
        </section>
      ))}
    </>
  );
}

function RenewalAnswer({
  blockId,
  agreement: a,
}: {
  blockId: string;
  agreement: MyRenewalDto['agreements'][number];
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [decision, setDecision] = useState<RenewalDecision | null>(a.answer?.decision ?? null);
  const [note, setNote] = useState(a.answer?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = decision !== (a.answer?.decision ?? null) || (note || '') !== (a.answer?.note ?? '');

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!decision) return;
    setBusy(true);
    setError(null);
    try {
      await api.agreements.answerRenewal(a.id, blockId, { decision, note });
      await queryClient.invalidateQueries({ queryKey: ['agreements', 'renewals', 'mine'] });
      toast('Thanks, Lemon Fizz has your answer');
    } catch (err) {
      setError(errorMessage(err, 'Could not save your answer.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="stack renewal-answer"
      onSubmit={save}
      style={{ '--gap': '0.4rem' } as React.CSSProperties}
    >
      <fieldset className="field">
        <legend>
          {a.type}
          {a.space ? `, ${a.space}` : ''}
          {a.answer ? (
            <span className="muted small">
              {' '}
              · answered: {RENEWAL_LABELS[a.answer.decision].toLowerCase()}
            </span>
          ) : null}
        </legend>
        <div className="row wrap" style={{ '--gap': '1rem' } as React.CSSProperties}>
          {RENEWAL_DECISIONS.map((d) => (
            <label key={d} className="check">
              <input
                type="radio"
                name={`${id}-decision`}
                checked={decision === d}
                onChange={() => setDecision(d)}
              />
              <span>{d === 'stay' ? 'Staying' : d === 'leave' ? 'Leaving' : 'I’d like a change'}</span>
            </label>
          ))}
        </div>
      </fieldset>
      {decision === 'change' || decision === 'leave' ? (
        <div className="field">
          <label htmlFor={`${id}-note`}>
            {decision === 'change' ? 'What would you like to change?' : 'Anything to add?'}
            {decision === 'leave' ? <span className="muted"> (optional)</span> : null}
          </label>
          <textarea
            id={`${id}-note`}
            className="textarea"
            rows={2}
            maxLength={500}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </div>
      ) : null}
      <FormError message={error} />
      <div className="row">
        <Button type="submit" size="sm" variant="primary" busy={busy} disabled={!decision || !dirty}>
          {a.answer ? 'Change answer' : 'Send answer'}
        </Button>
      </div>
    </form>
  );
}
