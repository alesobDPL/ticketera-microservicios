import { fireEvent, render, screen } from '@testing-library/react';
import { SessionProvider } from './SessionProvider';
import { TopBar } from './TopBar';

const request = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();

beforeEach(() => {
  request.mockReset();
  globalThis.fetch = request;
});

it('muestra el enlace Entrar si no hay sesión', async () => {
  request.mockResolvedValue({ ok: false, status: 401 } as Response);

  render(<SessionProvider><TopBar /></SessionProvider>);

  expect(await screen.findByRole('link', { name: 'Entrar' })).toHaveAttribute('href', '/login');
});

it('muestra el nombre y, al salir, cierra la sesión y vuelve a mostrar Entrar', async () => {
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
  fireEvent.click(signOut);

  expect(await screen.findByRole('link', { name: 'Entrar' })).toBeInTheDocument();
  expect(screen.queryByText('Puma Turquesa')).not.toBeInTheDocument();
  expect(request).toHaveBeenLastCalledWith('/api/auth/logout', expect.objectContaining({
    method: 'POST', credentials: 'same-origin', cache: 'no-store',
  }));
});
