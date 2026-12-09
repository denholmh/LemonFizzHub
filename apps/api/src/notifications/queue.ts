import type { NotificationType } from '@lemonfizz/shared';
import { Queue } from 'bullmq';

export const NOTIFY_QUEUE = 'notify';

export type NotifyJob =
  | {
      kind: 'message.created';
      messageId: string;
      /** Recipients currently looking at this conversation; they get no push. */
      skipUserIds: string[];
    }
  | {
      kind: 'notify';
      userIds: string[];
      type: NotificationType;
      title: string;
      body: string;
      data?: Record<string, unknown>;
    }
  | {
      kind: 'push.receipts';
      /** receiptId -> device push token */
      receipts: Record<string, string>;
    };

export type NotifyQueue = Queue<NotifyJob>;

export function createNotifyQueue(redisUrl: string): NotifyQueue {
  return new Queue<NotifyJob>(NOTIFY_QUEUE, {
    connection: { url: redisUrl },
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: { age: 24 * 3600, count: 1000 },
      removeOnFail: { age: 7 * 24 * 3600 },
    },
  });
}
