import type { MeDto } from '@lemonfizz/shared';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, onSignedOut } from './api';

type SessionState = { status: 'loading' } | { status: 'signed-out' } | { status: 'signed-in'; user: MeDto };

interface SessionValue {
  state: SessionState;
  setUser(user: MeDto): void;
  signOut(): Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<SessionState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    api.auth
      .resume()
      .then((user) => !cancelled && setState(user ? { status: 'signed-in', user } : { status: 'signed-out' }))
      .catch(() => !cancelled && setState({ status: 'signed-out' }));
    const off = onSignedOut(() => setState({ status: 'signed-out' }));
    return () => {
      cancelled = true;
      off();
    };
  }, []);

  const setUser = useCallback((user: MeDto) => setState({ status: 'signed-in', user }), []);
  const signOut = useCallback(async () => {
    await api.auth.signOut().catch(() => undefined);
    setState({ status: 'signed-out' });
  }, []);

  const value = useMemo(() => ({ state, setUser, signOut }), [state, setUser, signOut]);
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}

/** The signed-in user. Only call below the signed-in route guard. */
export function useMe(): MeDto {
  const { state } = useSession();
  if (state.status !== 'signed-in') throw new Error('useMe called while signed out');
  return state.user;
}
