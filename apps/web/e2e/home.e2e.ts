import { expect, test } from '@playwright/test';
import { seedEvents } from '../src/lib/events.fixture';

test('muestra los cuatro eventos del catálogo de Compose', async ({ page }) => {
  await page.goto('/');

  for (const event of seedEvents) {
    await expect(page.getByRole('heading', { name: event.name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('article')).toHaveCount(4);
  await expect(page.getByText('No pudimos cargar los eventos.')).toHaveCount(0);
});
