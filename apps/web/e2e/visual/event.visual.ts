import { expect, test, type Page } from '@playwright/test';
import type { Me, Reservation, SeatMapResponse } from '@ticketera/contracts';
import { seedEvents } from '../../src/lib/events.fixture';

const event = { ...seedEvents[0], availability: 'available' };
const path = `/events/${event.id}`;
const eventApi = `**/api${path}`;
const seatsApi = `${eventApi}/seats`;
const reservationsApi = '**/api/reservations**';
const user: Me['user'] = { id: 'd630ce34-91a4-431b-9868-f627f1984e14', name: 'Puma Turquesa', type: 'guest' };
const reservation: Reservation = {
  id: '295f1909-ca74-465d-8b8a-46652df88164', eventId: event.id, status: 'HELD',
  seats: [{ seatId: 'F7', label: 'F7' }, { seatId: 'F8', label: 'F8' }],
  totalClp: event.priceClp * 2, expiresAt: '2027-01-01T00:10:00Z', secondsLeft: 600,
  statusReason: null, paymentRejectionReason: null, confirmedAt: null,
  refundStatus: null,
};
const rows = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
const map: SeatMapResponse = {
  eventId: event.id,
  layout: { rows, seatsPerRow: 12, aisleAfter: 6 },
  seats: rows.flatMap((row) => Array.from({ length: 12 }, (_, index) => {
    const number = index + 1;
    const seatId = `${row}${number}`;
    const status = ['B', 'D', 'G'].includes(row) && number % 3 === 0 ? 'held'
      : ['C', 'E', 'H'].includes(row) && number % 2 === 0 ? 'sold' : 'available';
    return { seatId, label: seatId, row, number, status };
  })),
};
const states = [
  'cargando', 'sin-sesion', 'eligiendo-maximo', 'reteniendo', 'con-retencion', 'soltada',
  'vencio', 'conflicto', 'limite', 'sin-conexion', 'agotado',
  'pagando', 'pago-en-curso', 'pago-sin-conexion',
] as const;

function seat(page: Page, id: string) {
  return page.getByRole('button', { name: new RegExp(`^Asiento ${id},`) });
}

async function select(page: Page, ...seats: string[]) {
  for (const id of seats) await seat(page, id).click();
}

for (const viewport of [{ width: 375, height: 812 }, { width: 1440, height: 900 }]) {
  const size = `${viewport.width}x${viewport.height}`;
  test.describe(size, () => {
    test.use({ viewport });

    for (const state of states) {
      test(state, async ({ page }) => {
        const instant = new Date('2027-01-01T00:00:00Z');
        await page.clock.install({ time: instant });
        await page.clock.pauseAt(new Date(instant.getTime() + 60_000));

        const noSession = state === 'sin-sesion' || state === 'cargando';
        const hasHold = ['con-retencion', 'soltada', 'vencio', 'pagando', 'pago-en-curso', 'pago-sin-conexion'].includes(state);
        let active: Reservation | null = hasHold ? {
          ...reservation,
          status: state === 'pago-en-curso' ? 'PAYMENT_PENDING' : 'HELD',
          secondsLeft: state === 'vencio' ? 1 : 540,
        } : null;
        let unavailable: string[] = [];
        let failPoll = false;

        await page.route('**/api/me', (route) => noSession
          ? route.fulfill({ status: 401 }) : route.fulfill({ json: { user } }));
        await page.route(eventApi, (route) => {
          if (state === 'cargando') return;
          return route.fulfill({ json: { event: state === 'agotado' ? { ...event, availability: 'sold_out' } : event } });
        });
        await page.route(seatsApi, (route) => {
          if (failPoll) return route.abort();
          const owned = active?.seats.map(({ seatId }) => seatId) ?? [];
          return route.fulfill({ json: {
            ...map,
            seats: map.seats.map((item) => ({
              ...item,
              status: state === 'agotado' ? 'sold'
                : [...owned, ...unavailable].includes(item.seatId) ? 'held' : item.status,
            })),
          } });
        });
        await page.route(reservationsApi, (route) => {
          if (route.request().url().endsWith('/pay')) {
            if (state === 'pagando') return;
            if (state === 'pago-sin-conexion') return route.abort();
          }
          if (route.request().method() === 'DELETE') {
            active = null;
            return route.fulfill({ status: 204 });
          }
          if (route.request().method() === 'GET') {
            return active ? route.fulfill({ json: { reservation: active } }) : route.fulfill({ status: 404 });
          }
          if (state === 'reteniendo') return;
          if (state === 'conflicto') {
            unavailable = ['F7', 'F8'];
            return route.fulfill({ status: 409, json: {
              error: { code: 'seats_unavailable', message: 'Esos asientos ya no están disponibles.', seats: unavailable },
            } });
          }
          return route.fulfill({ status: 429, json: {
            error: { code: 'rate_limited', message: 'Demasiados intentos. Prueba de nuevo en 12 s.', retryAfterSeconds: 12 },
          } });
        });

        await page.goto(path);
        const plan = page.getByRole('group', { name: 'Plano de asientos' });
        const summary = page.getByRole('region', { name: 'Resumen de compra' });
        const retain = summary.getByRole('button', { name: 'Retener asientos' });
        const pay = summary.getByRole('button', { name: /^Pagar \(simulado\) · \$/ });

        if (state !== 'cargando') await expect(plan).toBeVisible();
        switch (state) {
          case 'cargando':
            await expect(page.getByRole('main')).toHaveAttribute('aria-busy', 'true');
            break;
          case 'sin-sesion':
            await select(page, 'A1');
            await expect(summary.getByRole('button', { name: 'Entrar como demo y retener' })).toBeEnabled();
            if (viewport.width === 375) {
              expect(await plan.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
              expect(await summary.evaluate((element) => element.parentElement?.getBoundingClientRect().bottom)).toBe(viewport.height);
            }
            break;
          case 'eligiendo-maximo':
            await select(page, 'A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7');
            await expect(page.getByText('Máximo 6 asientos por compra')).toBeVisible();
            await expect(seat(page, 'A7')).toHaveAttribute('aria-pressed', 'false');
            break;
          case 'reteniendo':
            await select(page, 'A1', 'A2');
            await retain.click();
            await expect(retain).toHaveAttribute('aria-busy', 'true');
            await expect(seat(page, 'A1')).toBeDisabled();
            break;
          case 'con-retencion':
            await expect(page.getByText('Retomaste tu reserva')).toBeVisible();
            await expect(seat(page, 'F7')).toHaveAccessibleName('Asiento F7, retenido por ti');
            await seat(page, 'F7').scrollIntoViewIfNeeded();
            await expect(summary.getByRole('timer')).toHaveText('09:00');
            await expect(pay).toBeEnabled();
            await expect(summary.getByText('Pago de prueba: no se cobra nada real')).toBeVisible();
            expect((await pay.boundingBox())?.height).toBeGreaterThanOrEqual(44);
            if (viewport.width === 375) {
              expect(await pay.evaluate((button) => button.getBoundingClientRect().width === button.parentElement!.clientWidth - 32)).toBe(true);
            }
            break;
          case 'pagando':
            await pay.click();
            await expect(pay).toHaveAttribute('aria-busy', 'true');
            await expect(pay).toBeDisabled();
            await expect(summary.getByRole('button', { name: 'Soltar asientos' })).toBeDisabled();
            await expect(seat(page, 'A1')).toBeDisabled();
            break;
          case 'pago-en-curso':
            await expect(page.getByText('Tienes un pago en curso')).toBeVisible();
            await expect(page.getByRole('link', { name: 'Ver estado del pago' })).toHaveAttribute('href', `/reservations/${reservation.id}`);
            await expect(summary).toHaveCount(0);
            await expect(seat(page, 'A1')).toBeDisabled();
            break;
          case 'pago-sin-conexion':
            await pay.click();
            await expect(page.getByRole('main').getByRole('alert')).toHaveText('Sin conexión.');
            await expect(page.getByRole('button', { name: 'Reintentar' })).toBeVisible();
            await expect(pay).toBeEnabled();
            await expect(summary.getByText('Pago de prueba: no se cobra nada real')).toBeInViewport({ ratio: 1 });
            break;
          case 'soltada':
            await summary.getByRole('button', { name: 'Soltar asientos' }).click();
            await expect(page.getByText('Soltaste tus asientos')).toBeVisible();
            await expect(retain).toBeDisabled();
            await expect(seat(page, 'F7')).toHaveAccessibleName('Asiento F7, disponible');
            break;
          case 'vencio':
            await expect(summary.getByRole('timer')).toHaveText('00:01');
            active = null;
            await page.clock.runFor(1_000);
            await expect(page.getByText('Tu reserva venció')).toBeVisible();
            await expect(summary.getByRole('button', { name: 'Elegir de nuevo' })).toBeVisible();
            break;
          case 'conflicto':
            await select(page, 'F6', 'F7', 'F8');
            await retain.click();
            await expect(page.getByText('Esos asientos ya no están disponibles: F7, F8')).toBeVisible();
            await expect(seat(page, 'F7')).toHaveAccessibleName('Asiento F7, retenido por otra persona');
            break;
          case 'limite':
            await select(page, 'A1');
            await retain.click();
            await expect(page.getByRole('main').getByRole('alert')).toHaveText('Demasiados intentos. Prueba de nuevo en 12 s');
            break;
          case 'sin-conexion':
            failPoll = true;
            for (let attempt = 0; attempt < 2; attempt++) {
              const failed = page.waitForEvent('requestfailed', (request) => request.url().endsWith(`${path}/seats`));
              await page.clock.runFor(2_000);
              await failed;
            }
            await expect(page.getByText('Sin conexión. Reintentando…')).toBeVisible();
            await expect(seat(page, 'A1')).toBeEnabled();
            break;
          case 'agotado':
            await expect(page.getByText('Este evento está agotado')).toBeVisible();
            await expect(seat(page, 'A1')).toBeDisabled();
            break;
        }

        if (!['con-retencion', 'pagando', 'pago-sin-conexion'].includes(state)) await expect(pay).toHaveCount(0);
        await expect(page).toHaveScreenshot(`evento-${state}-${size}.png`, { animations: 'disabled' });
      });
    }
  });
}
