import { connectRealtime, type RealtimeSocket } from '@lemonfizz/client';
import type { MessagePage } from '@lemonfizz/shared';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { API_URL, api } from './api';

const RealtimeContext = createContext<RealtimeSocket | null>(null);

/**
 * One socket while the app is in the foreground. In the background the socket is closed, so
 * the server sees nobody "looking" at a conversation and sends pushes instead. Every
 * (re)connect refetches lists to fill any gap.
 */
export function RealtimeProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [socket, setSocket] = useState<RealtimeSocket | null>(null);

  useEffect(() => {
    const s = connectRealtime({ url: API_URL, getToken: () => api.refreshAccessToken() });

    s.on('connect', () => {
      queryClient.invalidateQueries({ queryKey: ['conversations'] });
      queryClient.invalidateQueries({ queryKey: ['messages'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      queryClient.invalidateQueries({ queryKey: ['my-shifts'] });
      queryClient.invalidateQueries({ queryKey: ['rosters'] });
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
      // Roster changes arrive as notifications; refresh the shift lists they affect.
      if (n.type.startsWith('cover.')) queryClient.invalidateQueries({ queryKey: ['cover'] });
      if (n.type.startsWith('announcement.')) queryClient.invalidateQueries({ queryKey: ['announcements'] });
      if (n.type.startsWith('form.')) queryClient.invalidateQueries({ queryKey: ['forms'] });
      if (n.type.startsWith('task.')) queryClient.invalidateQueries({ queryKey: ['tasks'] });
      if (n.type.startsWith('shift.') || n.type.startsWith('cover.')) {
        queryClient.invalidateQueries({ queryKey: ['my-shifts'] });
        queryClient.invalidateQueries({ queryKey: ['rosters'] });
      }
    });

    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        if (!s.connected) s.connect();
      } else if (next === 'background') {
        s.disconnect();
      }
    });

    setSocket(s);
    return () => {
      sub.remove();
      s.close();
    };
  }, [queryClient]);

  return <RealtimeContext.Provider value={socket}>{children}</RealtimeContext.Provider>;
}

export const useRealtime = () => useContext(RealtimeContext);
