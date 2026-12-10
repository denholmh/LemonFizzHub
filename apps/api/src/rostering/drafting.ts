import type { DraftProgressDto, DraftStatusDto, generateSchema } from '@lemonfizz/shared';
import type { z } from 'zod';
import type { Actor } from '../access/actor';
import type { AppContext } from '../context';
import { conflict, HttpError } from '../lib/errors';
import { newId } from '../lib/ids';
import type { RosterRow } from './access';
import { DraftStopped, generateDraft, listRuns } from './generate';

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

/**
 * Starts a draft. Resolves once the engine is about to start (or rejects with whatever was
 * wrong before then); the draft carries on in the background.
 */
export async function startDraft(
  ctx: AppContext,
  actor: Actor,
  roster: RosterRow,
  input: GenerateInput,
): Promise<DraftProgressDto> {
  const runId = newId();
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
          void ctx.engine.stop?.(runId);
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
  const job = generateDraft(ctx, actor, roster, input, {
    runId,
    async ready({ neededMinutes, limitSeconds }) {
      if (await ctx.redis.exists(stopKey(runId))) throw new DraftStopped();
      Object.assign(progress, { phase: 'drafting', neededMinutes, limitSeconds });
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
  const [run] = await listRuns(ctx, rosterId, { runId, limit: 1 });
  if (run) return { state: 'done', run };
  const end = await ctx.redis.get(endKey(runId));
  if (end) return JSON.parse(end) as DraftStatusDto;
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
  await ctx.engine.stop?.(runId);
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
      await ctx.engine.stop?.(runId);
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
