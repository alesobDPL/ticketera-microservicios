import { fireEvent, render, screen, within } from '@testing-library/react';
import { seedEvents } from '../lib/events.fixture';
import { EventList } from './EventList';

const request = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();

function respondWith(body: unknown) {
  request.mockResolvedValueOnce({ ok: true, json: async () => body } as Response);
}

beforeEach(() => {
  request.mockReset();
  globalThis.fetch = request;
});

it('señala la carga mientras la petición sigue pendiente', () => {
  request.mockImplementation(() => new Promise(() => {}));

  const { container } = render(<EventList />);

  expect(container.querySelector('[aria-busy="true"]')).toBeInTheDocument();
});

it('coloca el evento marcado en el destacado y los demás en Próximos eventos', async () => {
  const [gala, ...upcoming] = seedEvents;
  respondWith({ events: [...upcoming, gala] });

  render(<EventList />);

  expect(await screen.findByRole('heading', { level: 1, name: gala.name })).toBeInTheDocument();
  const list = screen.getByRole('region', { name: 'Próximos eventos' });
  for (const event of upcoming) {
    expect(within(list).getByRole('heading', { name: event.name })).toBeInTheDocument();
  }
});

it('destaca el primer evento si ninguno viene marcado y omite la lista si solo hay uno', async () => {
  const [gala] = seedEvents;
  respondWith({ events: [{ ...gala, featured: false }] });

  render(<EventList />);

  expect(await screen.findByRole('heading', { level: 1, name: gala.name })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Próximos eventos' })).not.toBeInTheDocument();
});

it('muestra el estado vacío cuando no hay eventos', async () => {
  respondWith({ events: [] });

  render(<EventList />);

  expect(await screen.findByText('No hay eventos a la venta')).toBeInTheDocument();
});

it('muestra el error de un 503 y vuelve a cargar el catálogo al reintentar', async () => {
  request.mockResolvedValueOnce({ ok: false, status: 503 } as Response);
  respondWith({ events: seedEvents });

  render(<EventList />);

  expect(await screen.findByText('No pudimos cargar los eventos.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));

  for (const event of seedEvents) {
    expect(await screen.findByRole('heading', { name: event.name })).toBeInTheDocument();
  }
  expect(request).toHaveBeenCalledTimes(2);
});

it('muestra el error cuando el catálogo incumple el contrato', async () => {
  respondWith({ events: [{ name: 'Evento inválido' }] });

  render(<EventList />);

  expect(await screen.findByText('No pudimos cargar los eventos.')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
});
