import { fetchEvents } from './api';
import { seedEvents } from './events.fixture';

const request = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();

beforeEach(() => {
  request.mockReset();
  globalThis.fetch = request;
});

it('pide el catálogo en el mismo origen y devuelve el arreglo validado', async () => {
  const { signal } = new AbortController();
  request.mockResolvedValue({
    ok: true,
    json: async () => ({ events: seedEvents }),
  } as Response);

  await expect(fetchEvents(signal)).resolves.toEqual(seedEvents);
  expect(request).toHaveBeenCalledWith('/api/events', expect.objectContaining({ signal }));
});

it('lanza un error si el catálogo responde con 503', async () => {
  request.mockResolvedValue({ ok: false, status: 503 } as Response);

  await expect(fetchEvents()).rejects.toThrow();
});

it('rechaza una respuesta fuera de contrato', async () => {
  request.mockResolvedValue({ ok: true, json: async () => ({ events: [null] }) } as Response);

  await expect(fetchEvents()).rejects.toThrow();
});
