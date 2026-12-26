import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, test } from '@playwright/test';

const hostname = '127.0.0.1';
const port = '3101';
const alternateLogin = `http://${hostname}:${port}/login`;
const screenshot = { animations: 'disabled', fullPage: true } as const;
let server: ReturnType<typeof spawn> | undefined;
let loginWithForm: string;
let loginWithoutForm: string;

test.beforeAll(async ({ request }) => {
  // Con la máquina cargada, arrancar el segundo `next start` tarda bastante más de 15 s.
  test.setTimeout(90_000);
  const mainPage = await request.get('/login');
  expect(mainPage.ok()).toBe(true);
  const mainLoginEnabled = (await mainPage.text()).includes('name="password"');

  // El webServer del proyecto usa su entorno habitual. El segundo arranca con
  // FIXED_LOGIN_ENABLED invertido para capturar los dos renders del servidor.
  const child = spawn(process.execPath, [
    'node_modules/next/dist/bin/next', 'start', '--hostname', hostname, '--port', port,
  ], {
    env: { ...process.env, FIXED_LOGIN_ENABLED: String(!mainLoginEnabled) },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  await once(child, 'spawn');
  server = child;
  await expect.poll(async () => {
    if (child.exitCode !== null) throw new Error('El segundo servidor de login se cerró.');
    try {
      return (await fetch(alternateLogin)).status;
    } catch {
      return undefined;
    }
  }, { timeout: 60_000 }).toBe(200);

  loginWithForm = mainLoginEnabled ? '/login' : alternateLogin;
  loginWithoutForm = mainLoginEnabled ? alternateLogin : '/login';
});

test.afterAll(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    const closed = once(server, 'exit');
    server.kill();
    await closed;
  }
});

for (const viewport of [{ width: 375, height: 812 }, { width: 1440, height: 900 }]) {
  const size = `${viewport.width}x${viewport.height}`;

  test.describe(size, () => {
    test.use({ viewport });

    test.beforeEach(async ({ page }) => {
      await page.route('**/api/me', (route) => route.fulfill({ status: 401 }));
    });

    test('login con formulario', async ({ page }) => {
      await page.goto(loginWithForm);

      await expect(page.getByRole('link', { name: 'Entrar' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Entrar como demo' })).toBeVisible();
      await expect(page.getByLabel('Correo')).toBeVisible();
      await expect(page.getByLabel('Contraseña')).toBeVisible();
      await expect(page).toHaveScreenshot(`login-con-formulario-${size}.png`, screenshot);
    });

    test('login sin formulario', async ({ page }) => {
      await page.goto(loginWithoutForm);

      await expect(page.getByRole('link', { name: 'Entrar' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Entrar como demo' })).toBeVisible();
      await expect(page.getByLabel('Correo')).toHaveCount(0);
      await expect(page).toHaveScreenshot(`login-sin-formulario-${size}.png`, screenshot);
    });

    test('login con credenciales inválidas', async ({ page }) => {
      await page.route('**/api/auth/login', (route) => route.fulfill({
        status: 401,
        json: { error: { code: 'invalid_credentials', message: 'Correo o contraseña incorrectos.' } },
      }));
      await page.goto(`${loginWithForm}?motivo=sesion`);

      await expect(page.getByText('Tu sesión terminó', { exact: true })).toBeVisible();
      await page.getByLabel('Correo').fill('demo@example.test');
      await page.getByLabel('Contraseña').fill('incorrecta');
      await page.getByRole('button', { name: 'Entrar', exact: true }).click();
      await expect(page.getByRole('main').getByRole('alert')).toHaveText('Correo o contraseña incorrectos.');
      await expect(page.getByLabel('Contraseña')).toHaveAccessibleDescription('Correo o contraseña incorrectos.');
      await expect(page).toHaveScreenshot(`login-error-${size}.png`, screenshot);
    });
  });
}
