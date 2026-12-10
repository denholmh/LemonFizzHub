import type { BusinessStatus, MeDto } from '@lemonfizz/shared';
import type { QueryClient } from '@tanstack/react-query';

export const businessKeys = {
  all: ['businesses'] as const,
  list: () => ['businesses', 'list'] as const,
  detail: (id: string) => ['businesses', 'detail', id] as const,
};

/** Anything that shows businesses, their people or their chats. */
export async function invalidateBusinesses(queryClient: QueryClient) {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: businessKeys.all }),
    queryClient.invalidateQueries({ queryKey: ['directory'] }),
    queryClient.invalidateQueries({ queryKey: ['conversations'] }),
    queryClient.invalidateQueries({ queryKey: ['locations'] }),
    queryClient.invalidateQueries({ queryKey: ['rosters'] }),
    queryClient.invalidateQueries({ queryKey: ['people'] }),
  ]);
}

/** Can manage business records somewhere (mirrors the API's people.manage check). */
export const managesBusinesses = (me: MeDto) => me.isOwner || me.permissions['people.manage'] !== undefined;

/** Can manage this business, given the shops it trades at. */
export function managesBusiness(me: MeDto, shopIds: string[]) {
  if (me.isOwner) return true;
  const scope = me.permissions['people.manage'];
  if (scope === 'all') return true;
  return !!scope && shopIds.some((s) => scope.includes(s));
}

export const seesConfidentialAnywhere = (me: MeDto) =>
  me.isOwner || me.permissions['people.view_confidential'] !== undefined;

export const STATUS_PILL: Record<BusinessStatus, string> = {
  upcoming: 'pill pill-lemon',
  active: 'pill pill-leaf',
  inactive: 'pill',
  former: 'pill pill-danger',
};
