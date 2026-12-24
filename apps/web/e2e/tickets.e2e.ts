import { expect, test, type Page } from '@playwright/test';
import type {
  ApiError, EmailPreviewResponse, Me, ReservationResponse, SeatMapResponse, TicketListResponse,
} from '@ticketera/contracts';
import { seedEvents } from '../src/lib/events.fixture';

const reservationsPath = '/api/reservations';
const ticketsPath = '/api/tickets';
const paymentTimeout = 90_000;

function waitForResponse(page: Page, method: string, path: string) {
  return page.waitForResponse((response) =>
    response.request().method() === method && new URL(response.url()).pathname === path,
  );
}

async function loginGuest(page: Page, eventId: string) {
  const eventPath = `/events/${eventId}`;
  await page.goto(`/login?next=${encodeURIComponent(eventPath)}`);
  const [response] = await Promise.all([
    waitForResponse(page, 'POST', '/api/auth/guest'),
    page.waitForURL(eventPath),
    page.getByRole('button', { name: 'Entrar como demo', exact: true }).click(),
  ]);
  expect(response.status()).toBe(201);
  const { user }: Me = await response.json();
  expect(user.type).toBe('guest');
  return user;
}

async function holdSeats(page: Page, eventId: string) {
  const seatMap = await page.request.get(`/api/events/${eventId}/seats`);
  await expect(seatMap).toBeOK();
  const { seats }: SeatMapResponse = await seatMap.json();
  const selected = seats.filter(({ status }) => status === 'available').slice(0, 2);
  expect(selected, 'Asientos disponibles para comprar dos entradas').toHaveLength(2);

  for (const seat of selected) {
    await page.getByRole('button', { name: `Asiento ${seat.label}, disponible`, exact: true }).click();
  }
  const [response] = await Promise.all([
    waitForResponse(page, 'POST', reservationsPath),
    page.getByRole('button', { name: 'Retener asientos', exact: true }).click(),
  ]);
  expect(response.status()).toBe(201);
  const { reservation }: ReservationResponse = await response.json();
  expect(reservation.status).toBe('HELD');
  expect(reservation.seats).toEqual(selected.map(({ seatId, label }) => ({ seatId, label })));
  await expect(page.getByRole('button', { name: 'Soltar asientos', exact: true })).toBeVisible();
  return reservation;
}

async function pay(page: Page, id: string) {
  const [response] = await Promise.all([
    waitForResponse(page, 'POST', `${reservationsPath}/${id}/pay`),
    page.waitForURL(`/reservations/${id}`),
    page.getByRole('button', { name: /^Pagar \(simulado\) · / }).click(),
  ]);
  expect(response.status()).toBe(202);
  const { reservation }: ReservationResponse = await response.json();
  expect(reservation.id).toBe(id);
  expect(reservation.status).toBe('PAYMENT_PENDING');
  await expect(page.getByRole('heading', { name: 'Pago aprobado', exact: true }))
    .toBeVisible({ timeout: paymentTimeout });
}

async function openTickets(page: Page) {
  await Promise.all([
    page.waitForURL('/tickets'),
    page.getByRole('navigation', { name: 'Principal' })
      .getByRole('link', { name: 'Mis entradas', exact: true }).click(),
  ]);
  await expect(page.getByRole('heading', { name: 'Mis entradas', exact: true })).toBeVisible();
}

test('emite y valida dos entradas, muestra el correo y aísla a los invitados', async ({ page: buyer, browser, baseURL }) => {
  test.setTimeout(240_000);
  // Usa otro evento para no competir por los asientos de Gala de reservation.e2e.ts y payment.e2e.ts.
  const event = seedEvents.find(({ name }) => name === 'Festival Rock del Sur');
  if (!event) throw new Error('Falta Festival Rock del Sur en el catálogo de prueba.');
  const buyerUser = await loginGuest(buyer, event.id);
  const confirmationCards = buyer.getByRole('article').getByRole('article');

  const firstTicket = await test.step('Compra dos asientos y ve los QR y la vista previa del correo', async () => {
    const reservation = await holdSeats(buyer, event.id);
    await pay(buyer, reservation.id);
    await expect(buyer.getByRole('heading', { name: 'Te enviamos un correo', exact: true }))
      .toBeVisible({ timeout: paymentTimeout });

    await expect(confirmationCards).toHaveCount(2);
    await expect(confirmationCards.getByRole('img', { name: /^QR de la entrada, asiento / })).toHaveCount(2);
    for (const seat of reservation.seats) {
      await expect(confirmationCards.getByRole('img', { name: `QR de la entrada, asiento ${seat.label}`, exact: true }))
        .toBeVisible();
    }

    const subject = `Tus entradas para ${event.name}`;
    await expect(buyer.getByText(subject, { exact: true })).toBeVisible({ timeout: 35_000 });
    const emailResponse = await buyer.request.get(`${reservationsPath}/${reservation.id}/email`);
    await expect(emailResponse).toBeOK();
    const { email }: EmailPreviewResponse = await emailResponse.json();
    expect(email.subject).toBe(subject);

    const response = await buyer.request.get(ticketsPath, { params: { reservationId: reservation.id } });
    await expect(response).toBeOK();
    const { tickets }: TicketListResponse = await response.json();
    expect(tickets).toHaveLength(2);
    const firstCode = await confirmationCards.first().getByText(/^TK-[0-9A-F]{8}$/).innerText();
    const first = tickets.find(({ code }) => code === firstCode);
    if (!first) throw new Error('No se encontró la primera entrada de la confirmación en la API.');
    return first;
  });

  await test.step('Valida la primera entrada y rechaza su segundo uso', async () => {
    const firstCard = confirmationCards.first();
    const verify = firstCard.getByRole('button', { name: 'Probar validación', exact: true });
    const result = firstCard.getByRole('status');
    await verify.click();
    await expect(result).toHaveText('Entrada válida');
    await verify.click();
    await expect(result).toHaveText('Esta entrada ya se usó');
  });

  await test.step('Mis entradas agrupa las dos entradas y conserva el uso de la primera', async () => {
    await openTickets(buyer);
    const group = buyer.getByRole('region', { name: event.name, exact: true });
    await expect(group.getByRole('article')).toHaveCount(2);
    await expect(buyer.getByRole('article')).toHaveCount(2);

    const response = await buyer.request.get(ticketsPath);
    await expect(response).toBeOK();
    const { tickets }: TicketListResponse = await response.json();
    expect(tickets).toHaveLength(2);
    for (const ticket of tickets) {
      await expect(group.getByText(ticket.code, { exact: true })).toBeVisible();
    }
    expect(tickets.find(({ id }) => id === firstTicket.id)?.usedAt).toEqual(expect.any(String));
    expect(tickets.find(({ id }) => id !== firstTicket.id)?.usedAt).toBeNull();

    // TicketCard anuncia el estado de uso al validar; la consulta anterior comprueba que ya estaba persistido.
    const firstCard = group.getByRole('article').filter({ hasText: firstTicket.code });
    await firstCard.getByRole('button', { name: 'Probar validación', exact: true }).click();
    await expect(firstCard.getByRole('status')).toHaveText('Esta entrada ya se usó');
  });

  await test.step('Otro invitado no ve ni puede consultar la entrada del comprador', async () => {
    const observerContext = await browser.newContext({ baseURL });
    try {
      const observer = await observerContext.newPage();
      const observerUser = await loginGuest(observer, event.id);
      expect(observerUser.id).not.toBe(buyerUser.id);
      await openTickets(observer);
      await expect(observer.getByText('Aún no tienes entradas', { exact: true })).toBeVisible();
      await expect(observer.getByRole('article')).toHaveCount(0);

      const response = await observer.request.get(`${ticketsPath}/${firstTicket.id}`);
      expect(response.status()).toBe(404);
      const { error }: ApiError = await response.json();
      expect(error.code).toBe('ticket_not_found');
    } finally {
      await observerContext.close();
    }
  });
});
