import { ERROR_CODES } from '@ticketera/contracts';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { LoginForm } from './LoginForm';
import { SessionProvider } from './SessionProvider';

const request = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>();
const push = jest.fn();

jest.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

const user = { id: 'd630ce34-91a4-431b-9868-f627f1984e14', name: 'Puma Turquesa', type: 'guest' };

beforeEach(() => {
  request.mockReset();
  request.mockResolvedValueOnce({ ok: false, status: 401 } as Response);
  push.mockReset();
  globalThis.fetch = request;
});

function renderLogin(next = '/', fixedLoginEnabled = true) {
  render(<SessionProvider><LoginForm next={next} fixedLoginEnabled={fixedLoginEnabled} /></SessionProvider>);
}

function submitCredentials() {
  fireEvent.change(screen.getByLabelText('Correo'), { target: { value: 'demo@example.test' } });
  fireEvent.change(screen.getByLabelText('Contraseña'), { target: { value: 'incorrecta' } });
  fireEvent.click(screen.getByRole('button', { name: 'Entrar' }));
}

it('muestra un spinner en el botón demo mientras espera', async () => {
  request.mockReturnValueOnce(new Promise(() => {}));
  renderLogin('/', false);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));

  const button = screen.getByRole('button', { name: 'Entrar como demo' });
  fireEvent.click(button);

  expect(button).toBeDisabled();
  expect(within(button).getByRole('status', { name: 'Entrando' })).toBeInTheDocument();
  expect(screen.queryByLabelText('Correo')).not.toBeInTheDocument();
});

it('asocia el error genérico de credenciales al campo de contraseña', async () => {
  request.mockResolvedValueOnce({
    ok: false,
    status: 401,
    json: async () => ({ error: { code: 'invalid_credentials', message: 'Correo o contraseña incorrectos.' } }),
  } as Response);
  renderLogin();
  submitCredentials();

  expect(await screen.findByRole('alert')).toHaveTextContent('Correo o contraseña incorrectos.');
  expect(screen.getByLabelText('Contraseña')).toHaveAccessibleDescription('Correo o contraseña incorrectos.');
  expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument();
  expect(push).not.toHaveBeenCalled();
});

it('al llegar al tope de invitados, explica que puede probar mañana', async () => {
  request.mockResolvedValueOnce({
    ok: false,
    status: 429,
    json: async () => ({
      error: { code: 'guest_limit_reached', message: ERROR_CODES.guest_limit_reached.message },
    }),
  } as Response);
  renderLogin();
  fireEvent.click(screen.getByRole('button', { name: 'Entrar como demo' }));

  expect(await screen.findByRole('alert')).toHaveTextContent(ERROR_CODES.guest_limit_reached.message);
  expect(push).not.toHaveBeenCalled();
});

it.each([
  ['demo', 'https://otro.sitio', '/'],
  ['credenciales', 'https://otro.sitio', '/'],
  ['demo', '//otro.sitio', '/'],
  ['credenciales', '/\\otro.sitio', '/'],
  ['demo', '/events/evento?cantidad=2', '/events/evento?cantidad=2'],
  ['credenciales', '/events/evento', '/events/evento'],
])('al entrar con %s, redirige de %s a %s', async (method, next, expected) => {
  request.mockResolvedValueOnce({ ok: true, json: async () => ({ user }) } as Response);
  renderLogin(next);

  if (method === 'demo') fireEvent.click(screen.getByRole('button', { name: 'Entrar como demo' }));
  else submitCredentials();

  await waitFor(() => expect(push).toHaveBeenCalledWith(expected));
});
