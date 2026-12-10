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
  weeks?: { dates: string[]; maxShifts?: number; maxMinutes?: number }[];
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
}

export interface EngineResult {
  status: 'optimal' | 'feasible' | 'failed';
  seconds: number;
  assignments: { person: string; date: string; start: number; end: number }[];
  gaps: { date: string; start: number; end: number; missing: number }[];
  businesses: { id: string; assignedMinutes: number; capacityMinutes: number }[];
  people: { id: string; assignedMinutes: number; capacityMinutes: number }[];
}

export interface RosterEngine {
  solve(problem: EngineProblem): Promise<EngineResult>;
}

const unavailable = () =>
  new HttpError(
    503,
    'engine_unavailable',
    "Automatic rostering isn't available right now. Please try again shortly, or build the roster by hand.",
  );

export function httpEngine(baseUrl: string): RosterEngine {
  const url = `${baseUrl.replace(/\/$/, '')}/solve`;
  return {
    async solve(problem) {
      let res: Response;
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(problem),
          // The engine stops at its time limit; allow for building the model and the network.
          signal: AbortSignal.timeout((problem.timeLimitSeconds + 30) * 1000),
        });
      } catch {
        throw unavailable();
      }
      if (res.status === 400) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        throw new HttpError(400, 'bad_request', body.message ?? 'The roster engine rejected the request');
      }
      if (!res.ok) throw unavailable();
      return (await res.json()) as EngineResult;
    },
  };
}
