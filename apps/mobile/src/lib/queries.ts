import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export const useConversations = () =>
  useQuery({ queryKey: ['conversations'], queryFn: api.conversations.list });

export const useNotifications = () =>
  useQuery({ queryKey: ['notifications'], queryFn: () => api.notifications.list({ limit: 20 }) });

export const useDirectory = () => useQuery({ queryKey: ['directory'], queryFn: api.directory });

export function useUnreadMessages(): number {
  const { data } = useConversations();
  return (data ?? []).reduce((sum, c) => sum + c.unreadCount, 0);
}

export const KIND_LABEL = {
  location: 'Shop chat',
  business: 'Business chat',
  group: 'Group',
  direct: 'Private',
} as const;
