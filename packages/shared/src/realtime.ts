import type { MessageDto, NotificationDto, UserRef } from './dto';

/** Socket.IO is mounted on the API host at this path (wss://api.<domain>/realtime). */
export const REALTIME_PATH = '/realtime';

/**
 * Events the server pushes to clients. Every event is also recoverable over REST,
 * so a client that was offline re-syncs with GET /conversations and GET /conversations/:id/messages?after=.
 */
export interface ServerToClientEvents {
  'message.created': (message: MessageDto) => void;
  /** Sent to every member: drives read receipts and keeps the reader's other devices' badges in sync. */
  'conversation.read': (payload: { conversationId: string; userId: string; messageId: string }) => void;
  /** Membership or settings changed (you were added, a chat was created for you); refetch the list. */
  'conversation.updated': (payload: { conversationId: string }) => void;
  'notification.created': (notification: NotificationDto) => void;
  typing: (payload: { conversationId: string; user: UserRef }) => void;
}

/** Events clients send. Messages are sent over REST (idempotent, retryable), not over the socket. */
export interface ClientToServerEvents {
  /**
   * Tell the server which conversation is on screen (null when none, or the app/tab is hidden).
   * Push notifications are skipped for a conversation the user is actively looking at.
   */
  'conversation.focus': (payload: { conversationId: string | null }) => void;
  typing: (payload: { conversationId: string }) => void;
}
