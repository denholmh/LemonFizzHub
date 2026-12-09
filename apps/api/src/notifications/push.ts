import { Expo, type ExpoPushMessage } from 'expo-server-sdk';
import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../config';

export interface PushMessage {
  token: string;
  title: string;
  body: string;
  data: Record<string, unknown>;
  /** Android notification channel; the mobile app creates "messages" and "roster". */
  channelId?: 'messages' | 'roster' | 'default';
  badge?: number;
}

export type PushTicket =
  | { token: string; status: 'ok'; receiptId: string }
  | { token: string; status: 'error'; deviceGone: boolean; message: string };

export type PushReceipt =
  | { receiptId: string; status: 'ok' }
  | { receiptId: string; status: 'error'; deviceGone: boolean };

/** Abstracts the delivery service so we can swap Expo for direct APNs/FCM later without touching callers. */
export interface PushProvider {
  isValidToken(token: string): boolean;
  send(messages: PushMessage[]): Promise<PushTicket[]>;
  receipts(receiptIds: string[]): Promise<PushReceipt[]>;
}

export class ExpoPushProvider implements PushProvider {
  private readonly expo: Expo;

  constructor(accessToken?: string) {
    this.expo = new Expo({ accessToken });
  }

  isValidToken(token: string) {
    return Expo.isExpoPushToken(token);
  }

  async send(messages: PushMessage[]): Promise<PushTicket[]> {
    const expoMessages: ExpoPushMessage[] = messages.map((m) => ({
      to: m.token,
      title: m.title,
      body: m.body,
      data: m.data,
      sound: 'default',
      channelId: m.channelId ?? 'default',
      badge: m.badge,
      priority: 'high',
    }));
    const tickets: PushTicket[] = [];
    let index = 0;
    for (const chunk of this.expo.chunkPushNotifications(expoMessages)) {
      const results = await this.expo.sendPushNotificationsAsync(chunk);
      for (const result of results) {
        const token = messages[index++]?.token ?? '';
        if (result.status === 'ok') {
          tickets.push({ token, status: 'ok', receiptId: result.id });
        } else {
          tickets.push({
            token,
            status: 'error',
            deviceGone: result.details?.error === 'DeviceNotRegistered',
            message: result.message,
          });
        }
      }
    }
    return tickets;
  }

  async receipts(receiptIds: string[]): Promise<PushReceipt[]> {
    const out: PushReceipt[] = [];
    for (const chunk of this.expo.chunkPushNotificationReceiptIds(receiptIds)) {
      const map = await this.expo.getPushNotificationReceiptsAsync(chunk);
      for (const [receiptId, receipt] of Object.entries(map)) {
        out.push(
          receipt.status === 'ok'
            ? { receiptId, status: 'ok' }
            : { receiptId, status: 'error', deviceGone: receipt.details?.error === 'DeviceNotRegistered' },
        );
      }
    }
    return out;
  }
}

/** Development provider: logs instead of sending. */
export class LogPushProvider implements PushProvider {
  constructor(private readonly log: FastifyBaseLogger) {}
  isValidToken(token: string) {
    return token.length > 0;
  }
  async send(messages: PushMessage[]): Promise<PushTicket[]> {
    for (const m of messages)
      this.log.info({ token: m.token, title: m.title, body: m.body }, 'push (log provider)');
    return messages.map((m, i) => ({ token: m.token, status: 'ok', receiptId: `log-${Date.now()}-${i}` }));
  }
  async receipts(receiptIds: string[]): Promise<PushReceipt[]> {
    return receiptIds.map((receiptId) => ({ receiptId, status: 'ok' }));
  }
}

export function createPushProvider(config: Config, log: FastifyBaseLogger): PushProvider {
  return config.PUSH_PROVIDER === 'expo'
    ? new ExpoPushProvider(config.EXPO_ACCESS_TOKEN)
    : new LogPushProvider(log);
}
