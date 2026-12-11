import {
  FIZZ_SUGGESTIONS,
  type FizzActionDto,
  type FizzCardDto,
  type FizzMessage,
  type FizzReplyDto,
} from '@lemonfizz/shared';
import { useQueryClient } from '@tanstack/react-query';
import { CalendarX, Check, Send, Sparkles } from 'lucide-react';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button, EmptyState, FormError, PageHeader, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { errorMessage, myShiftKeys, useFeatures } from '../lib/rostering';

type Turn = FizzMessage & Partial<Pick<FizzReplyDto, 'actions' | 'cards'>>;
type ActionState = 'busy' | 'done' | { error: string };
const FIT_WORDS = { available: 'Free then', outside_window: 'Partly free', unavailable: 'Not free' } as const;

/**
 * Fizz: ask about your shifts, hours and things to do in plain words. Fizz only sees what you can
 * see in the app, and suggests changes for you to confirm; it never makes them itself.
 */
export function FizzPage() {
  const id = useId();
  const features = useFeatures();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [states, setStates] = useState<Record<string, ActionState>>({});
  const end = useRef<HTMLDivElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the conversation grows
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [turns.length, busy]);

  async function send(text: string) {
    const message = text.trim();
    if (!message || busy) return;
    const next: Turn[] = [...turns, { role: 'user', text: message }];
    setTurns(next);
    setDraft('');
    setBusy(true);
    setError(null);
    try {
      const reply = await api.fizz({
        messages: next.slice(-20).map(({ role, text: t }) => ({ role, text: t })),
      });
      setTurns([
        ...next,
        { role: 'assistant', text: reply.text, actions: reply.actions, cards: reply.cards },
      ]);
    } catch (err) {
      setError(errorMessage(err, 'Fizz couldn’t answer just now. Try again in a minute.'));
    } finally {
      setBusy(false);
    }
  }

  async function act(key: string, action: FizzActionDto) {
    if (action.kind === 'cant_work') {
      navigate('/shifts');
      return;
    }
    setStates((s) => ({ ...s, [key]: 'busy' }));
    try {
      if (action.kind === 'block_out')
        await api.availability.blockOut({ dates: action.dates, note: action.note });
      else await api.shifts.claim(action.shiftId);
      await queryClient.invalidateQueries({ queryKey: myShiftKeys.all });
      setStates((s) => ({ ...s, [key]: 'done' }));
    } catch (err) {
      setStates((s) => ({ ...s, [key]: { error: errorMessage(err, 'That didn’t work.') } }));
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    void send(draft);
  }

  if (features.isPending) return <Spinner />;
  if (!features.data?.fizz) {
    return (
      <div className="page narrow">
        <PageHeader title="Ask Fizz" />
        <div className="card">
          <EmptyState icon={<Sparkles />} title="Fizz isn't switched on">
            Lemon Fizz hasn't turned on the assistant yet. Everything it does is in the app as well.
          </EmptyState>
        </div>
      </div>
    );
  }

  return (
    <div className="page narrow fizz-page">
      <PageHeader
        title="Ask Fizz"
        description="Ask about your shifts, hours, availability and things to do. Fizz suggests changes for you to confirm; it never makes them on its own."
      />
      <section className="card fizz" aria-label="Conversation with Fizz">
        <div className="fizz-log" role="log" aria-live="polite" aria-relevant="additions">
          {turns.length === 0 ? (
            <div className="fizz-hello">
              <Sparkles aria-hidden />
              <p>
                Hi! I can check your shifts and hours, find open shifts, and block out days you can't work.
              </p>
            </div>
          ) : null}
          {turns.map((t, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: turns are only ever appended
            <div key={i} className={t.role === 'user' ? 'fizz-turn mine' : 'fizz-turn'}>
              <span className="visually-hidden">{t.role === 'user' ? 'You said:' : 'Fizz said:'}</span>
              <div className="fizz-bubble">{t.text}</div>
              {(t.cards ?? []).map((card, c) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: cards don't change
                <FizzCard key={c} card={card} />
              ))}
              {(t.actions ?? []).map((a, n) => {
                const key = `${i}:${n}`;
                const state = states[key];
                return (
                  <div key={key} className="fizz-action">
                    {state === 'done' ? (
                      <p className="small signed-line">
                        <Check aria-hidden /> Done: {a.label.charAt(0).toLowerCase() + a.label.slice(1)}.
                      </p>
                    ) : (
                      <>
                        <Button
                          variant="primary"
                          size="sm"
                          icon={a.kind === 'block_out' ? <CalendarX /> : undefined}
                          busy={state === 'busy'}
                          onClick={() => void act(key, a)}
                        >
                          {a.kind === 'cant_work' ? `${a.label}: choose how` : a.label}
                        </Button>
                        {state && typeof state === 'object' ? <FormError message={state.error} /> : null}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
          {busy ? (
            <div className="fizz-turn">
              <div className="fizz-bubble muted">Fizz is looking…</div>
            </div>
          ) : null}
          <div ref={end} />
        </div>
        {turns.length === 0 ? (
          <div className="row wrap fizz-suggestions">
            {FIZZ_SUGGESTIONS.map((s) => (
              <Button key={s} size="sm" onClick={() => void send(s)}>
                {s}
              </Button>
            ))}
          </div>
        ) : null}
        <FormError message={error} />
        <form className="fizz-compose" onSubmit={submit}>
          <label htmlFor={`${id}-ask`} className="visually-hidden">
            Ask Fizz
          </label>
          <textarea
            id={`${id}-ask`}
            className="textarea"
            rows={2}
            maxLength={2000}
            placeholder="Ask Fizz something…"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                void send(draft);
              }
            }}
          />
          <Button type="submit" variant="primary" icon={<Send />} busy={busy} disabled={!draft.trim()}>
            Send
          </Button>
        </form>
        <p className="small muted">
          Fizz uses Claude, an AI. It sees your own shifts, hours and availability, not other people's
          details, and the conversation isn't kept.
        </p>
      </section>
    </div>
  );
}

function FizzCard({ card }: { card: FizzCardDto }) {
  return (
    <div className="fizz-card">
      <p className="small">
        <strong>Who could cover {card.shift}</strong>
      </p>
      {card.people.length === 0 ? (
        <p className="small muted">Nobody else can work that roster then.</p>
      ) : (
        <ul className="plain-list small">
          {card.people.slice(0, 12).map((p) => (
            <li key={`${p.name}:${p.businesses.join()}`}>
              {p.name}
              {p.businesses.length ? <span className="muted"> · {p.businesses.join(', ')}</span> : null}
              <span className="muted"> · {FIT_WORDS[p.fit]}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="small muted">Ask them yourself, or choose “Can't work it?” on the shift.</p>
    </div>
  );
}
