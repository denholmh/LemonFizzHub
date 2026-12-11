/** How the system is doing, for the owner and admins who manage the team. */

export const CHECK_STATES = ['ok', 'warning', 'down', 'off'] as const;
export type CheckState = (typeof CHECK_STATES)[number];

export interface StatusCheckDto {
  key: 'database' | 'redis' | 'engine' | 'worker' | 'notifications' | 'email' | 'files' | 'ai' | 'push';
  label: string;
  state: CheckState;
  /** In plain words: "Answering in 3 ms", "Last ran 40 seconds ago". */
  detail: string;
}

export interface StatusHourDto {
  /** The hour's start, ISO. */
  hour: string;
  requests: number;
  /** Average response time, in milliseconds; null with no requests. */
  averageMs: number | null;
  slow: number;
  errors: number;
}

export interface StatusErrorDto {
  at: string;
  source: 'api' | 'worker' | 'notifications' | 'email';
  where: string;
  status: number | null;
  message: string;
}

export interface SystemStatusDto {
  checkedAt: string;
  /** The release running (a commit), or "dev". */
  version: string;
  /** This API container: how long it's been up, and its memory. */
  api: { startedAt: string; memoryMb: number; node: string };
  checks: StatusCheckDto[];
  /** The last 24 hours of API traffic, oldest first. */
  hours: StatusHourDto[];
  /** The most recent server errors, newest first. */
  errors: StatusErrorDto[];
}
