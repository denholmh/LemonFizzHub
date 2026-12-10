import { connectRealtime, type RealtimeSocket } from '@lemonfizz/client';
import type { MessagePage } from '@lemonfizz/shared';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { API_URL, api } from './api';

const RealtimeContext = createContext<RealtimeSocket | null>(null);

/**
 * One socket per signed-in tab. Incoming events patch the React Query cache so lists and
 * threads update instantly; on every reconnect we refetch to fill any gap.
 */
export function RealtimeProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [socket, setSocket] = useState<RealtimeSocket | null>(null);

  useEffect(() => {
    const s = connectRealtime({
      url: API_URL,
      getToken: async () => api.refreshAccessToken(),
    });

    s.on('connect', () => {
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      queryClient.invalidateQueries({ queryKey: ['messages'] });
    });

    s.on('message.created', (message) => {
      queryClient.setQueryData<MessagePage>(['messages', message.conversationId], (page) => {
        if (
          !page ||
          page.messages.some((m) => m.id === message.id || (m.clientId && m.clientId === message.clientId))
        )
          return page;
        return { ...page, messages: [...page.messages, message] };
      });
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
    });

    s.on('conversation.read', () => queryClient.invalidateQueries({ queryKey: ['conversations'] }));
    s.on('conversation.updated', () => queryClient.invalidateQueries({ queryKey: ['conversations'] }));
    s.on('notification.created', (n) => {
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      // Shift notifications mean the person's shifts, or a roster they manage, changed.
      if (n.type.startsWith('shift.') || n.type.startsWith('cover.')) {
        queryClient.invalidateQueries({ queryKey: ['my-shifts'] });
        queryClient.invalidateQueries({ queryKey: ['rosters'] });
      }
      if (n.type.startsWith('cover.')) queryClient.invalidateQueries({ queryKey: ['cover'] });
      if (n.type.startsWith('announcement.')) queryClient.invalidateQueries({ queryKey: ['announcements'] });
      if (n.type.startsWith('form.')) queryClient.invalidateQueries({ queryKey: ['forms'] });
      if (n.type.startsWith('task.')) queryClient.invalidateQueries({ queryKey: ['tasks'] });
    });

    // A hidden tab isn't "looking" at anything, so let pushes through.
    const onVisibility = () => {
      if (document.hidden) s.emit('conversation.focus', { conversationId: null });
    };
    document.addEventListener('visibilitychange', onVisibility);

    setSocket(s);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      s.close();
    };
  }, [queryClient]);

  return <RealtimeContext.Provider value={socket}>{children}</RealtimeContext.Provider>;
}

export const useRealtime = () => useContext(RealtimeContext);
