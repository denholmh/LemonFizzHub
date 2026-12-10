import type { MyFormDto } from '@lemonfizz/shared';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';

export const formKeys = {
  mine: ['forms', 'mine'] as const,
  library: ['forms', 'library'] as const,
  sent: ['forms', 'sent'] as const,
};

export const useMyForms = () => useQuery({ queryKey: formKeys.mine, queryFn: api.forms.mine });

/** Forms still waiting for an answer, for the nav badge. */
export const formsToDo = (forms: MyFormDto[] | undefined) =>
  (forms ?? []).filter((f) => f.open && !f.submittedAt);

export const when = (iso: string) =>
  new Date(iso).toLocaleString('en-AU', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
