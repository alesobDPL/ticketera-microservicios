'use client';

import {
  createContext, useCallback, useContext, useEffect, useState, type ReactNode,
} from 'react';
import type { DemoFault, DemoFaultState, DemoState, DemoTrace, Reservation } from '@ticketera/contracts';
import { expireReservation, setDemoFault } from '../lib/demo';
import { useDemoStream, type DemoConnection } from '../lib/use-demo-stream';
import { useSession } from './SessionProvider';

const STORAGE_KEY = 'ticketera.demo';

type DemoModeValue = {
  active: boolean;
  setActive: (active: boolean) => void;
  hasSession: boolean;
  connection: DemoConnection;
  state: DemoState | null;
  traces: DemoTrace[];
  fault: DemoFaultState;
  setFault: (mode: DemoFault) => Promise<void>;
  activeReservation: Reservation | null;
  setActiveReservation: (reservation: Reservation | null) => void;
  expireActive: () => Promise<void>;
};

const INACTIVE_DEMO_MODE: DemoModeValue = {
  active: false,
  setActive: () => {},
  hasSession: false,
  connection: 'idle',
  state: null,
  traces: [],
  fault: { mode: 'none', secondsLeft: 0 },
  setFault: async () => {},
  activeReservation: null,
  setActiveReservation: () => {},
  expireActive: async () => {},
};

const DemoModeContext = createContext<DemoModeValue | null>(null);

function readStoredActive(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeStoredActive(active: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(active));
  } catch {
    // El modo demo no persiste sin localStorage disponible, pero sigue funcionando en memoria.
  }
}

export function DemoModeProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const [active, setActiveState] = useState(false);
  const [activeReservation, setActiveReservation] = useState<Reservation | null>(null);

  const setActive = useCallback((value: boolean) => {
    setActiveState(value);
    writeStoredActive(value);
  }, []);

  const hasSession = session.status === 'ready' && session.user !== null;
  const userId = hasSession ? (session.user as NonNullable<typeof session.user>).id : null;

  const [reservationOwner, setReservationOwner] = useState(userId);
  if (reservationOwner !== userId) {
    setReservationOwner(userId);
    // Pasar de null a un usuario es la carga de la sesión: solo se vacía al dejar de ser uno.
    if (reservationOwner !== null) setActiveReservation(null);
  }

  // El valor guardado se lee tras montar: el primer render debe coincidir con el del servidor.
  useEffect(() => {
    if (readStoredActive()) setActiveState(true);
  }, []);

  const onRepeatedFailure = useCallback(() => {
    void session.refresh();
  }, [session]);

  const { connection, state, traces, fault, updateFault } = useDemoStream({
    enabled: active && hasSession,
    userId,
    onRepeatedFailure,
  });

  const setFault = useCallback(
    (mode: DemoFault) => updateFault(() => setDemoFault(mode)),
    [updateFault],
  );

  const expireActive = useCallback(async () => {
    if (!activeReservation) return;
    const reservation = await expireReservation(activeReservation.id);
    // Si entretanto cambió el usuario o la reserva activa, la respuesta ya no aplica.
    setActiveReservation((current) => (current?.id === reservation.id ? reservation : current));
  }, [activeReservation]);

  const value: DemoModeValue = {
    active, setActive, hasSession, connection, state, traces, fault, setFault,
    activeReservation, setActiveReservation, expireActive,
  };

  return (
    <DemoModeContext.Provider value={value}>
      {children}
    </DemoModeContext.Provider>
  );
}

export function useDemoMode(): DemoModeValue {
  return useContext(DemoModeContext) ?? INACTIVE_DEMO_MODE;
}
