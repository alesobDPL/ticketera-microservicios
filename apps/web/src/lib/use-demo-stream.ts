'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DemoStreamEventSchema, type DemoFaultState, type DemoState, type DemoTrace } from '@ticketera/contracts';

const DEMO_STREAM_PATH = '/api/demo/stream';
const MAX_TRACES = 200;
const INITIAL_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 10_000;
const FAILURES_BEFORE_REPEATED = 3;

export type DemoConnection = 'idle' | 'connecting' | 'open' | 'disconnected';

type UseDemoStreamOptions = {
  enabled: boolean;
  userId: string | null;
  onRepeatedFailure: () => void;
};

type UseDemoStreamResult = {
  connection: DemoConnection;
  state: DemoState | null;
  traces: DemoTrace[];
  fault: DemoFaultState;
  /** Aplica el estado de falla que devuelve la petición, salvo que el usuario cambie mientras tanto. */
  updateFault: (request: () => Promise<DemoFaultState>) => Promise<void>;
};

const IDLE_FAULT: DemoFaultState = { mode: 'none', secondsLeft: 0 };

export function useDemoStream({ enabled, userId, onRepeatedFailure }: UseDemoStreamOptions): UseDemoStreamResult {
  const [connection, setConnection] = useState<DemoConnection>('idle');
  const [state, setState] = useState<DemoState | null>(null);
  const [traces, setTraces] = useState<DemoTrace[]>([]);
  const [fault, setFault] = useState<DemoFaultState>(IDLE_FAULT);

  // Se ajusta durante el render para que ningún frame muestre datos del usuario anterior.
  const [dataOwner, setDataOwner] = useState(userId);
  if (dataOwner !== userId) {
    setDataOwner(userId);
    setState(null);
    setTraces([]);
    setFault(IDLE_FAULT);
  }

  // Un objeto nuevo por cada cambio de usuario, también si luego vuelve el mismo.
  const ownerRef = useRef<object>({});
  useLayoutEffect(() => {
    ownerRef.current = {};
  }, [userId]);

  const updateFault = useCallback(async (request: () => Promise<DemoFaultState>) => {
    const owner = ownerRef.current;
    const next = await request();
    if (ownerRef.current === owner) setFault(next);
  }, []);

  const onRepeatedFailureRef = useRef(onRepeatedFailure);
  useEffect(() => {
    onRepeatedFailureRef.current = onRepeatedFailure;
  }, [onRepeatedFailure]);

  useEffect(() => {
    if (!enabled || !userId) {
      setConnection('idle');
      return;
    }

    setTraces([]);

    let source: EventSource | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    let backoffMs = INITIAL_BACKOFF_MS;
    let consecutiveFailures = 0;
    let notifiedFailure = false;
    let stopped = false;

    function handleOpen() {
      setConnection('open');
      backoffMs = INITIAL_BACKOFF_MS;
      consecutiveFailures = 0;
      notifiedFailure = false;
    }

    function handleMessage(event: MessageEvent<string>) {
      let payload: unknown;
      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }

      const parsed = DemoStreamEventSchema.safeParse(payload);
      if (!parsed.success) return;

      if (parsed.data.type === 'state') {
        setState(parsed.data.state);
      } else if (parsed.data.type === 'fault') {
        setFault(parsed.data.fault);
      } else {
        const { trace } = parsed.data;
        setTraces((previous) => {
          if (previous.some((existing) => existing.id === trace.id)) return previous;
          const next = [...previous, trace];
          return next.length > MAX_TRACES ? next.slice(next.length - MAX_TRACES) : next;
        });
      }
    }

    function handleError() {
      source?.close();
      if (stopped) return;

      setConnection('disconnected');
      consecutiveFailures += 1;
      if (consecutiveFailures >= FAILURES_BEFORE_REPEATED && !notifiedFailure) {
        notifiedFailure = true;
        onRepeatedFailureRef.current();
      }

      const delay = backoffMs;
      backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
      timeoutId = setTimeout(connect, delay);
    }

    function connect() {
      if (stopped) return;
      setConnection('connecting');
      const next = new EventSource(DEMO_STREAM_PATH);
      source = next;
      next.onopen = handleOpen;
      next.onmessage = handleMessage;
      next.onerror = handleError;
    }

    connect();

    return () => {
      stopped = true;
      if (timeoutId !== undefined) clearTimeout(timeoutId);
      source?.close();
    };
  }, [enabled, userId]);

  return { connection, state, traces, fault, updateFault };
}
