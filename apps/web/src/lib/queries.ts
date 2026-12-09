import type { ConversationDto } from '@lemonfizz/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export const useConversations = () =>
  useQuery({ queryKey: ['conversations'], queryFn: api.conversations.list });
export const useNotifications = () =>
  useQuery({ queryKey: ['notifications'], queryFn: () => api.notifications.list({ limit: 50 }) });
export const useDirectory = () => useQuery({ queryKey: ['directory'], queryFn: api.directory });
export const usePeople = () => useQuery({ queryKey: ['people'], queryFn: api.people, staleTime: 5 * 60_000 });
export const useShops = () => useQuery({ queryKey: ['shops'], queryFn: api.shops, staleTime: 5 * 60_000 });

const isMuted = (c: ConversationDto) => !!c.mutedUntil && new Date(c.mutedUntil) > new Date();

export function useUnreadMessages(): number {
  const { data } = useConversations();
  return (data ?? []).reduce((sum, c) => sum + (isMuted(c) ? 0 : c.unreadCount), 0);
}

export function useUnreadNotifications(): number {
  const { data } = useNotifications();
  return (data ?? []).filter((n) => !n.readAt).length;
}

export { isMuted };

export const KIND_LABEL: Record<ConversationDto['kind'], string> = {
  location: 'Shop chat',
  business: 'Business chat',
  group: 'Group',
  direct: 'Private',
};
