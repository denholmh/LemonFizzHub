import { addDays, dayLabel, type NamedRef } from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarCheck } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import { Button, Dialog, FormError, Spinner, useToast } from '../../components/ui';
import { api } from '../../lib/api';
import { plural, relative } from '../../lib/format';
import { errorMessage, percent, today } from '../../lib/rostering';

const requestsKey = (shopId: string) => ['rosters', 'availability-requests', shopId] as const;

/**
 * Asking a shop's vendors to check their availability before planning the roster: who has
 * checked since the last time, and a new request with a date (and a note, if wanted). Everyone in
 * a business that trades at the shop is asked; saving their availability, even unchanged, counts.
 */
export function AvailabilityRequestDialog({
  shop,
  open,
  onClose,
}: {
  shop: NamedRef;
  open: boolean;
  onClose: () => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const toast = useToast();
  const requests = useQuery({
    queryKey: requestsKey(shop.id),
    queryFn: () => api.availabilityRequests.list(shop.id),
    enabled: open,
  });
  const [dueOn, setDueOn] = useState(() => addDays(today(), 7));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const last = requests.data?.[0];
  const waiting = last?.people.filter((p) => !p.done) ?? [];
  const checked = last?.people.filter((p) => p.done) ?? [];

  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const sent = await api.availabilityRequests.send(shop.id, { dueOn, note: note.trim() || null });
      await queryClient.invalidateQueries({ queryKey: requestsKey(shop.id) });
      await queryClient.invalidateQueries({ queryKey: ['rosters', 'availability-summary', shop.id] });
      toast(`Asked ${plural(sent.total, 'person')} at ${shop.name}`);
      setNote('');
    } catch (err) {
      setError(errorMessage(err, 'Could not send the request.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Availability at ${shop.name}`}
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button type="submit" form={`${id}-form`} variant="primary" icon={<CalendarCheck />} busy={busy}>
            Ask for availability
          </Button>
        </>
      }
    >
      <div className="stack">
        {requests.isPending ? (
          <Spinner />
        ) : last ? (
          <section
            className="stack"
            aria-labelledby={`${id}-last`}
            style={{ '--gap': '0.5rem' } as React.CSSProperties}
          >
            <h3 id={`${id}-last`} className="small-heading">
              Last asked {relative(last.createdAt)}
              {last.createdBy ? ` by ${last.createdBy.name}` : ''}, for {dayLabel(last.dueOn)}
            </h3>
            <div
              className="progress"
              role="img"
              aria-label={`${last.done} of ${last.total} have checked their availability`}
            >
              <span className="done" style={{ width: `${percent(last.done, last.total)}%` }} />
            </div>
            <p className="small">
              <strong>
                {last.done} of {plural(last.total, 'person')}
              </strong>{' '}
              have checked their availability since.
            </p>
            {waiting.length ? (
              <details open={waiting.length <= 8}>
                <summary className="small">Still to check ({waiting.length})</summary>
                <ul className="plain-list small">
                  {waiting.map((p) => (
                    <li key={p.user.id}>
                      <strong>{p.user.name}</strong>{' '}
                      <span className="muted">
                        {p.businesses.map((b) => b.name).join(', ')} ·{' '}
                        {p.updatedAt ? `last updated ${dayLabel(p.updatedAt.slice(0, 10))}` : 'never entered'}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            ) : (
              <p className="small" style={{ color: 'var(--leaf)' }}>
                Everyone has checked.
              </p>
            )}
            {checked.length ? (
              <details>
                <summary className="small">Checked ({checked.length})</summary>
                <ul className="plain-list small">
                  {checked.map((p) => (
                    <li key={p.user.id}>
                      {p.user.name}{' '}
                      <span className="muted">
                        {p.updatedAt ? `· ${dayLabel(p.updatedAt.slice(0, 10))}` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
          </section>
        ) : (
          <p className="muted">
            Nobody has been asked yet. Ask everyone who trades at {shop.name} to check their availability
            before you plan the roster.
          </p>
        )}

        <form
          id={`${id}-form`}
          className="stack"
          onSubmit={send}
          style={{ '--gap': '0.75rem' } as React.CSSProperties}
        >
          <h3 className="small-heading">{last ? 'Ask again' : 'Ask now'}</h3>
          <div className="field">
            <label htmlFor={`${id}-due`}>Check it by</label>
            <input
              id={`${id}-due`}
              type="date"
              className="input"
              value={dueOn}
              min={today()}
              max={addDays(today(), 60)}
              required
              onChange={(e) => setDueOn(e.target.value)}
            />
          </div>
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
              placeholder="e.g. Planning the January block: please add any holidays."
            />
          </div>
          <p className="small muted">
            Everyone in a business that trades here gets a notification and a reminder the day before, if they
            haven't checked by then.
          </p>
          <FormError message={error} />
        </form>
      </div>
    </Dialog>
  );
}
