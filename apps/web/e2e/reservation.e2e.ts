import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { expect, test, type APIRequestContext, type Page, type Route } from '@playwright/test';
import type { ReservationResponse, SeatMapResponse } from '@ticketera/contracts';
import { seedEvents } from '../src/lib/events.fixture';

const loginPath = '/api/auth/login';
const reservationsPath = '/api/reservations';
const seatMapRoute = '**/api/events/*/seats';
const abortSeatMap = (route: Route) => route.abort();

function readCredentials() {
  const read = (file: string) => parseEnv(readFileSync(resolve(__dirname, '../../..', file), 'utf8'));
  try {
    return read('.env');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return read('.env.example');
  }
}

async function clearActiveHold(request: APIRequestContext, eventId: string) {
  const active = await request.get(`${reservationsPath}/active`, { params: { eventId } });
  if (active.status() === 404) return;
  await expect(active).toBeOK();
  const { reservation }: ReservationResponse = await active.json();
  await expect(await request.delete(`${reservationsPath}/${reservation.id}`)).toBeOK();
}

async function login(
  page: Page,
  eventId: string,
  email: string,
  passwordVariable: string,
  credentials: ReturnType<typeof readCredentials>,
) {
  const password = process.env[passwordVariable] ?? credentials[passwordVariable];
  if (!password) throw new Error(`Falta ${passwordVariable} para iniciar sesión como ${email}.`);
  const eventPath = `/events/${eventId}`;

  // Reutiliza el POST del formulario para limpiar la sesión por API antes de abrir Gala.
  await page.route(`**${loginPath}`, async (route) => {
    const response = await page.request.fetch(route.request());
    try {
      await expect(response).toBeOK();
      await clearActiveHold(page.request, eventId);
    } finally {
      await route.fulfill({ response });
    }
  }, { times: 1 });

  await page.goto(`/login?next=${encodeURIComponent(eventPath)}`);
  await page.locator('input[name=email]').fill(email);
  await page.locator('input[name=password]').fill(password);
  await Promise.all([
    page.waitForURL(eventPath),
    page.getByRole('button', { name: 'Entrar', exact: true }).click(),
  ]);
}

function reservationResponse(page: Page, method: string, path: string) {
  return page.waitForResponse((response) =>
    response.request().method() === method && new URL(response.url()).pathname === path,
  ).then((response) => ({ response, receivedAt: performance.now() }));
}

async function expectSeatWithinThreeSeconds(page: Page, name: string, since: number) {
  const remaining = Math.floor(3_000 - (performance.now() - since));
  expect(remaining, `Tiempo restante para ver «${name}»`).toBeGreaterThan(0);
  await page.getByRole('button', { name, exact: true }).waitFor({ state: 'visible', timeout: remaining });
}

test('propaga la retención y la liberación de Gala y rechaza una segunda retención', async ({ page: ana, browser, baseURL }) => {
  const gala = seedEvents.find(({ name }) => name === 'Gala de Verano');
  if (!gala) throw new Error('Falta Gala de Verano en el catálogo de prueba.');
  const credentials = readCredentials();
  const brunoContext = await browser.newContext({ baseURL });

  try {
    const bruno = await brunoContext.newPage();
    await Promise.all([
      login(ana, gala.id, 'ana@demo.local', 'FIXED_USER_1_PASSWORD', credentials),
      login(bruno, gala.id, 'bruno@demo.local', 'FIXED_USER_2_PASSWORD', credentials),
    ]);

    const seatMap = await ana.request.get(`/api/events/${gala.id}/seats`);
    await expect(seatMap).toBeOK();
    const { seats }: SeatMapResponse = await seatMap.json();
    const seat = seats.find(({ row, status }) => row === 'H' && status === 'available');
    if (!seat) throw new Error('No hay asientos disponibles en la fila H de Gala de Verano.');

    const available = `Asiento ${seat.label}, disponible`;
    const held = `Asiento ${seat.label}, retenido por otra persona`;
    const retain = 'Retener asientos';
    const release = ana.getByRole('button', { name: 'Soltar asientos', exact: true });

    await bruno.getByRole('button', { name: available, exact: true }).click();
    await bruno.route(seatMapRoute, abortSeatMap);
    await ana.getByRole('button', { name: available, exact: true }).click();
    const [hold] = await Promise.all([
      reservationResponse(ana, 'POST', reservationsPath),
      ana.getByRole('button', { name: retain, exact: true }).click(),
    ]);
    expect(hold.response.ok()).toBe(true);
    await expect(release).toBeVisible();

    const [conflict] = await Promise.all([
      reservationResponse(bruno, 'POST', reservationsPath),
      bruno.getByRole('button', { name: retain, exact: true }).click(),
    ]);
    expect(conflict.response.status()).toBe(409);
    await expect(bruno.getByText(`Esos asientos ya no están disponibles: ${seat.label}`, { exact: true })).toBeVisible();
    await bruno.unroute(seatMapRoute, abortSeatMap);
    await expectSeatWithinThreeSeconds(bruno, held, hold.receivedAt);

    const { reservation }: ReservationResponse = await hold.response.json();
    const [released] = await Promise.all([
      reservationResponse(ana, 'DELETE', `${reservationsPath}/${reservation.id}`),
      release.click(),
    ]);
    expect(released.response.ok()).toBe(true);
    await expect(ana.getByText('Soltaste tus asientos', { exact: true })).toBeVisible();
    await expectSeatWithinThreeSeconds(bruno, available, released.receivedAt);
  } finally {
    await brunoContext.close();
  }
});
