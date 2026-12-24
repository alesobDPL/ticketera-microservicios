import { expect, test } from '@playwright/test';
import type { EmailPreview, Me, Reservation, Ticket } from '@ticketera/contracts';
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

        if (state === 'aprobado') {
          const tickets: Ticket[] = [
            {
              id: '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed',
              reservationId: reservation.id, event, seat: reservation.seats[0], code: 'TK-0A1B2C3D',
              qrPayload: 'TKT1.1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
              qrImage: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAJMAAACTAQAAAACinha4AAACCElEQVR42uWWvY3kMAyFaShQZjcgQG' +
                '0oU0t2A/5pYNySMrUhQA1YmQPDvKcdz+0Bm4jpnqBg5gsIPfKRNPGPk+hXs4NoYtMFeq6EFb4mTrPn/TRLxF8JC2bUaSbFJ28RsW' +
                'Vs1nlnMyGwnEFHryEiFynja3ZqdZZD6r61NbGav2ie+09OW1g9p5kpMwN817KFlZNI28Op2/HhTSdhh86HTl2wW1AlXpOE3Rqlzo' +
                'eDmjSw3STscLaEa+C8eovcdyKmDTn1IjwnEX3e18jwHFd13NWqaZGwm67emeFUa9WkdglD/sppV69euJo3CUPBe3/1WhXo8Iol7P' +
                'BwCljq2Mw+byKGirFaNURAkxkkjAOvCHnm21Pv8y5hSPx0piHAMow0FAnjarTa1qOnsaoRsHImOJRc5kgD0yJhN4aBhsVQNAu/Dx' +
                'LGgXqdb0pI/+ieedDISuQX4gU0x7VwZgm7HQ0B1obXruWkQcJgUo6p9+rwKMJnvjSymJZIdd7HvAfFEnZ4u+r80oiUGWNbxq7RoU' +
                'Vqb2FjDCLmMAmgAyIw9Z+ebmZIfN5iGr0hevu0leGU2pfYkHDr313RxOqewez86q3PbmxlCDZ6bGP78kiekTHsc8KeIXI00uOXdo' +
                'a3YCtOMeP3ImRLVHvEILlmes/OZsaw9jV7fMKoLViWsJq/E6357pLHL43s//oW/QMHvRCV9shzyQAAAABJRU5ErkJggg==',
              issuedAt: '2027-01-01T00:00:00Z', usedAt: null, demoExpired: false,
            },
            {
              id: '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bee',
              reservationId: reservation.id, event, seat: reservation.seats[1], code: 'TK-0A1B2C3E',
              qrPayload: 'TKT1.1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bee.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
              qrImage: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAJMAAACTAQAAAACinha4AAACA0lEQVR42uWWva2nMBDEFzlwhhuwRB' +
                'vO3BI0wEcDf1py5jYsuQHIHCD2xjze3ZMu8aZ3lgP4BRY7np2F+K+V6J9mB9HEtgv0bgk7+Zo4zZ73YpeIVwkLdtRpJsWFt4izZW' +
                'zWeWc74WA5Qx2kUUQ+pYyv2efDDRxS96e2Jlb1i/bdPzRtYc+yI2VmgB932cDOQkTD6tTt+PC2k7BDo/SrC8MWFB4mCbt11f5wVT' +
                'nDwyZhUO4gvOXVD9C+EzGqJu0pdSERvd/XyjyvLm9huKtV0yJhN13krClqrTWpXcIOl/cyrF59sDVvEsbB9v7qtTpRh1csYYeHU8' +
                'BSxxaG3SSMC/pDrRpFoCZrRCzwiiNLvj31Pu8Sdjg7lWQCLMOQ4ZQwjhnWNmgRT2OtRsDOkhAhs8scyTAtEnY7CACL4dIG+N1IGM' +
                'OkOt+UIP/o3jxoZGfkj05TQHNcC2eWsNuRCYgQeO1aChkJOws+v6p++DSV73xpZPHRD3kf8x4US1jNA58/GidlRmyLmK992T+9hY' +
                'lhZGz4+NTXIhQSdBcxQnDmLabRW6LXu40M66x9iQmJJvs9K5pYnTPhMk9vfc/GVobDRo9pjGognpUxzPPHNeRopNcv7WwKdgn4kI' +
                'znRciWqPAHgRSc6Ss7mxnD2hfubfYKqc8SVvUraE10CQbF65dG9n/9i/4CyykMBpbYpl0AAAAASUVORK5CYII=',
              issuedAt: '2027-01-01T00:00:00Z', usedAt: null, demoExpired: false,
            },
          ];
          const email: EmailPreview = {
            reservationId: reservation.id, to: 'puma@example.test',
            subject: `Tus entradas para ${event.name}`,
            text: `Hola, ${user.name}.\nTus entradas para ${event.name}, asientos F7 y F8, están listas.`,
            status: 'SENT', sentAt: '2027-01-01T00:00:00Z',
          };
          await page.route('**/api/tickets*', (route) => route.fulfill({ json: { tickets } }));
          await page.route(`**/api/reservations/${reservation.id}/email`, (route) => route.fulfill({ json: { email } }));
        }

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
            if (state === 'aprobado') {
              await expect(main.getByRole('button', { name: 'Probar validación' })).toHaveCount(2);
              await expect(main.getByRole('heading', { name: 'Te enviamos un correo' })).toBeVisible();
              await expect(main.getByText('puma@example.test')).toBeVisible();
            }
          }
        }

        const action = main.getByRole('link');
        if (await action.count()) {
          expect((await action.boundingBox())?.height).toBeGreaterThanOrEqual(44);
          if (viewport.width === 375) {
            expect(await action.evaluate((element) => getComputedStyle(element).position)).toBe(state === 'aprobado' ? 'static' : 'fixed');
            await expect(action).toBeInViewport({ ratio: 1 });
          }
        }
        await expect(page).toHaveScreenshot(`pago-${state}-${size}.png`, {
          animations: 'disabled', fullPage: state === 'aprobado',
        });
      });
    }
  });
}
