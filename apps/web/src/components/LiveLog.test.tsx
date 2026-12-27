import { fireEvent, render, screen, within } from '@testing-library/react';
import type { DemoTrace } from '@ticketera/contracts';
import { LiveLog } from './LiveLog';

function trace(n: number, overrides: Partial<DemoTrace> = {}): DemoTrace {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    kind: 'trace',
    correlationId: '295f1909-ca74-465d-8b8a-46652df88164',
    userId: '3a27e6a4-9b36-4a9d-9d9a-6f6a2e6f6a2e',
    service: 'pagos',
    step: 'pagos',
    status: 'ok',
    detail: `Evento ${n}`,
    occurredAt: '2027-01-01T15:04:05Z',
    ...overrides,
  };
}

// jsdom no calcula layout: la geometría del contenedor se simula.
function fakeScroll(element: HTMLElement) {
  const box = { top: 0, height: 500, client: 100 };
  Object.defineProperties(element, {
    scrollHeight: { configurable: true, get: () => box.height },
    clientHeight: { configurable: true, get: () => box.client },
    scrollTop: {
      configurable: true,
      get: () => box.top,
      set: (value: number) => { box.top = Math.min(value, box.height - box.client); },
    },
  });
  return box;
}

// jsdom no tiene ResizeObserver: se sustituye para avisar a mano que cambió un tamaño.
const observers = new Set<FakeResizeObserver>();

class FakeResizeObserver {
  private readonly targets = new Set<Element>();
  constructor(private readonly callback: () => void) { observers.add(this); }
  observe(target: Element) { this.targets.add(target); }
  unobserve(target: Element) { this.targets.delete(target); }
  disconnect() { observers.delete(this); }
  static resize(target: Element) {
    observers.forEach((observer) => { if (observer.targets.has(target)) observer.callback(); });
  }
}

beforeEach(() => { Object.assign(window, { ResizeObserver: FakeResizeObserver }); });

afterEach(() => {
  observers.clear();
  Reflect.deleteProperty(window, 'ResizeObserver');
});

/** Log con dos trazas, siguiendo el final (top 400 de 500). */
function renderFollowing() {
  const view = render(<LiveLog traces={[trace(1)]} />);
  const log = screen.getByRole('log');
  const box = fakeScroll(log);
  view.rerender(<LiveLog traces={[trace(1), trace(2)]} />);
  fireEvent.scroll(log);
  return { ...view, log, box };
}

function moveTo(log: HTMLElement, box: { top: number }, top: number) {
  box.top = top;
  fireEvent.scroll(log);
}

const UPWARD_GESTURES: [string, (log: HTMLElement) => void][] = [
  ['la rueda', (log) => { fireEvent.wheel(log, { deltaY: -100 }); }],
  ['el toque', (log) => {
    fireEvent.touchStart(log, { touches: [{ clientY: 100 }] });
    fireEvent.touchMove(log, { touches: [{ clientY: 160 }] });
  }],
  ['la flecha arriba', (log) => { fireEvent.keyDown(log, { key: 'ArrowUp' }); }],
  ['RePág', (log) => { fireEvent.keyDown(log, { key: 'PageUp' }); }],
  ['Inicio', (log) => { fireEvent.keyDown(log, { key: 'Home' }); }],
  ['Mayús+Espacio', (log) => { fireEvent.keyDown(log, { key: ' ', shiftKey: true }); }],
  ['el arrastre de la barra', (log) => { fireEvent.pointerDown(log, { pointerType: 'mouse' }); }],
];

it('es un log que no se anuncia solo y muestra hora, servicio, estado, correlación y detail', () => {
  render(<LiveLog traces={[trace(1, { service: 'pasarela-simulada', status: 'retry' })]} />);
  const log = screen.getByRole('log');
  expect(log).toHaveAttribute('aria-live', 'off');
  expect(log).toHaveAttribute('tabindex', '0');
  const entry = within(log).getByRole('listitem');
  expect(within(entry).getByText('12:04:05')).toHaveAttribute('dateTime', '2027-01-01T15:04:05Z');
  expect(within(entry).getByText('pasarela')).toBeVisible();
  expect(within(entry).getByText('Reintentando')).toBeVisible();
  expect(within(entry).getByText('295f1909')).toBeVisible();
  expect(within(entry).getByText('Evento 1')).toBeVisible();
});

it.each([
  ['started', 'En curso'],
  ['ok', 'Listo'],
  ['failed', 'Falló'],
] as const)('dice el estado %s como "%s"', (status, text) => {
  render(<LiveLog traces={[trace(1, { status })]} />);
  expect(screen.getByText(text)).toBeVisible();
});

it('muestra un detail con etiquetas como texto literal', () => {
  const { container } = render(<LiveLog traces={[trace(1, { detail: '<b>hola</b>' })]} />);
  expect(screen.getByText('<b>hola</b>')).toBeVisible();
  expect(container.querySelector('b')).not.toBeInTheDocument();
});

it('sigue el final al llegar trazas', () => {
  const { rerender } = render(<LiveLog traces={[trace(1)]} />);
  const box = fakeScroll(screen.getByRole('log'));
  rerender(<LiveLog traces={[trace(1), trace(2)]} />);
  expect(box.top).toBe(400);
  box.height = 600;
  rerender(<LiveLog traces={[trace(1), trace(2), trace(3)]} />);
  expect(box.top).toBe(500);
  expect(screen.getByRole('button', { name: 'Pausar' })).toBeVisible();
});

it('deja de seguir si el usuario sube, y "Reanudar" vuelve al final', () => {
  const { rerender } = render(<LiveLog traces={[trace(1)]} />);
  const log = screen.getByRole('log');
  const box = fakeScroll(log);
  rerender(<LiveLog traces={[trace(1), trace(2)]} />);
  fireEvent.scroll(log);

  fireEvent.wheel(log, { deltaY: -100 });
  box.top = 150;
  fireEvent.scroll(log);
  box.height = 600;
  rerender(<LiveLog traces={[trace(1), trace(2), trace(3)]} />);
  expect(box.top).toBe(150);

  fireEvent.click(screen.getByRole('button', { name: 'Reanudar' }));
  expect(box.top).toBe(500);
  expect(screen.getByRole('button', { name: 'Pausar' })).toBeVisible();
});

it('"Pausar" detiene el autoscroll y "Reanudar" vuelve al final', () => {
  const { rerender } = render(<LiveLog traces={[trace(1)]} />);
  const box = fakeScroll(screen.getByRole('log'));
  rerender(<LiveLog traces={[trace(1), trace(2)]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Pausar' }));

  box.height = 700;
  rerender(<LiveLog traces={[trace(1), trace(2), trace(3)]} />);
  expect(box.top).toBe(400);
  expect(screen.getByText('Evento 3')).toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Reanudar' }));
  expect(box.top).toBe(600);
});

it('un desplazamiento hacia abajo o ya al final no pausa', () => {
  const { rerender } = render(<LiveLog traces={[trace(1)]} />);
  const log = screen.getByRole('log');
  const box = fakeScroll(log);
  rerender(<LiveLog traces={[trace(1), trace(2)]} />);
  fireEvent.scroll(log);
  box.height = 600;
  fireEvent.scroll(log);
  expect(screen.getByRole('button', { name: 'Pausar' })).toBeVisible();
});

it('un movimiento sin gesto del usuario no pausa y el log vuelve al último evento', () => {
  const { log, box } = renderFollowing();
  moveTo(log, box, 370);
  expect(screen.getByRole('button', { name: 'Pausar' })).toBeVisible();
  expect(box.top).toBe(400);
});

it.each([
  ['una rueda hacia abajo', (log: HTMLElement) => { fireEvent.wheel(log, { deltaY: 100 }); }],
  ['un Ctrl+rueda (zoom)', (log: HTMLElement) => { fireEvent.wheel(log, { deltaY: -100, ctrlKey: true }); }],
  ['una tecla que no sube', (log: HTMLElement) => { fireEvent.keyDown(log, { key: 'ArrowDown' }); }],
  ['un toque sin arrastrar', (log: HTMLElement) => {
    fireEvent.touchStart(log, { touches: [{ clientY: 100 }] });
    fireEvent.touchEnd(log, { touches: [] });
  }],
  ['un clic en una fila ya soltado', (log: HTMLElement) => {
    fireEvent.pointerDown(within(log).getAllByRole('listitem')[0]!, { pointerType: 'mouse' });
    fireEvent.pointerUp(window, { pointerType: 'mouse' });
  }],
])('tras %s, un reacomodo no pausa', (_name, act) => {
  const { log, box } = renderFollowing();
  act(log);
  moveTo(log, box, 370);
  expect(screen.getByRole('button', { name: 'Pausar' })).toBeVisible();
  expect(box.top).toBe(400);
});

it.each(UPWARD_GESTURES)('subir con %s pausa y "Reanudar" vuelve al final', (_name, gesture) => {
  const { log, box } = renderFollowing();
  gesture(log);
  moveTo(log, box, 150);
  expect(box.top).toBe(150);

  fireEvent.click(screen.getByRole('button', { name: 'Reanudar' }));
  expect(box.top).toBe(400);
  expect(screen.getByRole('button', { name: 'Pausar' })).toBeVisible();
});

it('un clic en la pista de la barra pausa aunque el scroll llegue después de soltar', () => {
  const { log, box } = renderFollowing();
  fireEvent.pointerDown(log, { pointerType: 'mouse' });
  fireEvent.pointerUp(window, { pointerType: 'mouse' });
  moveTo(log, box, 300);
  expect(screen.getByRole('button', { name: 'Reanudar' })).toBeVisible();
});

it('tras "Reanudar", el gesto anterior ya no cuenta', () => {
  const { log, box } = renderFollowing();
  fireEvent.wheel(log, { deltaY: -100 });
  moveTo(log, box, 150);
  fireEvent.click(screen.getByRole('button', { name: 'Reanudar' }));

  moveTo(log, box, 370);
  expect(screen.getByRole('button', { name: 'Pausar' })).toBeVisible();
  expect(box.top).toBe(400);
});

it('al pasar de oculto a visible muestra el último evento sin que lleguen trazas', () => {
  const traces = [trace(1), trace(2)];
  const { rerender } = render(<LiveLog traces={[trace(1)]} />);
  const log = screen.getByRole('log');
  const box = fakeScroll(log);
  box.height = 0;
  box.client = 0;
  rerender(<LiveLog traces={traces} />);

  box.height = 2419;
  box.client = 278;
  FakeResizeObserver.resize(log);
  expect(box.top).toBe(2141);
  expect(screen.getByRole('button', { name: 'Pausar' })).toBeVisible();
});

it('sigue el final si las filas se reacomodan sin mover el scroll', () => {
  const { log, box } = renderFollowing();
  box.height = 520;
  FakeResizeObserver.resize(within(log).getByRole('list'));
  expect(box.top).toBe(420);
});

// El anclaje de scroll del navegador mueve el final en 1 px; en pausa conserva la posición de lectura.
it('solo marca el log como "siguiendo el final" mientras no está en pausa', () => {
  const { log } = renderFollowing();
  expect(log).toHaveAttribute('data-following');
  fireEvent.click(screen.getByRole('button', { name: 'Pausar' }));
  expect(log).not.toHaveAttribute('data-following');
  fireEvent.click(screen.getByRole('button', { name: 'Reanudar' }));
  expect(log).toHaveAttribute('data-following');
});

it('en pausa, mostrarse de nuevo no mueve el scroll', () => {
  const { log, box } = renderFollowing();
  fireEvent.click(screen.getByRole('button', { name: 'Pausar' }));
  box.height = 700;
  FakeResizeObserver.resize(log);
  expect(box.top).toBe(400);
});
