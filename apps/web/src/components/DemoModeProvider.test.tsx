import { act, render, screen } from '@testing-library/react';
import { SessionProvider } from './SessionProvider';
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
