import { act, fireEvent, render, screen } from '@testing-library/react';
import { DemoModeProvider } from './DemoModeProvider';
import { SessionProvider } from './SessionProvider';
import { TopBar } from './TopBar';

const request = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
const mockPathname = jest.fn(() => '/');

jest.mock('next/navigation', () => ({ usePathname: () => mockPathname() }));

beforeEach(() => {
  request.mockReset();
  globalThis.fetch = request;
  mockPathname.mockReturnValue('/');
});

it('muestra el enlace Entrar si no hay sesión y no muestra Mis entradas', async () => {
  request.mockResolvedValue({ ok: false, status: 401 } as Response);

  render(<SessionProvider><TopBar /></SessionProvider>);

  expect(await screen.findByRole('link', { name: 'Entrar' })).toHaveAttribute('href', '/login');
  expect(screen.queryByRole('link', { name: 'Mis entradas' })).not.toBeInTheDocument();
});

it('muestra el nombre, Mis entradas y, al salir, cierra la sesión y vuelve a mostrar Entrar', async () => {
  request.mockResolvedValueOnce({
    ok: true,
    json: async () => ({
      user: { id: 'd630ce34-91a4-431b-9868-f627f1984e14', name: 'Puma Turquesa', type: 'guest' },
    }),
  } as Response);
  request.mockResolvedValueOnce({ ok: true, status: 204 } as Response);

  render(<SessionProvider><TopBar /></SessionProvider>);

  const signOut = await screen.findByRole('button', { name: 'Salir' });
  expect(screen.getByText('Puma Turquesa')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Mis entradas' })).toHaveAttribute('href', '/tickets');
  fireEvent.click(signOut);

  expect(await screen.findByRole('link', { name: 'Entrar' })).toBeInTheDocument();
  expect(screen.queryByText('Puma Turquesa')).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Mis entradas' })).not.toBeInTheDocument();
  expect(request).toHaveBeenLastCalledWith('/api/auth/logout', expect.objectContaining({
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
  }));
});

it('pone aria-current en Eventos cuando la ruta es /', async () => {
  request.mockResolvedValueOnce({
    ok: true,
    json: async () => ({
      user: { id: 'd630ce34-91a4-431b-9868-f627f1984e14', name: 'Puma Turquesa', type: 'guest' },
    }),
  } as Response);
  mockPathname.mockReturnValue('/');

  render(<SessionProvider><TopBar /></SessionProvider>);

  await screen.findByRole('link', { name: 'Mis entradas' });
  expect(screen.getByRole('link', { name: 'Eventos' })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByRole('link', { name: 'Mis entradas' })).not.toHaveAttribute('aria-current');
});

it('pone aria-current en Mis entradas cuando la ruta es /tickets', async () => {
  request.mockResolvedValueOnce({
    ok: true,
    json: async () => ({
      user: { id: 'd630ce34-91a4-431b-9868-f627f1984e14', name: 'Puma Turquesa', type: 'guest' },
    }),
  } as Response);
  mockPathname.mockReturnValue('/tickets');

  render(<SessionProvider><TopBar /></SessionProvider>);

  expect(await screen.findByRole('link', { name: 'Mis entradas' })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByRole('link', { name: 'Eventos' })).not.toHaveAttribute('aria-current');
});

it('no pone aria-current en ninguno de los dos en otra ruta', async () => {
  request.mockResolvedValueOnce({
    ok: true,
    json: async () => ({
      user: { id: 'd630ce34-91a4-431b-9868-f627f1984e14', name: 'Puma Turquesa', type: 'guest' },
    }),
  } as Response);
  mockPathname.mockReturnValue('/events/abc');

  render(<SessionProvider><TopBar /></SessionProvider>);

  await screen.findByRole('link', { name: 'Mis entradas' });
  expect(screen.getByRole('link', { name: 'Eventos' })).not.toHaveAttribute('aria-current');
  expect(screen.getByRole('link', { name: 'Mis entradas' })).not.toHaveAttribute('aria-current');
});

it.each([
  ['sin sesión', { ok: false, status: 401 }],
  ['con sesión', {
    ok: true,
    json: async () => ({
      user: { id: 'd630ce34-91a4-431b-9868-f627f1984e14', name: 'Puma Turquesa', type: 'guest' },
    }),
  }],
])('el interruptor Modo demo alterna y refleja aria-checked %s', async (_, me) => {
  window.localStorage.clear();
  request.mockResolvedValue(me as unknown as Response);
  // Sin EventSource en jsdom: el stream real lo cubren las pruebas del proveedor.
  (globalThis as unknown as { EventSource: unknown }).EventSource = class { close() {} };

  render(<SessionProvider><DemoModeProvider><TopBar /></DemoModeProvider></SessionProvider>);
  await act(async () => {});
  const demo = screen.getByRole('switch', { name: 'Modo demo' });
  expect(demo).toHaveAttribute('aria-checked', 'false');

  await act(async () => { fireEvent.click(demo); });
  expect(demo).toHaveAttribute('aria-checked', 'true');
  expect(window.localStorage.getItem('ticketera.demo')).toBe('true');

  await act(async () => { fireEvent.click(demo); });
  expect(demo).toHaveAttribute('aria-checked', 'false');
  window.localStorage.clear();
});
