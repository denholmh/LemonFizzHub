import type { ServerToClientEvents } from '@lemonfizz/shared';
import { Emitter } from '@socket.io/redis-emitter';
import type { Redis } from 'ioredis';
import { type RealtimeEmitter, userRoom } from '../context';

/** Lets the worker (no HTTP server) push events to sockets held by any API container. */
export function createRedisEmitter(redis: Redis): RealtimeEmitter {
  const emitter = new Emitter<ServerToClientEvents>(redis);
  return {
    toUsers(userIds, event, ...args) {
      if (userIds.length === 0) return;
      emitter.to(userIds.map(userRoom)).emit(event, ...args);
    },
    disconnectUser(userId) {
      emitter.in(userRoom(userId)).disconnectSockets(true);
    },
  };
}
