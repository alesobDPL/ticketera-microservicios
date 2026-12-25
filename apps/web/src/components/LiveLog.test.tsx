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
