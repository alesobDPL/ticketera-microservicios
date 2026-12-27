import { act, render, screen } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { SessionProvider, useSession } from './SessionProvider';
import { DemoActions } from './DemoActions';
import { DemoModeProvider, useDemoMode } from './DemoModeProvider';

const STORAGE_KEY = 'ticketera.demo';
const USER = { id: '3a27e6a4-9b36-4a9d-9d9a-6f6a2e6f6a2e', name: 'Puma Turquesa', type: 'guest' } as const;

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

const request = jest.fn();
const originalFetch = globalThis.fetch;

beforeEach(() => {
  jest.useFakeTimers();
  request.mockReset();
  request.mockResolvedValue({ ok: false, status: 401, json: async () => null });
  globalThis.fetch = request;
  FakeEventSource.instances = [];
  (globalThis as unknown as { EventSource: unknown }).EventSource = FakeEventSource;
  window.localStorage.clear();
});

afterEach(() => {
  jest.useRealTimers();
  globalThis.fetch = originalFetch;
});

function Probe() {
  const demo = useDemoMode();
  return (
    <div>
      <p>{demo.active ? 'activo' : 'inactivo'}</p>
      <button onClick={() => demo.setActive(true)}>Activar</button>
      <button onClick={() => demo.setActive(false)}>Desactivar</button>
    </div>
  );
}

function renderDemo() {
  return render(
    <SessionProvider>
      <DemoModeProvider>
        <Probe />
      </DemoModeProvider>
    </SessionProvider>,
  );
}

it('el valor de localStorage sobrevive a un remount', async () => {
  const first = renderDemo();
  await act(async () => {});
  expect(screen.getByText('inactivo')).toBeInTheDocument();

  await act(async () => { screen.getByRole('button', { name: 'Activar' }).click(); });
  expect(screen.getByText('activo')).toBeInTheDocument();
  expect(window.localStorage.getItem(STORAGE_KEY)).toBe('true');

  first.unmount();

  renderDemo();
  await act(async () => {});
  expect(screen.getByText('activo')).toBeInTheDocument();
});

it('un valor ilegible en localStorage deja el modo demo inactivo', async () => {
  const getItem = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('almacenamiento no disponible');
  });

  renderDemo();
  await act(async () => {});
  expect(screen.getByText('inactivo')).toBeInTheDocument();

  getItem.mockRestore();
});

it('sin proveedor, useDemoMode() devuelve active: false y funciones que no hacen nada', async () => {
  let captured!: ReturnType<typeof useDemoMode>;
  function Capture() {
    captured = useDemoMode();
    return <p>{captured.active ? 'activo' : 'inactivo'}</p>;
  }

  render(<Capture />);
  expect(screen.getByText('inactivo')).toBeInTheDocument();

  expect(captured.hasSession).toBe(false);
  expect(captured.connection).toBe('idle');
  expect(captured.traces).toEqual([]);
  expect(captured.activeReservation).toBeNull();

  expect(() => captured.setActive(true)).not.toThrow();
  expect(() => captured.setActiveReservation(null)).not.toThrow();
  await expect(captured.setFault('fail')).resolves.toBeUndefined();
  await expect(captured.expireActive()).resolves.toBeUndefined();
  expect(request).not.toHaveBeenCalled();
});

it('onRepeatedFailure llama a refresh() de la sesión', async () => {
  request.mockImplementation(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    if (url === '/api/me') return { ok: true, status: 200, json: async () => ({ user: USER }) };
    throw new Error(`fetch inesperado: ${url}`);
  });

  renderDemo();
  await act(async () => {});
  expect(screen.getByText('inactivo')).toBeInTheDocument();

  const callsBefore = request.mock.calls.filter(([url]) => url === '/api/me').length;
  expect(callsBefore).toBe(1);

  await act(async () => { screen.getByRole('button', { name: 'Activar' }).click(); });
  expect(screen.getByText('activo')).toBeInTheDocument();
  expect(FakeEventSource.instances).toHaveLength(1);

  let instance = FakeEventSource.instances[0]!;
  act(() => instance.emitError());
  act(() => jest.advanceTimersByTime(1_000));
  instance = FakeEventSource.instances[1]!;
  act(() => instance.emitError());
  act(() => jest.advanceTimersByTime(2_000));
  instance = FakeEventSource.instances[2]!;
  await act(async () => { instance.emitError(); });

  const callsAfter = request.mock.calls.filter(([url]) => url === '/api/me').length;
  expect(callsAfter).toBeGreaterThan(callsBefore);
});

it('el primer render es inactivo aunque el modo esté guardado, y los efectos lo activan sin pisarlo', async () => {
  window.localStorage.setItem(STORAGE_KEY, 'true');
  const tree = (
    <SessionProvider>
      <DemoModeProvider>
        <Probe />
      </DemoModeProvider>
    </SessionProvider>
  );

  const markup = renderToString(tree);
  expect(markup).toContain('inactivo');

  const container = document.body.appendChild(document.createElement('div'));
  container.innerHTML = markup;
  const onRecoverableError = jest.fn();
  const setItem = jest.spyOn(Storage.prototype, 'setItem');

  render(tree, { container, hydrate: true, onRecoverableError });
  await act(async () => {});

  expect(screen.getByText('activo')).toBeInTheDocument();
  expect(window.localStorage.getItem(STORAGE_KEY)).toBe('true');
  expect(setItem).not.toHaveBeenCalled();
  expect(onRecoverableError).not.toHaveBeenCalled();
  expect(FakeEventSource.instances).toHaveLength(0);

  setItem.mockRestore();
});

const OTHER_USER = { id: '7c0f8f4e-91a4-4a9d-8d9a-f627f1984e14', name: 'Zorro Violeta', type: 'guest' } as const;

const RESERVATION = {
  id: 'b1f1b1f1-91a4-431b-9868-f627f1984e14',
  eventId: 'c2f2c2f2-91a4-431b-9868-f627f1984e14',
  status: 'HELD',
  seats: [{ seatId: 'A-1', label: 'A1' }],
  totalClp: 10000,
  expiresAt: '2027-01-01T00:10:00Z',
  secondsLeft: 600,
  statusReason: null,
  paymentRejectionReason: null,
  refundStatus: null,
  confirmedAt: null,
} as const;

const TRACE = {
  id: 'aaaaaaaa-91a4-431b-9868-f627f1984e14',
  kind: 'trace',
  correlationId: 'd630ce34-91a4-431b-9868-f627f1984e14',
  userId: USER.id,
  service: 'reservas',
  step: 'reservas',
  status: 'started',
  detail: 'Asientos retenidos',
  occurredAt: '2027-01-01T00:00:00Z',
} as const;

let demoValue!: ReturnType<typeof useDemoMode>;
let sessionValue!: ReturnType<typeof useSession>;

function Capture() {
  demoValue = useDemoMode();
  sessionValue = useSession();
  return null;
}

function snapshot() {
  return {
    traces: demoValue.traces.length,
    services: demoValue.state?.rabbitmq.health ?? null,
    fault: demoValue.fault.mode,
    reservation: demoValue.activeReservation?.id ?? null,
  };
}

const FILLED = { traces: 1, services: 'up', fault: 'fail', reservation: RESERVATION.id };
const EMPTY = { traces: 0, services: null, fault: 'none', reservation: null };

async function renderConnectedWithData(expireResponse: Promise<unknown> = new Promise(() => {})) {
  request.mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/me') return { ok: true, status: 200, json: async () => ({ user: USER }) };
    if (url === `/api/demo/reservations/${RESERVATION.id}/expire`) return expireResponse;
    throw new Error(`fetch inesperado: ${url}`);
  });
  window.localStorage.setItem(STORAGE_KEY, 'true');

  render(
    <SessionProvider>
      <DemoModeProvider>
        <Capture />
      </DemoModeProvider>
    </SessionProvider>,
  );
  await act(async () => {});

  const instance = FakeEventSource.instances[0]!;
  act(() => {
    instance.emitMessage({ type: 'state', state: { services: [], rabbitmq: { health: 'up', queueDepth: 0 } } });
    instance.emitMessage({ type: 'fault', fault: { mode: 'fail', secondsLeft: 60 } });
    instance.emitMessage({ type: 'trace', trace: TRACE });
    demoValue.setActiveReservation(RESERVATION as never);
  });
  expect(snapshot()).toEqual(FILLED);
  return instance;
}

it.each([
  ['a null', null],
  ['a otro usuario', OTHER_USER],
])('cambiar el usuario %s vacía trazas, state, fault y la reserva activa', async (_label, nextUser) => {
  await renderConnectedWithData();

  await act(async () => { sessionValue.setUser(nextUser); });

  expect(snapshot()).toEqual(EMPTY);
});

it('una caída y reconexión con el mismo usuario conserva trazas, state, fault y la reserva activa', async () => {
  const instance = await renderConnectedWithData();

  act(() => instance.emitError());
  act(() => jest.advanceTimersByTime(1_000));
  act(() => FakeEventSource.instances[1]!.emitOpen());
  await act(async () => { sessionValue.setUser({ ...USER }); });

  expect(demoValue.connection).toBe('open');
  expect(snapshot()).toEqual(FILLED);
});

it('un expireActive pendiente no restaura la reserva del usuario anterior', async () => {
  let resolveExpire!: (response: unknown) => void;
  await renderConnectedWithData(new Promise((resolve) => { resolveExpire = resolve; }));

  let pending!: Promise<void>;
  act(() => { pending = demoValue.expireActive(); });
  await act(async () => { sessionValue.setUser(null); });
  await act(async () => {
    resolveExpire({ ok: true, status: 200, json: async () => ({ reservation: { ...RESERVATION, status: 'DEMO_EXPIRED' } }) });
    await pending;
  });

  expect(demoValue.activeReservation).toBeNull();
});

it('una reserva fijada mientras carga la sesión sigue activa cuando /api/me responde', async () => {
  let resolveMe!: (response: unknown) => void;
  const me = new Promise((resolve) => { resolveMe = resolve; });
  request.mockImplementation(async (input: RequestInfo | URL) => {
    if (String(input) === '/api/me') return me;
    throw new Error(`fetch inesperado: ${String(input)}`);
  });

  render(
    <SessionProvider>
      <DemoModeProvider>
        <Capture />
      </DemoModeProvider>
    </SessionProvider>,
  );
  act(() => { demoValue.setActiveReservation(RESERVATION as never); });
  expect(demoValue.hasSession).toBe(false);

  await act(async () => { resolveMe({ ok: true, status: 200, json: async () => ({ user: USER }) }); });

  expect(demoValue.hasSession).toBe(true);
  expect(demoValue.activeReservation?.id).toBe(RESERVATION.id);
});

function Actions() {
  const demo = useDemoMode();
  sessionValue = useSession();
  demoValue = demo;
  return (
    <DemoActions fault={demo.fault} disabled={!demo.hasSession} canExpire={false}
      onFault={demo.setFault} onExpire={demo.expireActive} />
  );
}

async function renderActionsWithStreamDown(faultResponse: (mode: string) => Promise<unknown>) {
  request.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/me') return { ok: true, status: 200, json: async () => ({ user: USER }) };
    if (url === '/api/demo/faults') return faultResponse(JSON.parse(String(init?.body)).mode);
    throw new Error(`fetch inesperado: ${url}`);
  });
  window.localStorage.setItem(STORAGE_KEY, 'true');

  render(
    <SessionProvider>
      <DemoModeProvider>
        <Actions />
      </DemoModeProvider>
    </SessionProvider>,
  );
  await act(async () => {});
  act(() => FakeEventSource.instances[0]!.emitError());
  expect(demoValue.connection).toBe('disconnected');
}

function faultOk(mode: string) {
  const fault = { mode, secondsLeft: mode === 'none' ? 0 : 60 };
  return { ok: true, status: 200, json: async () => ({ fault }) };
}

it('con el stream caído, el botón refleja la falla activada y quitada', async () => {
  await renderActionsWithStreamDown(async (mode) => faultOk(mode));
  const button = screen.getByRole('button', { name: 'Hacer fallar pagos' });

  await act(async () => { button.click(); });
  expect(button).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByText('Activa · 1:00')).toBeInTheDocument();

  await act(async () => { button.click(); });
  expect(button).toHaveAttribute('aria-pressed', 'false');
  expect(screen.queryByText(/Activa/)).not.toBeInTheDocument();
});

it.each([
  ['a null', null],
  ['a otro usuario', OTHER_USER],
])('un setFault pendiente no se aplica si el usuario cambia %s', async (_label, nextUser) => {
  let resolveFault!: (response: unknown) => void;
  await renderActionsWithStreamDown(() => new Promise((resolve) => { resolveFault = resolve; }));

  let pending!: Promise<void>;
  act(() => { pending = demoValue.setFault('fail'); });
  await act(async () => { sessionValue.setUser(nextUser); });
  await act(async () => {
    resolveFault(faultOk('fail'));
    await pending;
  });

  expect(demoValue.fault).toEqual({ mode: 'none', secondsLeft: 0 });
});
