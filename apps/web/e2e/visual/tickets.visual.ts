import { expect, test, type Locator, type Page } from '@playwright/test';
import type { EmailPreview, Me, Reservation, Ticket, TicketVerifyResult } from '@ticketera/contracts';
import { seedEvents } from '../../src/lib/events.fixture';

const event = { ...seedEvents[0], availability: 'available' };
const user: Me['user'] = { id: 'd630ce34-91a4-431b-9868-f627f1984e14', name: 'Puma Turquesa', type: 'guest' };
const reservation: Reservation = {
  id: '295f1909-ca74-465d-8b8a-46652df88164', eventId: event.id, status: 'CONFIRMED',
  seats: [{ seatId: 'F7', label: 'F7' }, { seatId: 'F8', label: 'F8' }],
  totalClp: event.priceClp * 2, expiresAt: '2027-01-01T00:02:00Z', secondsLeft: 0,
  statusReason: 'confirmed', paymentRejectionReason: null, refundStatus: null, confirmedAt: '2027-01-01T00:00:00Z',
};
const path = `/reservations/${reservation.id}`;
const issuedAt = '2027-01-01T00:00:00Z';
const usedAt = '2027-01-01T00:01:00Z';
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
    issuedAt, usedAt: null, demoExpired: false,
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
    issuedAt, usedAt: null, demoExpired: false,
  },
];
const expired: Ticket = {
  ...tickets[0], id: '1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bef',
  reservationId: '295f1909-ca74-465d-8b8a-46652df88165',
  seat: { seatId: 'F9', label: 'F9' }, code: 'TK-0A1B2C3F',
  qrPayload: null, qrImage: null, demoExpired: true,
};
const email: EmailPreview = {
  reservationId: reservation.id, to: 'puma@example.test',
  subject: `Tus entradas para ${event.name}`,
  text: `Hola, ${user.name}.\nTus entradas para ${event.name}, asientos F7 y F8, están listas.`,
  status: 'SENT', sentAt: issuedAt,
};
const screenshot = { animations: 'disabled', fullPage: true } as const;

async function expectNoOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
}

async function focusVisible(locator: Locator) {
  await locator.focus();
  await expect(locator).toBeFocused();
  await expect(locator).toHaveCSS('outline-style', 'solid');
  await expect(locator).toHaveCSS('outline-width', '2px');
}

async function verify(page: Page, ticket: Ticket, result: TicketVerifyResult) {
  await page.route(`**/api/tickets/${ticket.id}/verify`, async (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({ qrPayload: ticket.qrPayload });
    await route.fulfill({ json: { result, usedAt: result === 'already_used' ? usedAt : null } });
  });
  const card = page.getByRole('article').filter({ hasText: ticket.code });
  const button = card.getByRole('button', { name: 'Probar validación' });
  await button.press('Enter');
  const region = card.getByRole('status');
  await expect(region).toHaveAttribute('aria-live', 'polite');
  await expect(region).toHaveText(result === 'valid' ? 'Entrada válida' : 'Esta entrada ya se usó');
  await expect(region.locator('svg')).toBeVisible();
  await expect(region.locator('svg circle')).toHaveCount(result === 'already_used' ? 1 : 0);
  await expect(region.locator('svg path')).toHaveCount(1);
  await expect(button).toBeEnabled();
  await focusVisible(button);
}

for (const viewport of [{ width: 375, height: 812 }, { width: 1440, height: 900 }]) {
  const size = `${viewport.width}x${viewport.height}`;
  test.describe(size, () => {
    test.use({ viewport, reducedMotion: 'reduce' });

    test.beforeEach(async ({ page }) => {
      const instant = new Date(issuedAt);
      await page.clock.install({ time: instant });
      await page.clock.pauseAt(new Date(instant.getTime() + 60_000));
      await page.route('**/api/me', (route) => route.fulfill({ json: { user } }));
    });

    for (const state of ['emitiendo', 'llegaran', 'con-entradas', 'correo-fallido'] as const) {
      test(`confirmacion-${state}`, async ({ page }) => {
        const complete = state === 'con-entradas' || state === 'correo-fallido';
        await page.route(`**/api/events/${event.id}`, (route) => route.fulfill({ json: { event } }));
        await page.route(`**/api${path}`, (route) => route.fulfill({ json: { reservation } }));
        await page.route('**/api/tickets*', (route) => route.fulfill({ json: { tickets: complete ? tickets : [] } }));
        await page.route(`**/api${path}/email`, (route) => route.fulfill({
          json: { email: state === 'correo-fallido' ? { ...email, status: 'FAILED', sentAt: null } : email },
        }));

        await page.goto(path);
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { name: 'Pago aprobado' })).toBeFocused();
        await expect(main.getByRole('link', { name: 'Volver a eventos' })).toBeVisible();
        await expect(page.getByRole('link', { name: 'Mis entradas' })).toBeVisible();
        if (complete) {
          await expect(main.getByRole('button', { name: 'Probar validación' })).toHaveCount(2);
          for (const ticket of tickets) {
            const image = main.getByRole('img', { name: `QR de la entrada, asiento ${ticket.seat.label}` });
            await expect(image).toBeVisible();
            await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
            await expect(main.getByText(ticket.code)).toBeVisible();
          }
          if (state === 'correo-fallido') {
            await expect(main.getByRole('heading', { name: 'No pudimos enviarte el correo' })).toBeVisible();
          } else {
            await expect(main.getByRole('heading', { name: 'Te enviamos un correo' })).toBeVisible();
          }
          await expect(main.getByText(email.to)).toBeVisible();
          await expect(main.getByText(email.subject, { exact: true })).toBeVisible();
          if (state === 'correo-fallido') {
            await expect(main.getByText('No pudimos enviar el correo; tus entradas siguen aquí')).toBeVisible();
          } else {
            await expect(main.getByText(email.text)).toBeVisible();
          }
        } else {
          await expect(main.getByText('Emitiendo entradas')).toBeVisible();
          await expect(main.locator('[data-variant="default"]')).toHaveCount(2);
          if (state === 'llegaran') {
            await page.clock.runFor(10_000);
            await expect(main.getByText('Tus entradas llegarán en unos segundos')).toBeVisible();
          }
        }
        await expectNoOverflow(page);
        await expect(page).toHaveScreenshot(`confirmacion-${state}-${size}.png`, screenshot);
      });
    }

    for (const state of ['vacia', 'cargando', 'lista', 'error'] as const) {
      test(`mis-entradas-${state}`, async ({ page }) => {
        await page.route('**/api/tickets', (route) => {
          if (state === 'cargando') return;
          if (state === 'error') return route.fulfill({ status: 500 });
          return route.fulfill({
            json: { tickets: state === 'lista' ? [tickets[0], { ...tickets[1], usedAt }, expired] : [] },
          });
        });
        await page.goto('/tickets');
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { level: 1, name: 'Mis entradas' })).toBeVisible();
        if (state === 'vacia') {
          await expect(main.getByText('Aún no tienes entradas')).toBeVisible();
          await expect(main.getByRole('link', { name: 'Ver eventos' })).toBeVisible();
        } else if (state === 'cargando') {
          const loading = main.getByRole('status', { name: 'Cargando tus entradas' });
          await expect(loading).toHaveAttribute('aria-busy', 'true');
          await expect(loading.locator('[data-variant="default"]')).toHaveCount(2);
        } else if (state === 'lista') {
          const group = main.getByRole('region', { name: event.name });
          await expect(group.getByRole('article')).toHaveCount(3);
          await expect(group.getByRole('img')).toHaveCount(2);
          const expiredCard = group.getByRole('article').filter({ hasText: 'Asiento F9' });
          await expect(expiredCard.getByText('Demo vencida')).toBeVisible();
          await expect(expiredCard.getByRole('img')).toHaveCount(0);
          await expect(expiredCard.getByRole('button')).toHaveCount(0);
          await verify(page, tickets[1], 'already_used');
        } else {
          await expect(main.getByRole('alert')).toHaveText('No pudimos cargar tus entradas. Prueba de nuevo.');
          await expect(main.getByRole('button', { name: 'Reintentar' })).toBeVisible();
        }
        const link = page.getByRole('link', { name: 'Mis entradas' });
        await expect(link).toHaveAttribute('aria-current', 'page');
        await focusVisible(link);
        await expectNoOverflow(page);
        await expect(page).toHaveScreenshot(`mis-entradas-${state}-${size}.png`, screenshot);
      });
    }

    for (const [state, result] of [['valida', 'valid'], ['ya-usada', 'already_used']] as const) {
      test(`tarjeta-${state}`, async ({ page }) => {
        await page.route('**/api/tickets', (route) => route.fulfill({ json: { tickets: [tickets[0]] } }));
        await page.goto('/tickets');
        await expect(page.getByRole('link', { name: 'Mis entradas' })).toBeVisible();
        await verify(page, tickets[0], result);
        await expectNoOverflow(page);
        await expect(page).toHaveScreenshot(`tarjeta-${state}-${size}.png`, screenshot);
      });
    }
  });
}
