import type { CalendarFeedDto } from '@lemonfizz/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Copy, ExternalLink, RefreshCw } from 'lucide-react';
import { useId, useState } from 'react';
import { Button, Dialog, FormError, Spinner, useToast } from '../components/ui';
import { api } from '../lib/api';
import { relative } from '../lib/format';
import { errorMessage } from '../lib/rostering';

const feedKey = ['calendar-feed'] as const;

/** Opens the dialog for subscribing to your shifts from a calendar app. */
export function CalendarLinkButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button icon={<CalendarPlus />} onClick={() => setOpen(true)}>
        Add to my calendar
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Add your shifts to your calendar">
        <CalendarLinkPanel />
      </Dialog>
    </>
  );
}

function CalendarLinkPanel() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const state = useQuery({ queryKey: feedKey, queryFn: api.calendar.feed });
  const [busy, setBusy] = useState<'make' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function make(replacing: boolean) {
    if (
      replacing &&
      !window.confirm(
        'Get a new link? The current one stops working, so calendars using it stop updating until you add the new one.',
      )
    )
      return;
    setBusy('make');
    setError(null);
    try {
      const feed = await api.calendar.createFeed();
      queryClient.setQueryData(feedKey, { feed });
      if (replacing) toast('New link ready. The old one no longer works.');
    } catch (err) {
      setError(errorMessage(err, 'Could not make a calendar link.'));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!window.confirm('Turn off your calendar link? Calendars using it stop getting your shifts.')) return;
    setBusy('remove');
    setError(null);
    try {
      await api.calendar.removeFeed();
      queryClient.setQueryData(feedKey, { feed: null });
      toast('Calendar link turned off');
    } catch (err) {
      setError(errorMessage(err, 'Could not turn off the link.'));
    } finally {
      setBusy(null);
    }
  }

  if (state.isPending) return <Spinner />;
  if (state.isError) return <FormError message={errorMessage(state.error, 'Could not load your link.')} />;
  const feed = state.data.feed;

  if (!feed) {
    return (
      <div className="stack">
        <p>
          Your published shifts can appear in Apple Calendar, Google Calendar or Outlook, and stay up to date
          as the roster changes.
        </p>
        <p className="small muted">
          On your phone, the Lemon Fizz app can put shifts straight into your phone's calendar instead: turn
          on "Add shifts to my calendar" under More.
        </p>
        <FormError message={error} />
        <div className="row">
          <Button
            variant="primary"
            icon={<CalendarPlus />}
            busy={busy === 'make'}
            onClick={() => void make(false)}
          >
            Make my calendar link
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="stack">
      <div className="row wrap">
        <a className="btn btn-primary" href={feed.webcalUrl}>
          <CalendarPlus aria-hidden /> Apple Calendar or Outlook
        </a>
        <a className="btn btn-secondary" href={feed.googleUrl} target="_blank" rel="noreferrer">
          <ExternalLink aria-hidden /> Google Calendar
        </a>
      </div>
      <CopyLink feed={feed} />
      <p className="small muted">
        New shifts and changes show up on their own. Apple Calendar and Outlook usually check every hour or
        so; Google Calendar can take up to a day. Shifts from the last month and the next three months are
        included.
      </p>
      <p className="small muted">
        {feed.lastFetchedAt
          ? `A calendar app last checked ${relative(feed.lastFetchedAt)}.`
          : 'No calendar has used this link yet.'}{' '}
        Anyone with the link can see your shifts, so keep it to yourself. If it gets shared by mistake, get a
        new link.
      </p>
      <FormError message={error} />
      <div className="row wrap">
        <Button icon={<RefreshCw />} busy={busy === 'make'} disabled={!!busy} onClick={() => void make(true)}>
          Get a new link
        </Button>
        <Button variant="ghost" busy={busy === 'remove'} disabled={!!busy} onClick={() => void remove()}>
          Turn off
        </Button>
      </div>
    </div>
  );
}

function CopyLink({ feed }: { feed: CalendarFeedDto }) {
  const toast = useToast();
  const id = useId();
  async function copy() {
    try {
      await navigator.clipboard.writeText(feed.url);
      toast('Link copied');
    } catch {
      toast('Could not copy. Select the link and copy it instead.', 'error');
    }
  }
  return (
    <div className="field">
      <label htmlFor={id}>Or add it by address</label>
      <div className="row" style={{ '--gap': '0.4rem' } as React.CSSProperties}>
        <input
          id={id}
          className="input grow"
          readOnly
          value={feed.url}
          onFocus={(e) => e.currentTarget.select()}
        />
        <Button icon={<Copy />} onClick={() => void copy()}>
          Copy
        </Button>
      </div>
      <span className="small muted">
        In Google Calendar: Other calendars, then From URL. In Outlook: Add calendar, then Subscribe from web.
      </span>
    </div>
  );
}
