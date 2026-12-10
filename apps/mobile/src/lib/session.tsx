import type { MeDto } from '@lemonfizz/shared';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, onSignedOut } from './api';
import { turnOffCalendarSync } from './calendarSync';
import { unregisterPush } from './push';

type SessionState = { status: 'loading' } | { status: 'signed-out' } | { status: 'signed-in'; user: MeDto };

interface SessionValue {
  state: SessionState;
  setUser(user: MeDto): void;
  signOut(): Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState<SessionState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    api.auth
      .resume()
      .then((user) => !cancelled && setState(user ? { status: 'signed-in', user } : { status: 'signed-out' }))
      // Offline at launch: treat as signed out for now; the sign-in screen explains.
      .catch(() => !cancelled && setState({ status: 'signed-out' }));
    const off = onSignedOut(() => {
      queryClient.clear();
      setState({ status: 'signed-out' });
    });
    return () => {
      cancelled = true;
      off();
    };
  }, [queryClient]);

  const setUser = useCallback((user: MeDto) => setState({ status: 'signed-in', user }), []);
  const signOut = useCallback(async () => {
    // Stop pushes to this phone before the session is revoked.
    await unregisterPush().catch(() => undefined);
    // Someone else may sign in on this phone next; take this person's shifts off its calendar.
    await turnOffCalendarSync().catch(() => undefined);
    await api.auth.signOut().catch(() => undefined);
    queryClient.clear();
    setState({ status: 'signed-out' });
  }, [queryClient]);

  const value = useMemo(() => ({ state, setUser, signOut }), [state, setUser, signOut]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}

/** The signed-in user. Only call inside the signed-in (app) group. */
export function useMe(): MeDto {
  const { state } = useSession();
  if (state.status !== 'signed-in') throw new Error('useMe called while signed out');
  return state.user;
}
