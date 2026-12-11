import {
  type DraftProgressDto,
  type DraftStatusDto,
  dayLabel,
  type generateSchema,
  type RosterRunDto,
} from '@lemonfizz/shared';
import type { z } from 'zod';
import type { Actor } from '../access/actor';
import type { AppContext } from '../context';
import { conflict, HttpError } from '../lib/errors';
import { newId } from '../lib/ids';
import type { RosterRow } from './access';
import { type DraftHooks, DraftStopped, generateDraft, listRuns } from './generate';

/**
 * Drafts made in the background. Starting one gathers everything the engine needs while the
 * request waits, so a mistake (dates in the past, a shop closed all week) still comes straight
 * back; then the request returns and the engine works on. Where it's got to lives in Redis,
 * so any API container can answer "how's it going?" and pass on "stop".
 *
 * One draft per roster at a time. The state's expiry is renewed while the draft runs, so a
 * container that dies mid-draft frees the roster within a minute.
 */

type GenerateInput = z.output<typeof generateSchema>;

const STATE_TTL = 45;
const HEARTBEAT_MS = 10_000;
/** How long the end of a failed or stopped draft is remembered for whoever's watching. */
const END_TTL = 60 * 60;
const STOP_TTL = 10 * 60;

const stateKey = (rosterId: string) => `lf-draft:${rosterId}`;
const endKey = (runId: string) => `lf-draft-end:${runId}`;
const stopKey = (runId: string) => `lf-draft-stop:${runId}`;

/** Drafts this container is making, so shutting down can stop them and save what they have. */
const running = new Map<string, Promise<void>>();
/** For a draft made in parts, the part the engine is on: that's the run a stop goes to. */
const currentPart = new Map<string, string>();

/**
 * Starts a draft. Resolves once the engine is about to start (or rejects with whatever was
 * wrong before then); the draft carries on in the background.
 *
 * With several `parts` (a whole block), they're drafted one after another under the same lock
 * and progress, each saved as its own run, so each part counts what the ones before it drafted.
 * A stop keeps the part in hand and skips the rest; a later part that can't be drafted ends it
 * there, keeping the parts already made.
 */
export async function startDraft(
  ctx: AppContext,
  actor: Actor,
  roster: RosterRow,
  input: GenerateInput,
  parts: { from: string; to: string }[] = [{ from: input.from, to: input.to }],
): Promise<DraftProgressDto> {
  const runId = newId();
  const chained = parts.length > 1;
  const first = parts[0] ?? { from: input.from, to: input.to };
  const progress: DraftProgressDto = {
    id: runId,
    rosterId: roster.id,
    from: input.from,
    to: input.to,
    phase: 'preparing',
    startedAt: new Date().toISOString(),
    startedBy: { id: actor.id, name: actor.name },
    seconds: 0,
    limitSeconds: 0,
    neededMinutes: null,
    unfilledMinutes: null,
    stopping: false,
    part: 1,
    parts: parts.length,
    partFrom: first.from,
    partTo: first.to,
  };
  const key = stateKey(roster.id);
  if (!(await ctx.redis.set(key, JSON.stringify(progress), 'EX', STATE_TTL, 'NX'))) {
    throw conflict(
      'A draft is already being made for this roster. Please wait for it to finish, or stop it.',
    );
  }

  // Writes go one after another, at most twice a second (the latest always lands), and none
  // after the draft ends: a late write would bring it back.
  let writes = Promise.resolve();
  let finished = false;
  let lastWrite = 0;
  let later: NodeJS.Timeout | undefined;
  const save = (force = false) => {
    if (finished) return;
    const wait = lastWrite + 500 - Date.now();
    if (!force && wait > 0) {
      later ??= setTimeout(() => save(true), wait);
      return;
    }
    clearTimeout(later);
    later = undefined;
    lastWrite = Date.now();
    const value = JSON.stringify(progress);
    writes = writes
      .then(() => ctx.redis.set(key, value, 'EX', STATE_TTL))
      .then(
        () => undefined,
        (err) => ctx.log.warn({ err, runId }, 'could not save draft progress'),
      );
  };
  const heartbeat = setInterval(() => save(true), HEARTBEAT_MS);

  // A stop can land before the engine knows the run (while it's still gathering, or between
  // asking and starting). Check now and then, and pass it on.
  let stopChecked = 0;
  let stopSent = false;
  const passOnStop = () => {
    const now = Date.now();
    if (stopSent || now - stopChecked < 1000) return;
    stopChecked = now;
    void ctx.redis.exists(stopKey(runId)).then(
      (n) => {
        if (n && !stopSent) {
          stopSent = true;
          void ctx.engine.stop?.(currentPart.get(runId) ?? runId);
        }
      },
      () => undefined,
    );
  };

  let startedOk = false;
  let markReady: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  const hooks = (partRunId: string): DraftHooks & { runId: string } => ({
    runId: partRunId,
    async ready({ neededMinutes, limitSeconds }) {
      if (await ctx.redis.exists(stopKey(runId))) throw new DraftStopped();
      Object.assign(progress, {
        phase: 'drafting',
        neededMinutes,
        limitSeconds,
        seconds: 0,
        unfilledMinutes: null,
      });
      save(true);
      startedOk = true;
      markReady();
    },
    waiting() {
      progress.phase = 'waiting';
      save(true);
      passOnStop();
    },
    progress(p) {
      Object.assign(progress, { phase: 'drafting', seconds: p.seconds, unfilledMinutes: p.unfilledMinutes });
      save();
      passOnStop();
    },
    saving() {
      progress.phase = 'saving';
      save(true);
    },
  });

  const job = (async (): Promise<RosterRunDto[]> => {
    const runs: RosterRunDto[] = [];
    let note: string | undefined;
    for (const [i, part] of parts.entries()) {
      // A single draft is saved under the id the caller follows; parts each get their own.
      const partRunId = chained ? newId() : runId;
      currentPart.set(runId, partRunId);
      if (i > 0) {
        if (await ctx.redis.exists(stopKey(runId))) {
          note = `Stopped: drafts from ${dayLabel(part.from)} weren't made.`;
          break;
        }
        Object.assign(progress, { phase: 'preparing', part: i + 1, partFrom: part.from, partTo: part.to });
        save(true);
      }
      try {
        const run = await generateDraft(
          ctx,
          actor,
          roster,
          { ...input, from: part.from, to: part.to },
          hooks(partRunId),
        );
        runs.push(run);
        if (run.stoppedEarly && i < parts.length - 1) {
          note = `Stopped: drafts from ${dayLabel(parts[i + 1]?.from ?? part.to)} weren't made.`;
          break;
        }
      } catch (err) {
        if (i === 0) throw err;
        note =
          err instanceof DraftStopped
            ? `Stopped: drafts from ${dayLabel(part.from)} weren't made.`
            : `Drafts from ${dayLabel(part.from)} couldn't be made: ${err instanceof HttpError ? err.message : 'something went wrong'}`;
        if (!(err instanceof HttpError || err instanceof DraftStopped))
          ctx.log.error({ err, runId }, 'draft part failed');
        break;
      }
    }
    if (chained) {
      const last = runs[runs.length - 1];
      if (last) {
        const end: DraftStatusDto = { state: 'done', run: last, runs, ...(note ? { note } : {}) };
        await ctx.redis.set(endKey(runId), JSON.stringify(end), 'EX', END_TTL);
      }
    }
    return runs;
  })();

  const outcome = job
    .then(
      () => undefined,
      async (err: unknown) => {
        // Before the engine started, the request answers with the error itself.
        if (!startedOk) return;
        const end: DraftStatusDto =
          err instanceof DraftStopped
            ? { state: 'cancelled' }
            : err instanceof HttpError
              ? { state: 'failed', error: err.code, message: err.message }
              : { state: 'failed', error: 'internal', message: 'Something went wrong making the draft.' };
        if (!(err instanceof HttpError || err instanceof DraftStopped)) {
          ctx.log.error({ err, runId }, 'draft failed');
        }
        await ctx.redis.set(endKey(runId), JSON.stringify(end), 'EX', END_TTL);
      },
    )
    .catch((err) => ctx.log.error({ err, runId }, 'could not record how a draft ended'))
    .finally(async () => {
      clearInterval(heartbeat);
      clearTimeout(later);
      finished = true;
      await writes;
      await releaseIfMine(ctx, key, runId).catch(() => undefined);
      await ctx.redis.del(stopKey(runId)).catch(() => undefined);
      running.delete(runId);
      currentPart.delete(runId);
    });
  running.set(runId, outcome);

  try {
    await Promise.race([ready, job]);
  } catch (err) {
    await outcome;
    if (err instanceof DraftStopped)
      throw new HttpError(409, 'stopped', 'Someone stopped this draft before it started.');
    throw err;
  }
  return { ...progress };
}

/** The draft being made for a roster now, if any. */
export async function currentDraft(ctx: AppContext, rosterId: string): Promise<DraftProgressDto | null> {
  const raw = await ctx.redis.get(stateKey(rosterId));
  if (!raw) return null;
  const progress = JSON.parse(raw) as DraftProgressDto;
  progress.stopping = (await ctx.redis.exists(stopKey(progress.id))) > 0;
  return progress;
}

/** How a draft is going, or how it ended. */
export async function draftStatus(ctx: AppContext, rosterId: string, runId: string): Promise<DraftStatusDto> {
  const now = await currentDraft(ctx, rosterId);
  if (now?.id === runId) return { state: 'running', progress: now };
  // A draft in parts leaves its summary here; a single draft is saved under its own id.
  const end = await ctx.redis.get(endKey(runId));
  if (end) return JSON.parse(end) as DraftStatusDto;
  const [run] = await listRuns(ctx, rosterId, { runId, limit: 1 });
  if (run) return { state: 'done', run };
  return {
    state: 'failed',
    error: 'lost',
    message: 'This draft stopped before it finished, perhaps because the server restarted. Please try again.',
  };
}

/**
 * Asks a draft to stop. With a draft found already, the engine keeps the best so far and it's
 * saved as usual; before then, nothing changes.
 */
export async function stopDraft(ctx: AppContext, rosterId: string, runId: string): Promise<DraftStatusDto> {
  const now = await currentDraft(ctx, rosterId);
  if (now?.id !== runId) return draftStatus(ctx, rosterId, runId);
  await ctx.redis.set(stopKey(runId), '1', 'EX', STOP_TTL);
  // Another container may be running it: the stop flag reaches it within a second.
  await ctx.engine.stop?.(currentPart.get(runId) ?? runId);
  return { state: 'running', progress: { ...now, stopping: true } };
}

/**
 * Shutting down: stops this container's drafts, so each saves the best it has, and waits a
 * little for them to finish.
 */
export async function stopRunningDrafts(ctx: AppContext, waitMs = 15_000) {
  if (running.size === 0) return;
  const drafts = [...running.entries()];
  await Promise.all(
    drafts.map(async ([runId]) => {
      await ctx.redis.set(stopKey(runId), '1', 'EX', STOP_TTL).catch(() => undefined);
      await ctx.engine.stop?.(currentPart.get(runId) ?? runId);
    }),
  );
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.allSettled(drafts.map(([, p]) => p)),
    new Promise((resolve) => {
      timer = setTimeout(resolve, waitMs);
    }),
  ]);
  clearTimeout(timer);
}

/** Frees the roster, unless another draft has it by now. */
async function releaseIfMine(ctx: AppContext, key: string, runId: string) {
  const raw = await ctx.redis.get(key);
  if (raw && (JSON.parse(raw) as DraftProgressDto).id === runId) await ctx.redis.del(key);
}
