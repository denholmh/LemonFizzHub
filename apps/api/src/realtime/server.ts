import {
  type ClientToServerEvents,
  focusPayloadSchema,
  REALTIME_PATH,
  type ServerToClientEvents,
  typingPayloadSchema,
} from '@lemonfizz/shared';
import { createAdapter } from '@socket.io/redis-adapter';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { Server } from 'socket.io';
import { type AppContext, focusRoom, type RealtimeApi, userRoom } from '../context';
import { conversationMembers, users } from '../db/schema';

interface SocketData {
  userId: string;
  name: string;
  focus: string | null;
}

export type RealtimeServer = Server<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  SocketData
>;

/**
 * Socket.IO on the API's HTTP server. Clients authenticate with their access token; each socket
 * joins `user:<id>` and the server addresses users (never raw conversation rooms), so who receives
 * what is always decided by the server's membership rules at emit time.
 *
 * The Redis adapter lets several API containers (and the worker, via the Redis emitter) reach any socket.
 */
export function attachRealtime(
  app: FastifyInstance,
  ctx: AppContext,
): { io: RealtimeServer; api: RealtimeApi } {
  const io: RealtimeServer = new Server(app.server, {
    path: REALTIME_PATH,
    serveClient: false,
    cors: { origin: ctx.config.webOrigins, credentials: true },
    // Keep comfortably under nginx-proxy's default 60s proxy_read_timeout.
    pingInterval: 25_000,
    pingTimeout: 20_000,
  });

  const pub = ctx.redis.duplicate();
  const sub = ctx.redis.duplicate();
  io.adapter(createAdapter(pub, sub));

  io.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    const claims = typeof token === 'string' ? await ctx.tokens.verify(token) : null;
    if (!claims) return next(new Error('unauthorized'));
    const [user] = await ctx.db
      .select({ id: users.id, name: users.name, status: users.status })
      .from(users)
      .where(eq(users.id, claims.userId))
      .limit(1);
    if (!user || user.status === 'disabled') return next(new Error('unauthorized'));
    socket.data = { userId: user.id, name: user.name, focus: null };
    next();
  });

  io.on('connection', (socket) => {
    const { userId } = socket.data;
    socket.join(userRoom(userId));

    socket.on('conversation.focus', (payload) => {
      const parsed = focusPayloadSchema.safeParse(payload);
      if (!parsed.success) return;
      if (socket.data.focus) socket.leave(focusRoom(socket.data.focus));
      socket.data.focus = parsed.data.conversationId;
      if (parsed.data.conversationId) socket.join(focusRoom(parsed.data.conversationId));
    });

    socket.on('typing', async (payload) => {
      const parsed = typingPayloadSchema.safeParse(payload);
      if (!parsed.success) return;
      const conversationId = parsed.data.conversationId;
      const members = await ctx.db
        .select({ userId: conversationMembers.userId })
        .from(conversationMembers)
        .where(eq(conversationMembers.conversationId, conversationId));
      if (!members.some((m) => m.userId === userId)) return;
      const rooms = members.filter((m) => m.userId !== userId).map((m) => userRoom(m.userId));
      if (rooms.length) {
        io.to(rooms).emit('typing', { conversationId, user: { id: userId, name: socket.data.name } });
      }
    });
  });

  const api: RealtimeApi = {
    toUsers(userIds, event, ...args) {
      if (userIds.length === 0) return;
      io.to(userIds.map(userRoom)).emit(event, ...args);
    },
    disconnectUser(userId) {
      io.in(userRoom(userId)).disconnectSockets(true);
    },
    async focusedUserIds(conversationId) {
      try {
        const sockets = await io.in(focusRoom(conversationId)).fetchSockets();
        return [...new Set(sockets.map((s) => s.data.userId))];
      } catch (err) {
        // A slow peer must never block sending; worst case the user gets a push they didn't need.
        ctx.log.warn({ err }, 'focusedUserIds failed');
        return [];
      }
    },
  };

  app.addHook('onClose', async () => {
    await new Promise<void>((resolve) => io.close(() => resolve()));
    pub.disconnect();
    sub.disconnect();
  });

  return { io, api };
}

/** Convenience for membership checks elsewhere. */
export async function isMember(ctx: AppContext, conversationId: string, userId: string): Promise<boolean> {
  const rows = await ctx.db
    .select({ userId: conversationMembers.userId })
    .from(conversationMembers)
    .where(
      and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.userId, userId)),
    )
    .limit(1);
  return rows.length > 0;
}
