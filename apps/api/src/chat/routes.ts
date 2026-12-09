import {
  createGroupSchema,
  listMessagesQuerySchema,
  markReadSchema,
  muteConversationSchema,
  openDirectSchema,
  searchMessagesQuerySchema,
  sendMessageSchema,
} from '@lemonfizz/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireActor } from '../auth/plugin';
import { parse } from '../lib/errors';
import type { ChatService } from './service';

const idParams = z.object({ id: z.uuid() });

export function chatRoutes(app: FastifyInstance, chat: ChatService) {
  app.get('/conversations', async (req) => chat.list(requireActor(req)));

  app.post('/conversations', async (req) =>
    chat.createGroup(requireActor(req), parse(createGroupSchema, req.body)),
  );

  app.post('/conversations/direct', async (req) => {
    const { userId } = parse(openDirectSchema, req.body);
    return chat.openDirect(requireActor(req), userId);
  });

  app.get('/conversations/:id', async (req) => chat.get(requireActor(req), parse(idParams, req.params).id));

  app.get('/conversations/:id/members', async (req) =>
    chat.members(requireActor(req), parse(idParams, req.params).id),
  );

  app.get('/conversations/:id/messages', async (req) => {
    const { id } = parse(idParams, req.params);
    return chat.messages(requireActor(req), id, parse(listMessagesQuerySchema, req.query));
  });

  app.post(
    '/conversations/:id/messages',
    { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
    async (req, reply) => {
      const { id } = parse(idParams, req.params);
      const message = await chat.send(requireActor(req), id, parse(sendMessageSchema, req.body));
      return reply.code(201).send(message);
    },
  );

  app.post('/conversations/:id/read', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    const { messageId } = parse(markReadSchema, req.body);
    await chat.markRead(requireActor(req), id, messageId);
    return reply.code(204).send();
  });

  app.put('/conversations/:id/mute', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    const { mutedUntil } = parse(muteConversationSchema, req.body);
    await chat.mute(requireActor(req), id, mutedUntil);
    return reply.code(204).send();
  });

  app.get('/messages/search', async (req) => {
    const { q, limit } = parse(searchMessagesQuerySchema, req.query);
    return chat.search(requireActor(req), q, limit);
  });
}
