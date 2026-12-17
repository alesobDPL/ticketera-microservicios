import { act, render, screen } from '@testing-library/react';
import { SessionProvider, useSession } from './SessionProvider';

const request = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();

beforeEach(() => {
  request.mockReset();
  globalThis.fetch = request;
});

function SessionStatus() {
  const { status, user } = useSession();
  return <p>{status === 'loading' ? 'Cargando sesión' : (user?.name ?? 'Sin sesión')}</p>;
}

it('deja la sesión lista sin usuario ni error cuando /api/me responde 401', async () => {
  request.mockResolvedValue({ ok: false, status: 401 } as Response);

  render(<SessionProvider><SessionStatus /></SessionProvider>);

  expect(screen.getByText('Cargando sesión')).toBeInTheDocument();
  expect(await screen.findByText('Sin sesión')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(request).toHaveBeenCalledWith('/api/me', expect.objectContaining({
    credentials: 'same-origin', cache: 'no-store',
  }));
});

it('conserva el usuario recién autenticado si la carga inicial responde después', async () => {
  const user = { id: 'd630ce34-91a4-431b-9868-f627f1984e14', name: 'Puma Turquesa', type: 'guest' } as const;
  let respond!: (response: Response) => void;
  request.mockReturnValue(new Promise((resolve) => { respond = resolve; }));

  function SessionAction() {
    const { setUser } = useSession();
    return <button onClick={() => setUser(user)}>Entrar</button>;
  }

  render(<SessionProvider><SessionStatus /><SessionAction /></SessionProvider>);
  await act(async () => { screen.getByRole('button', { name: 'Entrar' }).click(); });
  await act(async () => { respond({ ok: false, status: 401 } as Response); });

  expect(screen.getByText(user.name)).toBeInTheDocument();
});
