import { resolve } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { SeatMapResponse } from '@ticketera/contracts';
import { seedEvents } from '../../src/lib/events.fixture';

// Graba las dos escenas de la demo real para el README. Se corre con "pnpm demo:video".

const outputDir = resolve(__dirname, '../../.next/playwright-video');
const readingPause = 1_500;
const paymentTimeout = 90_000;
const forbiddenNotice = 'Circuito abierto';

const event = seedEvents.find(({ name }) => name === 'Gala de Verano');
if (!event) throw new Error('Falta Gala de Verano en el catálogo de prueba.');

async function record(page: Page, scene: 'compra' | 'pago-tardio') {
  const { width, height } = page.viewportSize()!;
  const path = resolve(outputDir, `${scene}.webm`);
  await page.screencast.start({ path, size: { width, height }, quality: 100 });
  // Solo el cursor: el rótulo con el selector de cada acción tapaba la barra superior.
  await page.screencast.showActions({ cursor: 'pointer', style: { title: 'display: none' } });
}

/** Desplaza de un salto, también dentro de la consola: cada cuadro de un desplazamiento animado pesa en el GIF. */
async function scrollTo(target: Locator, block: ScrollLogicalPosition) {
  await expect(target).toBeVisible({ timeout: paymentTimeout });
  await target.evaluate((element, position) => element.scrollIntoView({ behavior: 'instant', block: position }), block);
  await expect(target).toBeInViewport();
}

/** Momento clave: queda a la vista y quieto el tiempo suficiente para leerlo. */
async function show(target: Locator, block: ScrollLogicalPosition = 'nearest') {
  await scrollTo(target, block);
  await target.page().waitForTimeout(readingPause);
}

async function press(target: Locator) {
  await scrollTo(target, 'nearest');
  await target.click();
}

/** La grabación no sirve si "Circuito abierto" llegó a verse en algún momento. */
async function watchCircuit(page: Page) {
  await page.addInitScript((notice) => {
    new MutationObserver(() => {
      if (document.body?.textContent?.includes(notice)) Object.assign(window, { circuitOpened: true });
    }).observe(document, { subtree: true, childList: true, characterData: true });
  }, forbiddenNotice);
}

async function expectCircuitNeverOpened(page: Page) {
  expect(await page.evaluate(() => 'circuitOpened' in window), `Apareció "${forbiddenNotice}"`).toBe(false);
}

async function openLogin(page: Page) {
  await watchCircuit(page);
  await page.goto('/login');
  // "Entrar" en la barra solo aparece con la página hidratada y la sesión consultada.
  await expect(page.getByRole('link', { name: 'Entrar', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Entrar como demo', exact: true })).toBeVisible();
}

function eventLink(page: Page) {
  return page.getByRole('link', { name: event!.name, exact: true });
}

async function openEvent(page: Page) {
  await press(eventLink(page));
  await expect(page.getByRole('heading', { name: event!.name, exact: true })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Plano de asientos' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Salir', exact: true })).toBeVisible();
}

function demoConsole(page: Page) {
  return page.getByRole('region', { name: 'Consola demo', exact: true });
}

async function activateDemo(page: Page) {
  const toggle = page.getByRole('switch', { name: 'Modo demo' });
  await press(toggle);
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(demoConsole(page).getByRole('list', { name: 'Servicios', exact: true })).toBeVisible();
}

/** Dos asientos libres y contiguos, sin pasillo entre ellos; los primeros del plano. */
async function chooseSeats(page: Page) {
  const response = await page.request.get(`/api/events/${event!.id}/seats`);
  await expect(response).toBeOK();
  const { seats, layout }: SeatMapResponse = await response.json();
  const free = seats.filter(({ status }) => status === 'available')
    .sort((a, b) => a.row.localeCompare(b.row) || a.number - b.number);
  const first = free.find((seat, index) => {
    const next = free[index + 1];
    return next?.row === seat.row && next.number === seat.number + 1 && seat.number !== layout.aisleAfter;
  });
  if (!first) throw new Error(`No quedan 2 asientos libres contiguos en ${event!.name}.`);

  for (const { label } of [first, free[free.indexOf(first) + 1]]) {
    await press(page.getByRole('button', { name: `Asiento ${label}, disponible`, exact: true }));
    await expect(page.getByRole('button', { name: `Asiento ${label}, seleccionado`, exact: true })).toBeVisible();
  }
  await show(page.getByRole('region', { name: 'Resumen de compra' }));
}

async function holdAndPay(page: Page) {
  await chooseSeats(page);
  await press(page.getByRole('button', { name: 'Retener asientos', exact: true }));
  await expect(page.getByRole('button', { name: 'Soltar asientos', exact: true })).toBeVisible();
  await show(page.getByRole('region', { name: 'Resumen de compra' }));
  await press(page.getByRole('button', { name: /^Pagar \(simulado\) · / }));
  await page.waitForURL(/\/reservations\//);
}

function heading(page: Page, name: string) {
  return page.getByRole('heading', { name, exact: true });
}

test.beforeEach(() => {
  test.setTimeout(150_000);
});

test.afterEach(async ({ page }) => {
  await page.screencast.stop();
});

test('compra', async ({ page }) => {
  await openLogin(page);
  await record(page, 'compra');
  const enter = page.getByRole('button', { name: 'Entrar como demo', exact: true });
  await show(enter);
  await enter.click();

  await show(eventLink(page));
  await openEvent(page);
  await activateDemo(page);
  await show(demoConsole(page).getByRole('list', { name: 'Servicios', exact: true }));

  await holdAndPay(page);
  await show(heading(page, 'Pago aprobado'), 'center');

  const saga = demoConsole(page).getByRole('list', { name: 'Saga', exact: true });
  await expect(saga.getByRole('listitem')).toHaveText(
    [/^Reservas\s*Listo/, /^Pagos\s*Listo/, /^Entradas\s*Listo/, /^Avisos\s*Listo/],
    { timeout: paymentTimeout },
  );
  await show(saga);
  await show(page.getByRole('img', { name: /^QR de la entrada/ }).first(), 'center');
  await expectCircuitNeverOpened(page);
});

test('pago-tardio', async ({ page }) => {
  // La entrada y el modo demo ya se vieron en la primera escena: se preparan sin grabar.
  await openLogin(page);
  await page.getByRole('button', { name: 'Entrar como demo', exact: true }).click();
  await openEvent(page);
  await activateDemo(page);
  await record(page, 'pago-tardio');

  const slow = demoConsole(page).getByRole('button', { name: 'Lentitud', exact: true });
  await press(slow);
  await expect(slow).toHaveAttribute('aria-pressed', 'true');
  await show(demoConsole(page).getByText(/^Activa · \d:\d{2}$/));

  await holdAndPay(page);
  await show(heading(page, 'Procesando pago'), 'center');

  const log = demoConsole(page).getByRole('log', { name: 'Log en vivo' });
  await show(log.getByRole('listitem').filter({ hasText: 'Intento 1 de 4: timeout' }));

  await press(demoConsole(page).getByRole('button', { name: 'Vencer reserva ya', exact: true }));
  await show(heading(page, 'Venció; el cobro fue reembolsado'), 'center');
  await show(log.getByRole('listitem').filter({ hasText: 'Venció; el cobro fue reembolsado' }));
  await expectCircuitNeverOpened(page);
});
