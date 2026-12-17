'use client';

import type { Me } from '@ticketera/contracts';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { fetchMe, logout } from '../lib/session';

type SessionState =
  | { status: 'loading'; user: null }
  | { status: 'ready'; user: Me['user'] | null };

type Session = SessionState & {
  refresh: () => Promise<void>;
  setUser: (user: Me['user'] | null) => void;
  signOut: () => Promise<void>;
};

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState>({ status: 'loading', user: null });
  const pendingRefresh = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    pendingRefresh.current?.abort();
    const controller = new AbortController();
    pendingRefresh.current = controller;

    try {
      const user = await fetchMe(controller.signal);
      if (!controller.signal.aborted) setSession({ status: 'ready', user });
    } catch {
      if (!controller.signal.aborted) {
        setSession(({ user }) => ({ status: 'ready', user }));
      }
    } finally {
      if (pendingRefresh.current === controller) pendingRefresh.current = null;
    }
  }, []);

  useEffect(() => {
    void refresh();
    return () => pendingRefresh.current?.abort();
  }, [refresh]);

  const setUser = useCallback((user: Me['user'] | null) => {
    pendingRefresh.current?.abort();
    setSession({ status: 'ready', user });
  }, []);

  const signOut = useCallback(async () => {
    await logout();
    setUser(null);
  }, [setUser]);

  return (
    <SessionContext.Provider value={{ ...session, refresh, setUser, signOut }}>
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession requiere SessionProvider.');
  return session;
}
