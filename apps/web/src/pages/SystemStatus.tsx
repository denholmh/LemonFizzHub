import type { CheckState, StatusHourDto } from '@lemonfizz/shared';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, CircleMinus, CircleX, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button, EmptyState, PageHeader, Spinner } from '../components/ui';
import { api } from '../lib/api';
import { relative } from '../lib/format';
import { errorMessage } from '../lib/rostering';

const STATE_ICON: Record<CheckState, ReactNode> = {
  ok: <CircleCheck aria-hidden />,
  warning: <CircleAlert aria-hidden />,
  down: <CircleX aria-hidden />,
  off: <CircleMinus aria-hidden />,
};
const STATE_WORDS: Record<CheckState, string> = {
  ok: 'Working',
  warning: 'Needs a look',
  down: 'Not working',
  off: 'Off',
};
const SOURCE_WORDS = {
  api: 'App',
  worker: 'Background worker',
  notifications: 'Notifications',
  email: 'Email',
} as const;
const hourLabel = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-AU', { hour: 'numeric', timeZone: 'Australia/Adelaide' });

/**
 * System status, for the owner and admins who manage the team: whether each part of the Hub is
 * working, how busy and how quick it's been today, and recent server errors. Refreshes itself.
 */
export function SystemStatusPage() {
  const status = useQuery({
    queryKey: ['system-status'],
    queryFn: api.systemStatus,
    refetchInterval: 30_000,
  });
  const s = status.data;
  const worst = s?.checks.some((c) => c.state === 'down')
    ? 'down'
    : s?.checks.some((c) => c.state === 'warning')
      ? 'warning'
      : 'ok';

  return (
    <div className="page">
      <PageHeader
        eyebrow="Manage"
        title="System status"
        description="Whether each part of the Hub is working, how busy it's been, and recent errors. It checks again every 30 seconds."
        actions={
          <Button icon={<RefreshCw />} busy={status.isFetching} onClick={() => void status.refetch()}>
            Check now
          </Button>
        }
      />
      {status.isPending ? (
        <Spinner />
      ) : status.isError || !s ? (
        <div className="callout" role="alert">
          <CircleX aria-hidden /> {errorMessage(status.error, 'Could not reach the server to check.')}
        </div>
      ) : (
        <div className="stack" style={{ '--gap': '1.5rem' } as React.CSSProperties}>
          <div className={`status-summary ${worst}`} role="status">
            {STATE_ICON[worst]}
            <span>
              <strong>
                {worst === 'ok'
                  ? 'Everything is working'
                  : worst === 'warning'
                    ? 'Working, with something to look at'
                    : 'Something is not working'}
              </strong>
              <span className="small muted" style={{ display: 'block' }}>
                Checked {relative(s.checkedAt)} · version {s.version.slice(0, 7)} · this server up since{' '}
                {relative(s.api.startedAt)}, using {s.api.memoryMb} MB
              </span>
            </span>
          </div>

          <section className="card" aria-labelledby="checks-heading">
            <h2 id="checks-heading">Parts of the Hub</h2>
            <ul className="list status-checks">
              {s.checks.map((c) => (
                <li key={c.key} className={`list-row status-${c.state}`}>
                  <span className="status-icon">{STATE_ICON[c.state]}</span>
                  <span className="grow">
                    <strong>{c.label}</strong>
                    <span className="small muted" style={{ display: 'block' }}>
                      {c.detail}
                    </span>
                  </span>
                  <span className="small">{STATE_WORDS[c.state]}</span>
                </li>
              ))}
            </ul>
          </section>

          <Traffic hours={s.hours} />

          <section className="card stack" aria-labelledby="errors-heading">
            <h2 id="errors-heading">Recent errors</h2>
            {s.errors.length === 0 ? (
              <EmptyState icon={<CircleCheck />} title="No errors recorded">
                Server errors from the last week appear here.
              </EmptyState>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">When</th>
                      <th scope="col">Where</th>
                      <th scope="col">What happened</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.errors.map((e) => (
                      <tr key={`${e.at}:${e.where}`}>
                        <td className="nowrap">{relative(e.at)}</td>
                        <td>
                          {SOURCE_WORDS[e.source]}
                          <span className="small muted" style={{ display: 'block' }}>
                            {e.where}
                          </span>
                        </td>
                        <td className="small">{e.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="small muted">
              The last 50, kept for a week. The details are in the server logs, which the developer can read.
            </p>
          </section>
        </div>
      )}
    </div>
  );
}

/** The last day's requests, hour by hour, with how long they took. */
function Traffic({ hours }: { hours: StatusHourDto[] }) {
  const total = hours.reduce((n, h) => n + h.requests, 0);
  const slow = hours.reduce((n, h) => n + h.slow, 0);
  const errors = hours.reduce((n, h) => n + h.errors, 0);
  const ms = hours.reduce((n, h) => n + (h.averageMs ?? 0) * h.requests, 0);
  const peak = Math.max(1, ...hours.map((h) => h.requests));
  return (
    <section className="card stack" aria-labelledby="traffic-heading">
      <h2 id="traffic-heading">The last 24 hours</h2>
      <div className="grid stats">
        <div className="stat">
          <strong>{total.toLocaleString('en-AU')}</strong>
          <span className="small muted">Requests</span>
        </div>
        <div className="stat">
          <strong>{total ? `${Math.round(ms / total)} ms` : '–'}</strong>
          <span className="small muted">Average response</span>
        </div>
        <div className="stat">
          <strong>{slow}</strong>
          <span className="small muted">Slower than a second</span>
        </div>
        <div className="stat">
          <strong className={errors ? 'text-danger' : undefined}>{errors}</strong>
          <span className="small muted">Server errors</span>
        </div>
      </div>
      <div className="traffic" aria-hidden="true">
        {hours.map((h) => (
          <div key={h.hour} className="traffic-bar" title={`${hourLabel(h.hour)}: ${h.requests} requests`}>
            <div
              style={{ height: `${(h.requests / peak) * 100}%` }}
              className={h.errors ? 'has-errors' : undefined}
            />
          </div>
        ))}
      </div>
      <table className="visually-hidden">
        <caption>Requests by hour</caption>
        <thead>
          <tr>
            <th scope="col">Hour</th>
            <th scope="col">Requests</th>
            <th scope="col">Average response</th>
            <th scope="col">Server errors</th>
          </tr>
        </thead>
        <tbody>
          {hours.map((h) => (
            <tr key={h.hour}>
              <th scope="row">{hourLabel(h.hour)}</th>
              <td>{h.requests}</td>
              <td>{h.averageMs === null ? '–' : `${h.averageMs} ms`}</td>
              <td>{h.errors}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="small muted">
        Each bar is an hour, oldest on the left; red where there were errors. Counted by every server running
        the Hub.
      </p>
    </section>
  );
}
