import {
  COVER_OPTION_LABELS,
  COVER_STATUS_LABELS,
  type CoverOption,
  type CoverRequestDto,
  coverDeadlineWords,
  coverProgressWords,
  coverShiftWords,
  describeCover,
  longDayLabel,
  type ShiftDto,
  timeRangeLabel,
} from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, Hand, LifeBuoy, TriangleAlert, UserCheck } from 'lucide-react';
import { type FormEvent, useEffect, useId, useState } from 'react';
import { Button, Dialog, EmptyState, FormError, PageHeader, Spinner, useToast } from '../components/ui';
import { api } from '../lib/api';
import { plural, relative } from '../lib/format';
import { errorMessage, myShiftKeys, rosterKeys } from '../lib/rostering';

export const coverKey = ['cover'] as const;
export const useCover = () => useQuery({ queryKey: coverKey, queryFn: api.cover.list });

const where = (s: ShiftDto) => s.shop?.name ?? s.roster.name;
const shiftWords = coverShiftWords;
const deadlineWords = coverDeadlineWords;

// ─── Asking for cover ───────────────────────────────────────────────────────

/** Unable to work this shift: the four options. The shift stays the vendor's until it's taken. */
export function CoverDialog({ shift, onClose }: { shift: ShiftDto | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const id = useId();
  const [option, setOption] = useState<CoverOption>('replacement');
  const [personId, setPersonId] = useState('');
  const [swapShiftId, setSwapShiftId] = useState('');
  const [note, setNote] = useState('');
  const [dollars, setDollars] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const candidates = useQuery({
    queryKey: ['cover-candidates', shift?.id],
    queryFn: () => api.cover.candidates(shift?.id ?? ''),
    enabled: !!shift && option === 'replacement',
  });
  const swaps = useQuery({
    queryKey: ['swap-options', shift?.id],
    queryFn: () => api.cover.swapOptions(shift?.id ?? ''),
    enabled: !!shift && option === 'swap',
  });

  useEffect(() => {
    if (!shift) return;
    setOption('replacement');
    setPersonId('');
    setSwapShiftId('');
    setNote('');
    setDollars('');
    setError(null);
  }, [shift]);

  async function send(e: FormEvent) {
    e.preventDefault();
    if (!shift) return;
    const swapWith = swaps.data?.find((s) => s.id === swapShiftId);
    if (option === 'replacement' && !personId) return setError('Choose who is taking the shift.');
    if (option === 'swap' && !swapWith) return setError('Choose the shift to swap with.');
    const offerCents = Math.round(Number(dollars) * 100);
    if (option === 'paid' && !(offerCents >= 100)) return setError("Say what you'll pay, at least $1.");
    setBusy(true);
    setError(null);
    try {
      await api.cover.request(shift.id, {
        option,
        targetUserId:
          option === 'swap' ? swapWith?.assignee?.user.id : option === 'replacement' ? personId : null,
        targetShiftId: option === 'swap' ? swapShiftId : null,
        offerCents: option === 'paid' ? offerCents : null,
        note: note || null,
      });
      await queryClient.invalidateQueries({ queryKey: coverKey });
      const who =
        option === 'swap'
          ? swapWith?.assignee?.user.name
          : option === 'replacement'
            ? candidates.data?.find((c) => c.user.id === personId)?.user.name
            : option === 'paid'
              ? 'everyone who could take it'
              : 'the Lemon Fizz admins';
      toast(`Sent to ${who}. The shift stays yours until it's taken.`);
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not send the request.'));
    } finally {
      setBusy(false);
    }
  }

  const options: { key: CoverOption; label: string; hint: string; icon: React.ReactNode; soon?: boolean }[] =
    [
      {
        key: 'replacement',
        label: "Someone I've arranged",
        hint: 'They accept in the app; the hours still count for your business.',
        icon: <UserCheck />,
      },
      {
        key: 'swap',
        label: 'Swap with someone',
        hint: 'Trade for one of their shifts; each of you is credited for the shift you work.',
        icon: <ArrowLeftRight />,
      },
      {
        key: 'lfc',
        label: 'Ask Lemon Fizz to cover',
        hint: 'The admins find someone. Charges, if any, are settled separately.',
        icon: <LifeBuoy />,
      },
      {
        key: 'paid',
        label: 'Advertise paid cover',
        hint: 'Anyone who can work it can offer; you choose who. You pay them, between you.',
        icon: <Hand />,
      },
    ];

  return (
    <Dialog
      open={!!shift}
      onClose={onClose}
      title="Can't work this shift?"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={`${id}-form`} busy={busy}>
            Send request
          </Button>
        </>
      }
    >
      {shift ? (
        <form id={`${id}-form`} className="stack" onSubmit={send}>
          <p>
            <strong>{longDayLabel(shift.date)}</strong>, {timeRangeLabel(shift.start, shift.end)} at{' '}
            {where(shift)}. It stays yours until someone takes it.
          </p>
          <fieldset className="option-cards">
            <legend className="visually-hidden">How would you like it covered?</legend>
            {options.map((o) => (
              <label key={o.key} className={o.soon ? 'option-card disabled' : 'option-card'}>
                <input
                  type="radio"
                  name={`${id}-option`}
                  value={o.key}
                  checked={option === o.key}
                  disabled={o.soon}
                  onChange={() => setOption(o.key)}
                />
                <span className="option-icon" aria-hidden>
                  {o.icon}
                </span>
                <span>
                  <strong>{o.label}</strong>
                  <span className="small muted" style={{ display: 'block' }}>
                    {o.hint}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>

          {option === 'replacement' ? (
            <div className="field">
              <label htmlFor={`${id}-person`}>Who's taking it?</label>
              {candidates.isPending ? (
                <Spinner />
              ) : (
                <select
                  id={`${id}-person`}
                  className="select"
                  value={personId}
                  onChange={(e) => setPersonId(e.target.value)}
                >
                  <option value="">Choose a person</option>
                  {(candidates.data ?? []).map((c) => (
                    <option key={c.user.id} value={c.user.id}>
                      {c.user.name}
                      {c.businesses[0] ? ` (${c.businesses[0].name})` : ''}
                      {c.fit === 'available' ? '' : ` · ${c.fitNote ?? 'outside their availability'}`}
                    </option>
                  ))}
                </select>
              )}
              <span className="small muted">Only people who can work on this roster and are free then.</span>
            </div>
          ) : option === 'paid' ? (
            <div className="field">
              <label htmlFor={`${id}-amount`}>What you'll pay</label>
              <span className="row" style={{ '--gap': '0.35rem' } as React.CSSProperties}>
                <span aria-hidden>$</span>
                <input
                  id={`${id}-amount`}
                  className="input"
                  inputMode="decimal"
                  type="number"
                  min={1}
                  max={1000}
                  step={0.5}
                  value={dollars}
                  onChange={(e) => setDollars(e.target.value)}
                  style={{ width: '8rem' }}
                />
              </span>
              <span className="small muted">
                The payment is between you and whoever takes it. The hours still count for your business.
              </span>
            </div>
          ) : option === 'swap' ? (
            <div className="field">
              <label htmlFor={`${id}-swap`}>Swap for</label>
              {swaps.isPending ? (
                <Spinner />
              ) : swaps.data?.length ? (
                <select
                  id={`${id}-swap`}
                  className="select"
                  value={swapShiftId}
                  onChange={(e) => setSwapShiftId(e.target.value)}
                >
                  <option value="">Choose a shift</option>
                  {swaps.data.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.assignee?.user.name}: {shiftWords(s)}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="small muted">No shifts in the next four weeks can be swapped for this one.</p>
              )}
            </div>
          ) : null}

          <div className="field">
            <label htmlFor={`${id}-note`}>
              Note <span className="muted">(optional)</span>
            </label>
            <textarea
              id={`${id}-note`}
              className="textarea"
              rows={2}
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Family wedding interstate"
            />
          </div>
          <FormError message={error} />
        </form>
      ) : null}
    </Dialog>
  );
}

// ─── Vendors: requests to and from me ───────────────────────────────────────

export function CoverRequestsTab() {
  const cover = useCover();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);

  async function offer(r: CoverRequestDto, take: boolean) {
    setBusy(`${r.id}:offer`);
    try {
      if (take) await api.cover.offer(r.id);
      else await api.cover.withdrawOffer(r.id);
      await queryClient.invalidateQueries({ queryKey: coverKey });
      toast(take ? `Offer sent. ${r.requester.name} chooses who takes it.` : 'Offer taken back');
    } catch (err) {
      toast(errorMessage(err, 'Could not do that.'), 'error');
      await queryClient.invalidateQueries({ queryKey: coverKey });
    } finally {
      setBusy(null);
    }
  }

  async function choose(r: CoverRequestDto, offerId: string, name: string) {
    if (!window.confirm(`Give the shift to ${name}? It moves to them now.`)) return;
    setBusy(`${r.id}:${offerId}`);
    try {
      await api.cover.choose(r.id, offerId);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: coverKey }),
        queryClient.invalidateQueries({ queryKey: myShiftKeys.all }),
      ]);
      toast(`${name} has the shift. Settle the payment between you.`);
    } catch (err) {
      toast(errorMessage(err, 'Could not do that.'), 'error');
      await queryClient.invalidateQueries({ queryKey: coverKey });
    } finally {
      setBusy(null);
    }
  }

  async function act(r: CoverRequestDto, action: 'accept' | 'decline' | 'withdraw') {
    if (action === 'withdraw' && !window.confirm('Withdraw this request? The shift stays yours.')) return;
    setBusy(`${r.id}:${action}`);
    try {
      await api.cover[action](r.id);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: coverKey }),
        queryClient.invalidateQueries({ queryKey: myShiftKeys.all }),
      ]);
      toast(
        action === 'accept'
          ? r.option === 'swap'
            ? 'Swapped. Both shifts are updated.'
            : "You're on it. It's in your shifts."
          : action === 'decline'
            ? `Declined. ${r.requester.name} has been told.`
            : 'Request withdrawn',
      );
    } catch (err) {
      toast(errorMessage(err, 'Could not do that.'), 'error');
      await queryClient.invalidateQueries({ queryKey: coverKey });
    } finally {
      setBusy(null);
    }
  }

  if (cover.isPending) return <Spinner />;
  if (cover.isError)
    return <FormError message={errorMessage(cover.error, 'Could not load cover requests.')} />;
  const { forMe, mine, advertised } = cover.data;
  return (
    <section className="stack" aria-label="Cover">
      <h2 style={{ fontSize: '1.1rem' }}>Asked of you</h2>
      {forMe.length ? (
        forMe.map((r) => (
          <article key={r.id} className="card cover-card needs-ack">
            <div className="grow stack" style={{ '--gap': '0.25rem' } as React.CSSProperties}>
              <strong>{describeCover(r, 'target')}</strong>
              {r.note ? <span className="small">"{r.note}"</span> : null}
              <span className="small muted">Please answer by {deadlineWords(r)}.</span>
            </div>
            <div className="row" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
              <Button
                busy={busy === `${r.id}:decline`}
                disabled={!!busy}
                onClick={() => void act(r, 'decline')}
              >
                Decline
              </Button>
              <Button
                variant="primary"
                busy={busy === `${r.id}:accept`}
                disabled={!!busy}
                onClick={() => void act(r, 'accept')}
              >
                {r.option === 'swap' ? 'Swap' : 'Take it'}
              </Button>
            </div>
          </article>
        ))
      ) : (
        <p className="muted">Nobody's asking you to cover or swap right now.</p>
      )}

      {advertised.length ? (
        <>
          <h2 style={{ fontSize: '1.1rem' }}>Cover you could pick up</h2>
          {advertised.map((r) => {
            const mineOffer = r.offers.find((o) => o.status === 'offered');
            return (
              <article key={r.id} className="card cover-card">
                <div className="grow stack" style={{ '--gap': '0.25rem' } as React.CSSProperties}>
                  <strong>{describeCover(r, 'admin')}</strong>
                  {r.note ? <span className="small">"{r.note}"</span> : null}
                  <span className="small muted">
                    {mineOffer
                      ? `You've offered. ${r.requester.name} chooses who takes it.`
                      : `Open until ${deadlineWords(r)}. The payment is between you.`}
                  </span>
                </div>
                <Button
                  size="sm"
                  variant={mineOffer ? 'secondary' : 'primary'}
                  busy={busy === `${r.id}:offer`}
                  disabled={!!busy}
                  onClick={() => void offer(r, !mineOffer)}
                >
                  {mineOffer ? 'Take back my offer' : 'Offer to take it'}
                </Button>
              </article>
            );
          })}
        </>
      ) : null}

      <h2 style={{ fontSize: '1.1rem' }}>Your requests</h2>
      {mine.length ? (
        mine.map((r) => {
          const open = r.status === 'pending' || r.status === 'escalated';
          return (
            <article key={r.id} className="card cover-card">
              <div className="grow stack" style={{ '--gap': '0.25rem' } as React.CSSProperties}>
                <strong>{shiftWords(r.shift)}</strong>
                <span className="small">{describeCover(r, 'requester')}</span>
                <span className="small muted">
                  {open
                    ? coverProgressWords(r)
                    : `${r.resolution ?? COVER_STATUS_LABELS[r.status]}, ${relative(r.resolvedAt ?? r.createdAt)}.`}
                </span>
                {open && r.option === 'paid'
                  ? r.offers
                      .filter((o) => o.status === 'offered')
                      .map((o) => (
                        <span
                          key={o.id}
                          className="row wrap"
                          style={{ '--gap': '0.5rem' } as React.CSSProperties}
                        >
                          <span className="small">
                            <strong>{o.user.name}</strong> can take it{o.note ? `: "${o.note}"` : ''}
                          </span>
                          <Button
                            size="sm"
                            variant="primary"
                            busy={busy === `${r.id}:${o.id}`}
                            disabled={!!busy}
                            onClick={() => void choose(r, o.id, o.user.name)}
                          >
                            Choose {o.user.name.split(' ')[0]}
                          </Button>
                        </span>
                      ))
                  : null}
              </div>
              <span className={open ? 'pill pill-lemon' : 'pill'}>{COVER_STATUS_LABELS[r.status]}</span>
              {open ? (
                <Button
                  size="sm"
                  busy={busy === `${r.id}:withdraw`}
                  disabled={!!busy}
                  onClick={() => void act(r, 'withdraw')}
                >
                  Withdraw
                </Button>
              ) : null}
            </article>
          );
        })
      ) : (
        <p className="muted">
          If you can't work a shift, choose <strong>Can't work it?</strong> on it in My shifts.
        </p>
      )}
    </section>
  );
}

// ─── Admins ─────────────────────────────────────────────────────────────────

export function CoverAdminPage() {
  const cover = useCover();
  const [finding, setFinding] = useState<CoverRequestDto | null>(null);
  const [closing, setClosing] = useState<CoverRequestDto | null>(null);
  const list = cover.data?.toManage ?? [];
  const escalated = list.filter((r) => r.status === 'escalated');

  return (
    <div className="page">
      <PageHeader
        eyebrow="Manage"
        title="Cover"
        description="Vendors who can't work a shift and need Lemon Fizz to arrange cover, and requests nobody answered in time. Each shift stays with its vendor until it's covered."
      />
      {cover.isPending ? (
        <Spinner />
      ) : list.length === 0 ? (
        <div className="card">
          <EmptyState icon={<LifeBuoy />} title="Nothing needs cover">
            <p>
              Requests for Lemon Fizz cover, and swaps or replacements nobody answered in time, show up here.
            </p>
          </EmptyState>
        </div>
      ) : (
        <section className="stack" aria-label="Open cover requests">
          {escalated.length ? (
            <div className="callout">
              <TriangleAlert aria-hidden />
              <span>{plural(escalated.length, 'request')} went unanswered and need you.</span>
            </div>
          ) : null}
          {list.map((r) => (
            <article
              key={r.id}
              className={r.status === 'escalated' ? 'card cover-card needs-ack' : 'card cover-card'}
            >
              <div className="grow stack" style={{ '--gap': '0.25rem' } as React.CSSProperties}>
                <strong>{describeCover(r, 'admin')}</strong>
                <span className="small muted">
                  {COVER_OPTION_LABELS[r.option]} · asked {relative(r.createdAt)}
                  {r.status === 'escalated' ? ' · not answered in time' : ` · answer due ${deadlineWords(r)}`}
                </span>
                {r.note ? <span className="small">"{r.note}"</span> : null}
              </div>
              <span className={r.status === 'escalated' ? 'pill pill-danger' : 'pill pill-lemon'}>
                {COVER_STATUS_LABELS[r.status]}
              </span>
              <div className="row" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
                <Button size="sm" onClick={() => setClosing(r)}>
                  Close
                </Button>
                <Button size="sm" variant="primary" onClick={() => setFinding(r)}>
                  Find cover
                </Button>
              </div>
            </article>
          ))}
        </section>
      )}
      <FindCoverDialog request={finding} onClose={() => setFinding(null)} />
      <CloseCoverDialog request={closing} onClose={() => setClosing(null)} />
    </div>
  );
}

function FindCoverDialog({ request, onClose }: { request: CoverRequestDto | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const id = useId();
  const [userId, setUserId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const candidates = useQuery({
    queryKey: rosterKeys.candidates(request?.shift.id ?? ''),
    queryFn: () => api.shifts.candidates(request?.shift.id ?? ''),
    enabled: !!request,
  });

  useEffect(() => {
    if (!request) return;
    setUserId('');
    setNote('');
    setError(null);
  }, [request]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!request || !userId) return setError('Choose who is covering.');
    setBusy(true);
    setError(null);
    try {
      await api.cover.resolve(request.id, { userId, note: note || null });
      await queryClient.invalidateQueries({ queryKey: coverKey });
      await queryClient.invalidateQueries({ queryKey: rosterKeys.all });
      toast('Covered. Both people have been told.');
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not arrange cover.'));
    } finally {
      setBusy(false);
    }
  }

  const options = (candidates.data ?? []).filter((c) => !c.clash && c.user.id !== request?.requester.id);
  return (
    <Dialog
      open={!!request}
      onClose={onClose}
      title="Find cover"
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" form={`${id}-form`} busy={busy}>
            Put them on
          </Button>
        </>
      }
    >
      {request ? (
        <form id={`${id}-form`} className="stack" onSubmit={save}>
          <p>
            {request.requester.name}'s shift: <strong>{shiftWords(request.shift)}</strong>. The hours still
            count towards their business, marked Lemon Fizz cover.
          </p>
          <div className="field">
            <label htmlFor={`${id}-who`}>Who's covering?</label>
            {candidates.isPending ? (
              <Spinner />
            ) : (
              <select
                id={`${id}-who`}
                className="select"
                value={userId}
                onChange={(e) => setUserId(e.target.value)}
              >
                <option value="">Choose a person</option>
                {options.map((c) => (
                  <option key={c.user.id} value={c.user.id}>
                    {c.user.name}
                    {c.businesses[0] ? ` (${c.businesses[0].name})` : ''}
                    {c.fit === 'available' ? '' : ` · ${c.fitNote ?? 'outside their availability'}`}
                    {c.hasAccess ? '' : ' · no access to this roster'}
                  </option>
                ))}
              </select>
            )}
          </div>
          <div className="field">
            <label htmlFor={`${id}-note`}>
              Note <span className="muted">(optional)</span>
            </label>
            <input
              id={`${id}-note`}
              className="input"
              maxLength={300}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Paid at the LFC rate"
            />
          </div>
          <FormError message={error} />
        </form>
      ) : null}
    </Dialog>
  );
}

function CloseCoverDialog({ request, onClose }: { request: CoverRequestDto | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const id = useId();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!request) return;
    setNote('');
    setError(null);
  }, [request]);

  async function close() {
    if (!request) return;
    setBusy(true);
    setError(null);
    try {
      await api.cover.resolve(request.id, { userId: null, note: note || null });
      await queryClient.invalidateQueries({ queryKey: coverKey });
      toast('Request closed');
      onClose();
    } catch (err) {
      setError(errorMessage(err, 'Could not close the request.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={!!request}
      onClose={onClose}
      title="Close this request?"
      footer={
        <>
          <Button onClick={onClose}>Keep it open</Button>
          <Button variant="primary" busy={busy} onClick={() => void close()}>
            Close request
          </Button>
        </>
      }
    >
      {request ? (
        <div className="stack">
          <p>
            The shift stays with {request.requester.name}. They
            {request.target ? ` and ${request.target.name}` : ''} will be told.
          </p>
          <div className="field">
            <label htmlFor={`${id}-note`}>
              Why <span className="muted">(optional, shown to them)</span>
            </label>
            <input
              id={`${id}-note`}
              className="input"
              maxLength={300}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="e.g. Spoke with Jo, she can make it"
            />
          </div>
          <FormError message={error} />
        </div>
      ) : null}
    </Dialog>
  );
}
