import { expect, test } from '@playwright/test';
import type { EventSummary, Me } from '@ticketera/contracts';
import { seedEvents } from '../../src/lib/events.fixture';

const availability: EventSummary['availability'][] = ['available', 'few_left', 'sold_out', null];
const events = seedEvents.map((event, index) => ({ ...event, availability: availability[index] }));
const screenshot = { animations: 'disabled', fullPage: true } as const;
const endpoints = '**/api/events';
const user: Me['user'] = {
  id: 'd630ce34-91a4-431b-9868-f627f1984e14',
  name: 'Puma Turquesa',
  type: 'guest',
};

for (const viewport of [{ width: 375, height: 812 }, { width: 1440, height: 900 }]) {
  const size = `${viewport.width}x${viewport.height}`;

  test.describe(size, () => {
    test.use({ viewport });

    test.beforeEach(async ({ page }) => {
      await page.route('**/api/me', (route) => route.fulfill({ status: 401 }));
    });

    test('cargando', async ({ page }) => {
      await page.route(endpoints, () => {});
      const requested = page.waitForRequest(endpoints);
      await page.goto('/');
      await requested;

      await expect(page.locator('[aria-busy="true"]')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Entrar' })).toBeVisible();
      await expect(page).toHaveScreenshot(`inicio-cargando-${size}.png`, screenshot);
    });

    test('vacío', async ({ page }) => {
      await page.route(endpoints, (route) => route.fulfill({ json: { events: [] } }));
      await page.goto('/');

      await expect(page.getByText('No hay eventos a la venta')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Entrar' })).toBeVisible();
      await expect(page).toHaveScreenshot(`inicio-vacio-${size}.png`, screenshot);
    });

    test('con datos', async ({ page }) => {
      await page.route(endpoints, (route) => route.fulfill({ json: { events } }));
      await page.goto('/');

      await expect(page.getByRole('heading', { name: 'Próximos eventos' })).toBeVisible();
      await expect(page.getByRole('article')).toHaveCount(4);
      await expect(page.getByText('Disponible', { exact: true })).toBeVisible();
      await expect(page.getByText('Quedan pocos', { exact: true })).toBeVisible();
      await expect(page.getByText('Agotado', { exact: true })).toBeVisible();
      const withoutAvailability = page.getByRole('article').filter({
        has: page.getByRole('heading', { name: events[3].name }),
      });
      await expect(withoutAvailability.getByText(/Disponible|Quedan pocos|Agotado/)).toHaveCount(0);
      await expect(page.getByRole('link', { name: 'Entrar' })).toBeVisible();
      await expect(page).toHaveScreenshot(`inicio-datos-${size}.png`, screenshot);
    });

    test('error', async ({ page }) => {
      await page.route(endpoints, (route) => route.fulfill({ status: 503 }));
      await page.goto('/');

      await expect(page.getByRole('main').getByRole('alert')).toHaveText('No pudimos cargar los eventos.');
      await expect(page.getByRole('button', { name: 'Reintentar' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Entrar' })).toBeVisible();
      await expect(page).toHaveScreenshot(`inicio-error-${size}.png`, screenshot);
    });

    test('con sesión', async ({ page }) => {
      await page.route('**/api/me', (route) => route.fulfill({ json: { user } }));
      await page.route(endpoints, (route) => route.fulfill({ json: { events } }));
      await page.goto('/');

      await expect(page.getByRole('article')).toHaveCount(4);
      await expect(page.getByText(user.name)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Salir' })).toBeVisible();
      await expect(page).toHaveScreenshot(`inicio-con-sesion-${size}.png`, screenshot);
    });
  });
}
