import { HttpError } from '../lib/errors';

/**
 * Client for the roster engine (services/roster-engine): OR-Tools CP-SAT behind a small JSON
 * HTTP server on the private network. Times are minutes after local midnight on each date.
 */

export interface EngineDay {
  date: string;
  opens: number;
  closes: number;
  staff: number;
  /** Shifts already filling a place: published or locked. */
  kept: { start: number; end: number }[];
}

export interface EnginePersonDay {
  /** When they can work. */
  windows: [number, number][];
  /** Shifts they already have anywhere. */
  busy: [number, number][];
  /** How many shifts they already have that day. */
  booked: number;
}

export interface EnginePerson {
  id: string;
  business: string | null;
  days: Record<string, EnginePersonDay>;
  /** Personal rules, where set. */
  minShiftMinutes?: number;
  maxShiftMinutes?: number;
  /** Clear days needed between shifts, and dates they already work (any shop, either side). */
  restDays?: number;
  busyDates?: string[];
  /** Per week: what's left of their weekly limits after shifts already booked. */
  weeks?: { dates: string[]; maxShifts?: number; maxMinutes?: number; preferMinutes?: number }[];
  /** Preferences: dates they'd rather not work or like to, and times they'd rather not start before or finish after. */
  avoidDates?: string[];
  preferDates?: string[];
  softStart?: number;
  softFinish?: number;
}

export interface EngineProblem {
  days: EngineDay[];
  people: EnginePerson[];
  businesses: { id: string; targetMinutes: number; requiredMinutes: number }[];
  stepMinutes: number;
  minShiftMinutes: number;
  maxShiftMinutes: number;
  maxShiftsPerDay: number;
  timeLimitSeconds: number;
  /** The draft being replaced: kept where nothing needs to change. */
  previous?: { person: string; date: string; start: number; end: number }[];
}

export interface EngineResult {
  status: 'optimal' | 'feasible' | 'failed';
  /** Stopped early on request: the best draft found by then (or none, when `failed`). */
  stopped?: boolean;
  seconds: number;
  assignments: { person: string; date: string; start: number; end: number }[];
  gaps: { date: string; start: number; end: number; missing: number }[];
  businesses: { id: string; assignedMinutes: number; capacityMinutes: number }[];
  people: { id: string; assignedMinutes: number; capacityMinutes: number }[];
}

/** How a solve is going, about once a second. */
export interface EngineProgress {
  seconds: number;
  /** Drafts found so far, each better than the last. */
  solutions: number;
  /** Staffed minutes the best draft so far leaves unfilled; null before the first. */
  unfilledMinutes: number | null;
}

export interface SolveOptions {
  /** Names the solve, so `stop` can end it. */
  runId?: string;
  onProgress?: (progress: EngineProgress) => void;
  /** The engine is busy with other drafts; this one waits its turn. */
  onWaiting?: () => void;
}

export interface RosterEngine {
  solve(problem: EngineProblem, options?: SolveOptions): Promise<EngineResult>;
  /** Ends a solve early. The engine keeps the best draft it has found. */
  stop?(runId: string): Promise<void>;
}

const unavailable = () =>
  new HttpError(
    503,
    'engine_unavailable',
    "Automatic rostering isn't available right now. Please try again shortly, or build the roster by hand.",
  );

const NDJSON = 'application/x-ndjson';
/** The engine sends a line at least every second or so; this long without one, it's gone. */
const SILENCE_MS = 30_000;

type EngineLine =
  | ({ type: 'progress' } & EngineProgress)
  | { type: 'waiting' }
  | ({ type: 'result' } & EngineResult)
  | { type: 'error'; error: string; message?: string };

export function httpEngine(baseUrl: string): RosterEngine {
  const base = baseUrl.replace(/\/$/, '');
  return {
    /**
     * Asks for a stream: a line of progress about once a second, then the result. An engine
     * that doesn't stream (an older one) answers with the result alone, which works too.
     */
    async solve(problem, options = {}) {
      const abort = new AbortController();
      let timer = setTimeout(() => abort.abort(), SILENCE_MS);
      const heard = () => {
        clearTimeout(timer);
        timer = setTimeout(() => abort.abort(), SILENCE_MS);
      };
      try {
        let res: Response;
        try {
          res = await fetch(`${base}/solve`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', accept: NDJSON },
            body: JSON.stringify(options.runId ? { ...problem, runId: options.runId } : problem),
            signal: abort.signal,
          });
        } catch {
          throw unavailable();
        }
        if (res.status === 400) {
          const body = (await res.json().catch(() => ({}))) as { message?: string };
          throw new HttpError(400, 'bad_request', body.message ?? 'The roster engine rejected the request');
        }
        if (!res.ok) throw unavailable();
        if (!res.headers.get('content-type')?.includes(NDJSON) || !res.body) {
          return (await res.json()) as EngineResult;
        }

        let result: EngineResult | null = null;
        const handle = (text: string) => {
          const line = JSON.parse(text) as EngineLine;
          if (line.type === 'progress') options.onProgress?.(line);
          else if (line.type === 'waiting') options.onWaiting?.();
          else if (line.type === 'result') {
            const { type: _, ...rest } = line;
            result = rest;
          } else if (line.error === 'bad_request') {
            throw new HttpError(400, 'bad_request', line.message ?? 'The roster engine rejected the request');
          } else throw unavailable();
        };
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffered = '';
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            heard();
            buffered += value;
            for (let at = buffered.indexOf('\n'); at >= 0; at = buffered.indexOf('\n')) {
              const text = buffered.slice(0, at).trim();
              buffered = buffered.slice(at + 1);
              if (text) handle(text);
            }
          }
          if (buffered.trim()) handle(buffered.trim());
        } catch (err) {
          if (err instanceof HttpError) throw err;
          throw unavailable();
        }
        if (!result) throw unavailable();
        return result;
      } finally {
        clearTimeout(timer);
      }
    },

    async stop(runId) {
      await fetch(`${base}/stop`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: runId }),
        signal: AbortSignal.timeout(5000),
      }).catch(() => undefined);
    },
  };
}
