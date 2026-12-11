import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { recordError, recordWorkerBeat, watchedMailer } from './admin/health';
import { remindRenewals } from './agreements/renewals';
import { sendDueAnnouncements } from './announcements/routes';
import { pruneAudit } from './audit/log';
import { loadConfig, primaryWebOrigin } from './config';
import { createDb } from './db/client';
import { removeStaleUploads } from './files/routes';
import { diskStore } from './files/store';
import { remindDueForms, sendDueForms } from './forms/routes';
import { createLogger } from './logger';
import { createMailer } from './mail/mailer';
import { sendChatDigests } from './notifications/chatDigest';
import { createProcessor } from './notifications/processor';
import { createPushProvider } from './notifications/push';
import { createNotifyQueue, NOTIFY_QUEUE, type NotifyJob } from './notifications/queue';
import { remindDocuments } from './people/documents';
import { createRedisEmitter } from './realtime/emitter';
import { remindAvailabilityRequests } from './rostering/availabilityRequests';
import { escalateOverdueCover } from './rostering/cover';
import { remindUpcomingShifts } from './rostering/reminders';
import { addLateJoiners, remindDueTasks } from './tasks/routes';

/**
 * Background worker: push notifications, inbox fan-out, scheduled announcements, cover
 * deadlines, shift reminders and tidying unsent uploads. Runs as its own container.
 */
const config = loadConfig();
const log = createLogger(config, 'worker');
const { db, sql } = createDb(config.DATABASE_URL, { max: 5 });
const redis = new Redis(config.REDIS_URL);
const queue = createNotifyQueue(config.REDIS_URL);
const files = diskStore(config.FILES_DIR);
const mailer = watchedMailer(createMailer(config, log), redis);

const worker = new Worker<NotifyJob>(
  NOTIFY_QUEUE,
  createProcessor({
    db,
    push: createPushProvider(config, log),
    realtime: createRedisEmitter(redis),
    queue,
    log,
    mailer,
    webOrigin: primaryWebOrigin(config),
  }),
  { connection: { url: config.REDIS_URL }, concurrency: 5 },
);

worker.on('failed', (job, err) => {
  log.error({ jobId: job?.id, name: job?.name, err }, 'job failed');
  recordError(redis, {
    source: 'notifications',
    where: `notification job ${job?.name ?? ''}`.trim(),
    status: null,
    message: err.message,
  });
});
worker.on('ready', () => log.info('worker ready'));

/**
 * Every minute: send scheduled announcements and forms that are due. Every five: cover requests
 * past their deadline go to the admins, forms closing (or tasks due) within a day remind
 * whoever hasn't finished, newcomers get onboarding tasks, people on tomorrow's shifts get a
 * reminder from 5pm, and people asked to check their availability by tomorrow who haven't get
 * one from 9am, as do businesses yet to say if they're staying, a week before the renewal
 * deadline. Every hour: remove
 * uploads nobody sent, and email people without the phone app about chats waiting for them (once
 * a day at most). Every day: drop audit events over two years old.
 */
let checking = false;
let tick = 0;
const scheduled = async () => {
  if (checking) return;
  checking = true;
  try {
    const sent = await sendDueAnnouncements({ db, notifyQueue: queue });
    if (sent) log.info({ sent }, 'announcements sent');
    const formsSent = await sendDueForms({ db, notifyQueue: queue });
    if (formsSent) log.info({ formsSent }, 'scheduled forms sent');
    if (tick % 5 === 0) {
      const escalated = await escalateOverdueCover({ db, notifyQueue: queue });
      if (escalated) log.info({ escalated }, 'cover requests escalated');
      const reminded = await remindDueForms({ db, notifyQueue: queue });
      if (reminded) log.info({ reminded }, 'form reminders sent');
      const taskReminders = await remindDueTasks({ db, notifyQueue: queue });
      if (taskReminders) log.info({ taskReminders }, 'task reminders sent');
      const lateJoiners = await addLateJoiners({ db, notifyQueue: queue });
      if (lateJoiners) log.info({ lateJoiners }, 'onboarding tasks given to newcomers');
      const shiftReminders = await remindUpcomingShifts({ db, notifyQueue: queue });
      if (shiftReminders) log.info({ shiftReminders }, 'shift reminders sent');
      const availabilityReminders = await remindAvailabilityRequests({ db, notifyQueue: queue });
      if (availabilityReminders) log.info({ availabilityReminders }, 'availability reminders sent');
      const renewalReminders = await remindRenewals({ db, notifyQueue: queue });
      if (renewalReminders) log.info({ renewalReminders }, 'renewal reminders sent');
      const documentReminders = await remindDocuments({ db, notifyQueue: queue });
      if (documentReminders) log.info({ documentReminders }, 'document reminders sent');
    }
    if (tick % 60 === 30) {
      const digests = await sendChatDigests({ db, mailer, webOrigin: primaryWebOrigin(config), log });
      if (digests) log.info({ digests }, 'unread chat emails sent');
    }
    if (tick % 60 === 0) {
      const removed = await removeStaleUploads({ db, files });
      if (removed) log.info({ removed }, 'unsent uploads removed');
    }
    if (tick % 1440 === 0) {
      const pruned = await pruneAudit(db);
      if (pruned) log.info({ pruned }, 'old audit events removed');
    }
    tick++;
    recordWorkerBeat(redis, true);
  } catch (err) {
    log.error({ err }, 'scheduled check failed');
    const message = err instanceof Error ? err.message : String(err);
    recordWorkerBeat(redis, false, message);
    recordError(redis, { source: 'worker', where: 'scheduled checks', status: null, message });
  } finally {
    checking = false;
  }
};
const coverTimer = setInterval(() => void scheduled(), 60_000);
void scheduled();

const shutdown = async (signal: string) => {
  log.info({ signal }, 'shutting down');
  clearInterval(coverTimer);
  await worker.close();
  await queue.close();
  redis.disconnect();
  await sql.end({ timeout: 5 });
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));
