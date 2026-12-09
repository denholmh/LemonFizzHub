import { type ClientToServerEvents, REALTIME_PATH, type ServerToClientEvents } from '@lemonfizz/shared';
import { io, type Socket } from 'socket.io-client';

export type RealtimeSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export interface RealtimeOptions {
  /** API origin, e.g. https://api.hub.example.com */
  url: string;
  /** Returns a fresh access token; called on every (re)connect. */
  getToken: () => Promise<string | null>;
}

/**
 * Opens the realtime connection. Socket.IO reconnects automatically; on every
 * reconnect the client should re-fetch conversations to fill any gap.
 */
export function connectRealtime({ url, getToken }: RealtimeOptions): RealtimeSocket {
  return io(url, {
    path: REALTIME_PATH,
    transports: ['websocket'],
    auth: (cb) => {
      getToken().then(
        (token) => cb({ token }),
        () => cb({ token: null }),
      );
    },
  });
}
