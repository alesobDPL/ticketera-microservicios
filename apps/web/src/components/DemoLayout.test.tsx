import { act, fireEvent, render, screen } from '@testing-library/react';
import type { SeatMapResponse } from '@ticketera/contracts';
import { useEffect } from 'react';
import { seedEvents } from '../lib/events.fixture';
import { DemoLayout } from './DemoLayout';
import { DemoModeProvider, useDemoMode } from './DemoModeProvider';
import { EventDetail } from './EventDetail';
import { SessionProvider } from './SessionProvider';
import { TopBar } from './TopBar';

// El router de Next es estable entre renders: un `push` nuevo en cada uno repetiría la carga sin fin.
const mockRouter = { push: jest.fn() };

jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  usePathname: () => '/',
}));

const event = seedEvents[0];
const user = { id: event.id, name: 'Puma Turquesa', type: 'guest' };
const map: SeatMapResponse = {
  eventId: event.id, layout: { rows: ['F'], seatsPerRow: 8, aisleAfter: 4 },
  seats: Array.from({ length: 8 }, (_, index) => ({
    seatId: `F${index + 1}`, label: `F${index + 1}`, row: 'F', number: index + 1, status: 'available',
  })),
};

class FakeEventSource {
  onopen: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  onerror: (() => void) | null = null;
  close() {}
}

let width = 1440;
const listeners = new Set<() => void>();

function matches(query: string) {
  if (query === '(width >= 1280px)') return width >= 1280;
  if (query === '(width < 768px)') return width < 768;
  throw new Error(`Consulta inesperada ${query}`);
}

function resize(next: number) {
  act(() => {
    width = next;
    listeners.forEach((listener) => listener());
  });
}

const originalFetch = globalThis.fetch;
const request = jest.fn();
const showModal = jest.fn(function show(this: HTMLDialogElement) { this.setAttribute('open', ''); });
const close = jest.fn(function hide(this: HTMLDialogElement) {
  if (!this.hasAttribute('open')) return;
  this.removeAttribute('open');
  this.dispatchEvent(new Event('close'));
});

beforeEach(() => {
  width = 1440;
  listeners.clear();
  window.localStorage.clear();
  request.mockReset();
  request.mockImplementation(async (url: string) => {
    if (url === '/api/me') return { status: 200, ok: true, json: async () => ({ user }) };
    if (url === `/api/events/${event.id}`) return { status: 200, ok: true, json: async () => ({ event }) };
    if (url === `/api/events/${event.id}/seats`) return { status: 200, ok: true, json: async () => map };
    return { status: 404, ok: false, json: async () => null };
  });
  globalThis.fetch = request;
  (globalThis as unknown as { EventSource: unknown }).EventSource = FakeEventSource;
  window.matchMedia = ((query: string) => ({
    get matches() { return matches(query); },
    addEventListener: (_: string, listener: () => void) => { listeners.add(listener); },
    removeEventListener: (_: string, listener: () => void) => { listeners.delete(listener); },
  })) as unknown as typeof window.matchMedia;
  showModal.mockClear();
  close.mockClear();
  HTMLDialogElement.prototype.showModal = showModal;
  HTMLDialogElement.prototype.close = close;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const mounted = jest.fn();
const unmounted = jest.fn();

function Page() {
  useEffect(() => {
    mounted();
    return () => { unmounted(); };
  }, []);
  return <main>Página</main>;
}

function Switch() {
  const { active, setActive } = useDemoMode();
  return <button type="button" onClick={() => setActive(!active)}>Alternar</button>;
}

async function renderLayout() {
  mounted.mockClear();
  unmounted.mockClear();
  const view = render(
    <SessionProvider>
      <DemoModeProvider>
        <Switch />
        <DemoLayout><Page /></DemoLayout>
      </DemoModeProvider>
    </SessionProvider>,
  );
  await act(async () => {});
  return view;
}

async function toggleMode() {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Alternar' })); });
}

function consoles() {
  return document.querySelectorAll('[aria-label="Consola demo"]');
}

function toggle() {
  return screen.getByRole('button', { name: 'Detrás de escena' });
}

it('con el modo apagado no agrega la consola ni su control', async () => {
  await renderLayout();

  expect(screen.getByText('Página')).toBeVisible();
  expect(consoles()).toHaveLength(0);
  expect(screen.queryByText('Detrás de escena')).not.toBeInTheDocument();
  expect(screen.getByText('Página').closest('[data-layout]')).toBeNull();
});

it('en 1280 px o más muestra la consola montada una vez, en columna y sin plegar', async () => {
  await renderLayout();
  await toggleMode();

  expect(consoles()).toHaveLength(1);
  expect(screen.getByRole('heading', { level: 2, name: 'Detrás de escena' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Detrás de escena' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Cerrar' })).not.toBeInTheDocument();
  expect(screen.queryByRole('dialog', { hidden: true })).not.toBeInTheDocument();
  expect(screen.getByText('Página').closest('[data-layout]')).toHaveAttribute('data-layout', 'wide');
});

it('entre 768 y 1279 px la consola es un panel plegable que no se desmonta', async () => {
  width = 1024;
  await renderLayout();
  await toggleMode();

  const console = consoles()[0];
  const panel = document.getElementById(toggle().getAttribute('aria-controls') as string);
  expect(toggle()).toHaveAttribute('aria-expanded', 'false');
  expect(panel).toContainElement(console as HTMLElement);
  expect(panel).not.toHaveAttribute('open');

  fireEvent.click(toggle());
  expect(toggle()).toHaveAttribute('aria-expanded', 'true');
  expect(panel).toHaveAttribute('open');
  expect(screen.getByRole('heading', { level: 2, name: 'Detrás de escena' })).toBeInTheDocument();

  fireEvent.click(toggle());
  expect(toggle()).toHaveAttribute('aria-expanded', 'false');
  expect(panel).not.toHaveAttribute('open');
  expect(consoles()).toHaveLength(1);
  expect(consoles()[0]).toBe(console);
  expect(showModal).not.toHaveBeenCalled();
});

it('bajo 768 px abre una hoja modal a pantalla completa que se cierra con Cerrar y con Escape', async () => {
  width = 375;
  await renderLayout();
  await toggleMode();

  const console = consoles()[0];
  const dialog = document.querySelector('dialog') as HTMLDialogElement;
  expect(dialog).toContainElement(console as HTMLElement);
  expect(dialog).not.toHaveAttribute('open');
  expect(toggle()).toHaveAttribute('aria-haspopup', 'dialog');

  await act(async () => { fireEvent.click(toggle()); });
  expect(showModal).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('dialog', { name: 'Detrás de escena' })).toHaveAttribute('open');

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cerrar' })); });
  expect(dialog).not.toHaveAttribute('open');

  await act(async () => { fireEvent.click(toggle()); });
  expect(showModal).toHaveBeenCalledTimes(2);
  // Escape lo resuelve el navegador: cierra el diálogo y emite "close".
  await act(async () => { dialog.close(); });
  expect(dialog).not.toHaveAttribute('open');
  await act(async () => { fireEvent.click(toggle()); });
  expect(showModal).toHaveBeenCalledTimes(3);
  expect(consoles()).toHaveLength(1);
  expect(consoles()[0]).toBe(console);
});

it('al cambiar el ancho de la ventana conserva la consola y la página montadas', async () => {
  await renderLayout();
  await toggleMode();
  const console = consoles()[0];
  const page = screen.getByText('Página');

  for (const next of [1024, 375, 1440, 375]) {
    resize(next);
    expect(consoles()).toHaveLength(1);
    expect(consoles()[0]).toBe(console);
    expect(screen.getByText('Página')).toBe(page);
  }
  expect(mounted).toHaveBeenCalledTimes(1);
  expect(unmounted).not.toHaveBeenCalled();
});

it('cierra el modo modal si la ventana crece con la hoja abierta', async () => {
  width = 375;
  await renderLayout();
  await toggleMode();
  await act(async () => { fireEvent.click(toggle()); });
  const dialog = document.querySelector('dialog') as HTMLDialogElement;

  close.mockClear();
  resize(1024);
  // Se cierra el modal y queda abierto como panel, sin hoja ni fondo inerte.
  expect(close).toHaveBeenCalledTimes(1);
  expect(showModal).toHaveBeenCalledTimes(1);
  expect(dialog).toHaveAttribute('open');
  expect(toggle()).toHaveAttribute('aria-expanded', 'true');
});

it('activar y desactivar el modo no desmonta la página', async () => {
  await renderLayout();
  await toggleMode();
  await toggleMode();
  await toggleMode();

  expect(mounted).toHaveBeenCalledTimes(1);
  expect(unmounted).not.toHaveBeenCalled();
});

it.each([1440, 1024, 375])('activar el modo con dos asientos elegidos conserva la selección (%i px)', async (size) => {
  width = size;
  render(
    <SessionProvider>
      <DemoModeProvider>
        <TopBar />
        <DemoLayout><EventDetail eventId={event.id} /></DemoLayout>
      </DemoModeProvider>
    </SessionProvider>,
  );
  await act(async () => {});
  const seat = (id: string) => screen.getByRole('button', { name: new RegExp(`^Asiento ${id},`) });
  fireEvent.click(seat('F6'));
  fireEvent.click(seat('F7'));
  const selected = seat('F6');

  await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Modo demo' })); });

  expect(consoles()).toHaveLength(1);
  expect(seat('F6')).toBe(selected);
  expect(seat('F6')).toHaveAccessibleName('Asiento F6, seleccionado');
  expect(seat('F7')).toHaveAccessibleName('Asiento F7, seleccionado');
});
