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

export const announcementsKey = ['announcements', 'inbox'] as const;
/** Announcements sent to the person that haven't expired. */
export const useAnnouncements = () =>
  useQuery({ queryKey: announcementsKey, queryFn: api.announcements.list });

export const formsKey = ['forms', 'mine'] as const;

/** Forms the person is asked to fill in, to do first. */
export const useMyForms = () => useQuery({ queryKey: formsKey, queryFn: api.forms.mine });

export const tasksKey = ['tasks', 'mine'] as const;

/** Tasks the person has to do, unfinished first. */
export const useMyTasks = () => useQuery({ queryKey: tasksKey, queryFn: api.tasks.mine });
