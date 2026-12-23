import { expect, test } from '@playwright/test';
import type { Me, Reservation } from '@ticketera/contracts';
import { seedEvents } from '../../src/lib/events.fixture';

const event = { ...seedEvents[0], availability: 'available' };
const user: Me['user'] = { id: 'd630ce34-91a4-431b-9868-f627f1984e14', name: 'Puma Turquesa', type: 'guest' };
const reservation: Reservation = {
  id: '295f1909-ca74-465d-8b8a-46652df88164', eventId: event.id, status: 'PAYMENT_PENDING',
  seats: [{ seatId: 'F7', label: 'F7' }, { seatId: 'F8', label: 'F8' }],
  totalClp: event.priceClp * 2, expiresAt: '2027-01-01T00:02:00Z', secondsLeft: 120,
  statusReason: null, paymentRejectionReason: null, confirmedAt: null,
  refundStatus: null,
};
const path = `/reservations/${reservation.id}`;
const states = [
  'cargando', 'procesando', 'tardando', 'aprobado', 'rechazado', 'vencido',
  'vencido-reembolsando', 'vencido-reembolsado', 'inactiva', 'no-encontrada', 'sin-conexion',
] as const;
const finals = {
  aprobado: { status: 'CONFIRMED', statusReason: 'confirmed', refundStatus: null, title: 'Pago aprobado', action: 'Volver a eventos' },
  rechazado: { status: 'CANCELLED', statusReason: 'payment_rejected', refundStatus: null, title: 'El pago fue rechazado', action: 'Volver al plano' },
  vencido: { status: 'EXPIRED', statusReason: 'payment_expired', refundStatus: null, title: 'Se acabó el plazo de pago', action: 'Volver al plano' },
  'vencido-reembolsando': { status: 'EXPIRED', statusReason: 'payment_expired', refundStatus: 'requested', title: 'Se acabó el plazo de pago', action: 'Volver al plano' },
  'vencido-reembolsado': { status: 'EXPIRED', statusReason: 'payment_expired', refundStatus: 'done', title: 'Venció; el cobro fue reembolsado', action: 'Volver al plano' },
  inactiva: { status: 'CANCELLED', statusReason: 'released', refundStatus: null, title: 'Esta reserva ya no está activa', action: 'Volver al plano' },
} as const;

for (const viewport of [{ width: 375, height: 812 }, { width: 1440, height: 900 }]) {
  const size = `${viewport.width}x${viewport.height}`;
  test.describe(size, () => {
    test.use({ viewport, reducedMotion: 'reduce' });

    for (const state of states) {
      test(state, async ({ page }) => {
        const instant = new Date('2027-01-01T00:00:00Z');
        await page.clock.install({ time: instant });
        await page.clock.pauseAt(new Date(instant.getTime() + 60_000));
        let current = reservation;
        let failPoll = false;

        await page.route('**/api/me', (route) => route.fulfill({ json: { user } }));
        await page.route(`**/api/events/${event.id}`, (route) => route.fulfill({ json: { event } }));
        await page.route(`**/api${path}`, (route) => {
          if (state === 'cargando') return;
          if (state === 'no-encontrada') return route.fulfill({ status: 404 });
          if (failPoll) return route.abort();
          return route.fulfill({ json: { reservation: current } });
        });

        await page.goto(path);
        const main = page.getByRole('main');
        const processing = main.getByRole('heading', { name: 'Procesando pago' });
        if (state === 'cargando') {
          await expect(main).toHaveAttribute('aria-busy', 'true');
        } else if (state === 'no-encontrada') {
          await expect(main.getByRole('heading', { name: 'No encontramos esta compra' })).toBeFocused();
          await expect(main.getByRole('link', { name: 'Volver a eventos' })).toBeVisible();
        } else {
          await expect(processing).toBeVisible();
          await expect(main.getByText('Esto suele tardar unos segundos. No cierres ni pagues de nuevo.')).toBeVisible();
          await expect(main.locator('svg').filter({ visible: true })).toHaveCount(1);
          if (state === 'tardando') {
            await page.clock.runFor(10_000);
            await expect(main.getByText('Está tardando más de lo normal. Seguimos intentando.')).toBeVisible();
          } else if (state === 'sin-conexion') {
            failPoll = true;
            for (let attempt = 0; attempt < 2; attempt++) {
              const failed = page.waitForEvent('requestfailed', (request) => request.url().endsWith(`/api${path}`));
              await page.clock.runFor(1_000);
              await failed;
            }
            await expect(main.getByRole('alert')).toHaveText('Sin conexión. Reintentando…');
            await expect(processing).toBeVisible();
          } else if (state !== 'procesando') {
            const { status, statusReason, refundStatus, title, action } = finals[state];
            current = { ...reservation, status, statusReason, refundStatus };
            await page.clock.runFor(1_000);
            await expect(main.getByRole('heading', { name: title })).toBeFocused();
            await expect(main.getByRole('link', { name: action })).toBeVisible();
          }
        }

        const action = main.getByRole('link');
        if (await action.count()) {
          expect((await action.boundingBox())?.height).toBeGreaterThanOrEqual(44);
          if (viewport.width === 375) {
            expect(await action.evaluate((element) => getComputedStyle(element).position)).toBe('fixed');
            await expect(action).toBeInViewport({ ratio: 1 });
          }
        }
        await expect(page).toHaveScreenshot(`pago-${state}-${size}.png`, { animations: 'disabled' });
      });
    }
  });
}
