import { act, renderHook } from '@testing-library/react';
import type { DemoState, DemoTrace } from '@ticketera/contracts';
import { useDemoStream } from './use-demo-stream';

const USER_ID = '3a27e6a4-9b36-4a9d-9d9a-6f6a2e6f6a2e';
const OTHER_USER_ID = '7c0f8f4e-91a4-4a9d-8d9a-f627f1984e14';
const CORRELATION_ID = 'd630ce34-91a4-431b-9868-f627f1984e14';

function traceId(seed: number): string {
  return `${seed.toString(16).padStart(8, '0')}-91a4-4a9d-8d9a-f627f1984e14`;
}

function makeTrace(seed: number, overrides: Partial<DemoTrace> = {}): DemoTrace {
  return {
    id: traceId(seed),
    kind: 'trace',
    correlationId: CORRELATION_ID,
    userId: USER_ID,
    service: 'reservas',
    step: 'reservas',
    status: 'started',
    detail: 'Asientos retenidos',
    occurredAt: '2027-01-01T00:00:00Z',
    ...overrides,
  };
}

const SAMPLE_STATE: DemoState = { services: [], rabbitmq: { health: 'up', queueDepth: 0 } };

type Listener = (() => void) | null;

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  closed = false;
  onopen: Listener = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: Listener = null;

  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }

  close() {
    this.closed = true;
  }

  emitOpen() {
    this.onopen?.();
  }

  emitMessage(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  emitError() {
    this.onerror?.();
  }
}

beforeEach(() => {
  jest.useFakeTimers();
  FakeEventSource.instances = [];
  (globalThis as unknown as { EventSource: unknown }).EventSource = FakeEventSource;
});

afterEach(() => {
  jest.useRealTimers();
});

it('no conecta si enabled es false o no hay userId', () => {
  const onRepeatedFailure = jest.fn();
  const { result, rerender } = renderHook(
    (props: { enabled: boolean; userId: string | null }) => useDemoStream({ ...props, onRepeatedFailure }),
    { initialProps: { enabled: false, userId: USER_ID as string | null } },
  );

  expect(FakeEventSource.instances).toHaveLength(0);
  expect(result.current.connection).toBe('idle');

  rerender({ enabled: true, userId: null });
  expect(FakeEventSource.instances).toHaveLength(0);
  expect(result.current.connection).toBe('idle');
});

it('deduplica trazas por id', () => {
  const { result } = renderHook(() => useDemoStream({ enabled: true, userId: USER_ID, onRepeatedFailure: jest.fn() }));
  const instance = FakeEventSource.instances[0];

  act(() => {
    instance.emitMessage({ type: 'trace', trace: makeTrace(1) });
    instance.emitMessage({ type: 'trace', trace: makeTrace(1) });
  });

  expect(result.current.traces).toHaveLength(1);
});

it('conserva como máximo las 200 trazas más recientes', () => {
  const { result } = renderHook(() => useDemoStream({ enabled: true, userId: USER_ID, onRepeatedFailure: jest.fn() }));
  const instance = FakeEventSource.instances[0];

  act(() => {
    for (let i = 0; i < 205; i += 1) {
      instance.emitMessage({ type: 'trace', trace: makeTrace(i) });
    }
  });

  expect(result.current.traces).toHaveLength(200);
  expect(result.current.traces[0]!.id).toBe(traceId(5));
  expect(result.current.traces[199]!.id).toBe(traceId(204));
});

it('ignora un mensaje que no cumple el esquema', () => {
  const { result } = renderHook(() => useDemoStream({ enabled: true, userId: USER_ID, onRepeatedFailure: jest.fn() }));
  const instance = FakeEventSource.instances[0];

  act(() => {
    instance.emitMessage({ type: 'trace', trace: { ...makeTrace(1), status: 'boom' } });
    instance.emitMessage({ noType: true });
  });

  expect(result.current.traces).toHaveLength(0);
  expect(result.current.state).toBeNull();
});

it('ante un fallo pasa a disconnected, cierra la conexión y reintenta con backoff creciente hasta 10 s', () => {
  const { result } = renderHook(() => useDemoStream({ enabled: true, userId: USER_ID, onRepeatedFailure: jest.fn() }));
  let instance = FakeEventSource.instances[0]!;

  const delays = [1_000, 2_000, 4_000, 8_000, 10_000, 10_000];
  for (const delay of delays) {
    act(() => instance.emitError());
    expect(instance.closed).toBe(true);
    expect(result.current.connection).toBe('disconnected');

    const countBefore = FakeEventSource.instances.length;
    act(() => jest.advanceTimersByTime(delay - 1));
    expect(FakeEventSource.instances).toHaveLength(countBefore);

    act(() => jest.advanceTimersByTime(1));
    expect(FakeEventSource.instances).toHaveLength(countBefore + 1);
    expect(result.current.connection).toBe('connecting');
    instance = FakeEventSource.instances[countBefore]!;
  }
});

it('al reabrir con éxito, el backoff vuelve a 1 s', () => {
  const { result } = renderHook(() => useDemoStream({ enabled: true, userId: USER_ID, onRepeatedFailure: jest.fn() }));
  let instance = FakeEventSource.instances[0]!;

  // Dos fallos: el backoff queda en 4 s para el próximo intento.
  act(() => instance.emitError());
  act(() => jest.advanceTimersByTime(1_000));
  instance = FakeEventSource.instances[1]!;
  act(() => instance.emitError());
  act(() => jest.advanceTimersByTime(2_000));
  instance = FakeEventSource.instances[2]!;

  act(() => instance.emitOpen());
  expect(result.current.connection).toBe('open');

  act(() => instance.emitError());
  expect(result.current.connection).toBe('disconnected');

  const countBefore = FakeEventSource.instances.length;
  act(() => jest.advanceTimersByTime(999));
  expect(FakeEventSource.instances).toHaveLength(countBefore);
  act(() => jest.advanceTimersByTime(1));
  expect(FakeEventSource.instances).toHaveLength(countBefore + 1);
});

it('conserva trazas y último estado a través de una caída', () => {
  const { result } = renderHook(() => useDemoStream({ enabled: true, userId: USER_ID, onRepeatedFailure: jest.fn() }));
  const instance = FakeEventSource.instances[0]!;

  act(() => {
    instance.emitMessage({ type: 'state', state: SAMPLE_STATE });
    instance.emitMessage({ type: 'trace', trace: makeTrace(1) });
  });
  expect(result.current.traces).toHaveLength(1);
  expect(result.current.state).toEqual(SAMPLE_STATE);

  act(() => instance.emitError());

  expect(result.current.traces).toHaveLength(1);
  expect(result.current.state).toEqual(SAMPLE_STATE);
});

it('tras 3 fallos consecutivos llama a onRepeatedFailure una sola vez', () => {
  const onRepeatedFailure = jest.fn();
  renderHook(() => useDemoStream({ enabled: true, userId: USER_ID, onRepeatedFailure }));
  let instance = FakeEventSource.instances[0]!;

  act(() => instance.emitError());
  expect(onRepeatedFailure).not.toHaveBeenCalled();
  act(() => jest.advanceTimersByTime(1_000));
  instance = FakeEventSource.instances[1]!;

  act(() => instance.emitError());
  expect(onRepeatedFailure).not.toHaveBeenCalled();
  act(() => jest.advanceTimersByTime(2_000));
  instance = FakeEventSource.instances[2]!;

  act(() => instance.emitError());
  expect(onRepeatedFailure).toHaveBeenCalledTimes(1);
  act(() => jest.advanceTimersByTime(4_000));
  instance = FakeEventSource.instances[3]!;

  act(() => instance.emitError());
  expect(onRepeatedFailure).toHaveBeenCalledTimes(1);
});

it('cambiar userId limpia las trazas acumuladas', () => {
  const { result, rerender } = renderHook(
    (props: { userId: string }) => useDemoStream({ enabled: true, userId: props.userId, onRepeatedFailure: jest.fn() }),
    { initialProps: { userId: USER_ID } },
  );
  const instance = FakeEventSource.instances[0]!;

  act(() => instance.emitMessage({ type: 'trace', trace: makeTrace(1) }));
  expect(result.current.traces).toHaveLength(1);

  rerender({ userId: OTHER_USER_ID });
  expect(result.current.traces).toHaveLength(0);
});

it('cierra la conexión al desmontar', () => {
  const { unmount } = renderHook(() => useDemoStream({ enabled: true, userId: USER_ID, onRepeatedFailure: jest.fn() }));
  const instance = FakeEventSource.instances[0]!;

  unmount();

  expect(instance.closed).toBe(true);
});

const SAMPLE_FAULT = { mode: 'fail', secondsLeft: 60 } as const;
const EMPTY_FAULT = { mode: 'none', secondsLeft: 0 };

it.each([
  ['a null', null],
  ['a otro usuario', OTHER_USER_ID],
])('cambiar userId %s vacía trazas, state y fault', (_label, nextUserId) => {
  const { result, rerender } = renderHook(
    (props: { userId: string | null }) => useDemoStream({ enabled: true, userId: props.userId, onRepeatedFailure: jest.fn() }),
    { initialProps: { userId: USER_ID as string | null } },
  );
  const instance = FakeEventSource.instances[0]!;

  act(() => {
    instance.emitMessage({ type: 'state', state: SAMPLE_STATE });
    instance.emitMessage({ type: 'fault', fault: SAMPLE_FAULT });
    instance.emitMessage({ type: 'trace', trace: makeTrace(1) });
  });
  expect(result.current.fault).toEqual(SAMPLE_FAULT);

  rerender({ userId: nextUserId });

  expect(result.current.traces).toEqual([]);
  expect(result.current.state).toBeNull();
  expect(result.current.fault).toEqual(EMPTY_FAULT);
});

it('una caída y reconexión con el mismo usuario conserva trazas, state y fault', () => {
  const { result } = renderHook(() => useDemoStream({ enabled: true, userId: USER_ID, onRepeatedFailure: jest.fn() }));
  const instance = FakeEventSource.instances[0]!;

  act(() => {
    instance.emitMessage({ type: 'state', state: SAMPLE_STATE });
    instance.emitMessage({ type: 'fault', fault: SAMPLE_FAULT });
    instance.emitMessage({ type: 'trace', trace: makeTrace(1) });
  });

  act(() => instance.emitError());
  act(() => jest.advanceTimersByTime(1_000));
  act(() => FakeEventSource.instances[1]!.emitOpen());

  expect(result.current.connection).toBe('open');
  expect(result.current.traces).toHaveLength(1);
  expect(result.current.state).toEqual(SAMPLE_STATE);
  expect(result.current.fault).toEqual(SAMPLE_FAULT);
});

it('con el stream caído aplica el estado de falla que devuelve la petición', async () => {
  const { result } = renderHook(() => useDemoStream({ enabled: true, userId: USER_ID, onRepeatedFailure: jest.fn() }));
  act(() => FakeEventSource.instances[0]!.emitError());

  await act(() => result.current.updateFault(async () => SAMPLE_FAULT));
  expect(result.current.fault).toEqual(SAMPLE_FAULT);

  await act(() => result.current.updateFault(async () => ({ mode: 'none', secondsLeft: 0 })));
  expect(result.current.fault).toEqual(EMPTY_FAULT);
});

it.each([
  ['a null', [null]],
  ['a otro usuario', [OTHER_USER_ID]],
  ['y vuelve al mismo', [null, USER_ID]],
])('no aplica la falla si userId cambia %s antes de la respuesta', async (_label, changes) => {
  const { result, rerender } = renderHook(
    (props: { userId: string | null }) => useDemoStream({ enabled: true, userId: props.userId, onRepeatedFailure: jest.fn() }),
    { initialProps: { userId: USER_ID as string | null } },
  );
  let resolve!: (fault: typeof SAMPLE_FAULT) => void;
  let pending!: Promise<void>;
  act(() => {
    pending = result.current.updateFault(() => new Promise((done) => { resolve = done; }));
  });

  for (const userId of changes) rerender({ userId });
  await act(async () => {
    resolve(SAMPLE_FAULT);
    await pending;
  });

  expect(result.current.fault).toEqual(EMPTY_FAULT);
});
