import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { Me, ReservationResponse, SeatMapResponse } from '@ticketera/contracts';
import { seedEvents } from '../src/lib/events.fixture';

const root = resolve(__dirname, '../../..');
const composeEnvArgs = existsSync(resolve(root, '.env')) || process.env.COMPOSE_ENV_FILES
  ? []
  : ['--env-file', '.env.example'];
const reservationsPath = '/api/reservations';
const paymentTimeout = 90_000;

function dockerCompose(args: string[], input?: string) {
  const result = spawnSync('docker', ['compose', ...composeEnvArgs, ...args], {
    cwd: root, input, timeout: 30_000, encoding: 'utf8',
  });
  if (result.error || result.status !== 0) {
    throw new Error(`Falló docker compose ${args[0]} (${result.error?.message ?? result.status}).`);
  }
  return result.stdout.trim();
}

function queryDatabase(database: 'reservas' | 'pagos', sql: string, ...variables: string[]) {
  const passwordVariable = `${database.toUpperCase()}_DB_PASSWORD`;
  const command = `PGPASSWORD="$${passwordVariable}" psql -h localhost -U ${database} -d ${database}_db ` +
    '-X -qAt -v ON_ERROR_STOP=1 "$@" -c "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" -f - -c COMMIT';
  return dockerCompose(['exec', '-T', 'postgres', 'sh', '-c', command, 'psql', ...variables], sql);
}

function reservationResponse(page: Page, method: string, path: string) {
  return page.waitForResponse((response) =>
    response.request().method() === method && new URL(response.url()).pathname === path,
  );
}

async function loginGuest(page: Page, eventId: string) {
  const eventPath = `/events/${eventId}`;
  await page.goto(`/login?next=${encodeURIComponent(eventPath)}`);
  const [response] = await Promise.all([
    reservationResponse(page, 'POST', '/api/auth/guest'),
    page.waitForURL(eventPath),
    page.getByRole('button', { name: 'Entrar como demo', exact: true }).click(),
  ]);
  expect(response.status()).toBe(201);
  const { user }: Me = await response.json();
  expect(user.type).toBe('guest');
  return user;
}

function seatButton(page: Page, label: string, state: string) {
  return page.getByRole('button', { name: `Asiento ${label}, ${state}`, exact: true });
}

async function holdSeat(page: Page, eventId: string) {
  await page.bringToFront();
  await page.goto(`/events/${eventId}`);
  const seatMap = await page.request.get(`/api/events/${eventId}/seats`);
  await expect(seatMap).toBeOK();
  const { seats }: SeatMapResponse = await seatMap.json();
  // F7 y las filas A y H se utilizan en las pruebas de F2 y de carga.
  const seat = seats.find(({ seatId, row, status }) =>
    status === 'available' && seatId !== 'F7' && row !== 'A' && row !== 'H',
  );
  if (!seat) throw new Error('No hay asientos disponibles para probar el pago en Gala.');

  await seatButton(page, seat.label, 'disponible').click();
  const [response] = await Promise.all([
    reservationResponse(page, 'POST', reservationsPath),
    page.getByRole('button', { name: 'Retener asientos', exact: true }).click(),
  ]);
  expect(response.status()).toBe(201);
  const { reservation }: ReservationResponse = await response.json();
  expect(reservation.status).toBe('HELD');
  expect(reservation.seats).toEqual([{ seatId: seat.seatId, label: seat.label }]);
  await expect(page.getByRole('button', { name: 'Soltar asientos', exact: true })).toBeVisible();
  return { reservation, seat };
}

async function pay(page: Page, id: string, doubleClick = false) {
  const button = page.getByRole('button', { name: /^Pagar \(simulado\) · / });
  const [response] = await Promise.all([
    reservationResponse(page, 'POST', `${reservationsPath}/${id}/pay`),
    page.waitForURL(`/reservations/${id}`),
    doubleClick ? button.dblclick() : button.click(),
  ]);
  expect(response.status()).toBe(202);
  const { reservation }: ReservationResponse = await response.json();
  expect(reservation.id).toBe(id);
  expect(reservation.status).toBe('PAYMENT_PENDING');
}

function paymentStatus(page: Page, name: string) {
  return page.getByRole('heading', { name, exact: true });
}

test('compra con pago aprobado, rechazado, doble clic y recarga', async ({ page: buyer, browser, baseURL }) => {
  test.setTimeout(420_000);
  const gala = seedEvents.find(({ name }) => name === 'Gala de Verano');
  if (!gala) throw new Error('Falta Gala de Verano en el catálogo de prueba.');
  const user = await loginGuest(buyer, gala.id);
  const observerContext = await browser.newContext({ baseURL });

  try {
    const observer = await observerContext.newPage();

    await test.step('Aprueba el pago y otro invitado ve el asiento vendido', async () => {
      const { reservation, seat } = await holdSeat(buyer, gala.id);
      await pay(buyer, reservation.id);
      await expect(paymentStatus(buyer, 'Pago aprobado')).toBeVisible({ timeout: paymentTimeout });

      const observerUser = await loginGuest(observer, gala.id);
      expect(observerUser.id).not.toBe(user.id);
      await expect(seatButton(observer, seat.label, 'vendido')).toBeVisible();
    });

    await test.step('El doble clic en Pagar registra un único cobro', async () => {
      const { reservation } = await holdSeat(buyer, gala.id);
      await pay(buyer, reservation.id, true);
      await expect(paymentStatus(buyer, 'Pago aprobado')).toBeVisible({ timeout: paymentTimeout });
      const count = queryDatabase('pagos', "SELECT count(*) FROM charges WHERE reservation_id = :'reservation_id';",
        '-v', `reservation_id=${reservation.id}`);
      expect(count).toBe('1');
    });

    await test.step('La recarga durante un pago pendiente retoma el sondeo', async () => {
      const { reservation } = await holdSeat(buyer, gala.id);
      // Mantiene la saga pendiente hasta comprobar el sondeo real después de recargar.
      dockerCompose(['pause', 'pagos']);
      try {
        await pay(buyer, reservation.id);
        await expect(paymentStatus(buyer, 'Procesando pago')).toBeVisible();
        await buyer.reload();
        await expect(paymentStatus(buyer, 'Procesando pago')).toBeVisible();

        const poll = await reservationResponse(buyer, 'GET', `${reservationsPath}/${reservation.id}`);
        expect(poll.ok()).toBe(true);
        const { reservation: pending }: ReservationResponse = await poll.json();
        expect(pending.status).toBe('PAYMENT_PENDING');
      } finally {
        dockerCompose(['unpause', 'pagos']);
      }
      await expect(paymentStatus(buyer, 'Pago aprobado')).toBeVisible({ timeout: paymentTimeout });
    });

    await test.step('Rechaza el pago y libera el asiento', async () => {
      const { reservation, seat } = await holdSeat(buyer, gala.id);
      await observer.bringToFront();
      await expect(seatButton(observer, seat.label, 'retenido por otra persona')).toBeVisible();
      await buyer.bringToFront();

      const faultKey = `demo:fault:${user.id}`;
      try {
        expect(dockerCompose(['exec', '-T', 'redis', 'redis-cli', 'SET', faultKey, 'fail'])).toBe('OK');
        await pay(buyer, reservation.id);
        await expect(paymentStatus(buyer, 'El pago fue rechazado')).toBeVisible({ timeout: paymentTimeout });
        await observer.bringToFront();
        await expect(seatButton(observer, seat.label, 'disponible')).toBeVisible();
      } finally {
        const deleted = dockerCompose(['exec', '-T', 'redis', 'redis-cli', 'DEL', faultKey]);
        expect(['0', '1']).toContain(deleted);
      }
    });
  } finally {
    await observerContext.close();
  }
});

test.afterAll('Invariante SQL de las reservas después de las compras', () => {
  const sql = readFileSync(resolve(root, 'load/k6/invariant.sql'), 'utf8');
  expect(queryDatabase('reservas', sql)).toBe('');
});
