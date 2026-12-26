import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test as base, type Page } from '@playwright/test';
import type {
  DemoFaultState, DemoServiceStatus, DemoStreamEvent, DemoTrace, EmailPreview, Me, Reservation,
  SeatMapResponse, Ticket,
} from '@ticketera/contracts';
import { seedEvents } from '../../src/lib/events.fixture';

const event = { ...seedEvents[0], availability: 'available' };
const user: Me['user'] = { id: 'd630ce34-91a4-431b-9868-f627f1984e14', name: 'Puma Turquesa', type: 'guest' };
const seats = [{ seatId: 'F7', label: 'F7' }, { seatId: 'F8', label: 'F8' }];
const held: Reservation = {
  id: '295f1909-ca74-465d-8b8a-46652df88164', eventId: event.id, status: 'HELD', seats,
  totalClp: event.priceClp * 2, expiresAt: '2027-01-01T00:10:00Z', secondsLeft: 540,
  statusReason: null, paymentRejectionReason: null, confirmedAt: null, refundStatus: null,
};
const pending: Reservation = { ...held, status: 'PAYMENT_PENDING', secondsLeft: 96 };
const confirmed: Reservation = {
  ...held, status: 'CONFIRMED', statusReason: 'confirmed', secondsLeft: 0, confirmedAt: '2027-01-01T00:00:05Z',
};
const rejected: Reservation = {
  ...held, status: 'CANCELLED', statusReason: 'payment_rejected', paymentRejectionReason: 'circuit_open',
  secondsLeft: 0,
};
const demoExpired: Reservation = { ...confirmed, status: 'DEMO_EXPIRED' };
const eventPath = `/events/${event.id}`;
const paymentPath = `/reservations/${held.id}`;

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

const qrImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAJMAAACTAQAAAACinha4AAACCElEQVR42uWWvY3kMAyFaShQZjcgQG' +
  '0oU0t2A/5pYNySMrUhQA1YmQPDvKcdz+0Bm4jpnqBg5gsIPfKRNPGPk+hXs4NoYtMFeq6EFb4mTrPn/TRLxF8JC2bUaSbFJ28RsW' +
  'Vs1nlnMyGwnEFHryEiFynja3ZqdZZD6r61NbGav2ie+09OW1g9p5kpMwN817KFlZNI28Op2/HhTSdhh86HTl2wW1AlXpOE3Rqlzo' +
  'eDmjSw3STscLaEa+C8eovcdyKmDTn1IjwnEX3e18jwHFd13NWqaZGwm67emeFUa9WkdglD/sppV69euJo3CUPBe3/1WhXo8Iol7P' +
  'BwCljq2Mw+byKGirFaNURAkxkkjAOvCHnm21Pv8y5hSPx0piHAMow0FAnjarTa1qOnsaoRsHImOJRc5kgD0yJhN4aBhsVQNAu/Dx' +
  'LGgXqdb0pI/+ieedDISuQX4gU0x7VwZgm7HQ0B1obXruWkQcJgUo6p9+rwKMJnvjSymJZIdd7HvAfFEnZ4u+r80oiUGWNbxq7RoU' +
  'Vqb2FjDCLmMAmgAyIw9Z+ebmZIfN5iGr0hevu0leGU2pfYkHDr313RxOqewez86q3PbmxlCDZ6bGP78kiekTHsc8KeIXI00uOXdo' +
  'a3YCtOMeP3ImRLVHvEILlmes/OZsaw9jV7fMKoLViWsJq/E6357pLHL43s//oW/QMHvRCV9shzyQAAAABJRU5ErkJggg==';
const tickets: Ticket[] = seats.map((seat, index) => {
  const id = `1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4be${index}`;
  return {
    id, reservationId: confirmed.id, event, seat, code: `TK-0A1B2C3${index}`,
    qrPayload: `TKT1.${id}.${'a'.repeat(43)}`, qrImage,
    issuedAt: '2027-01-01T00:00:06Z', usedAt: null, demoExpired: false,
  };
});
const email: EmailPreview = {
  reservationId: confirmed.id, to: 'puma@example.test',
  subject: `Tus entradas para ${event.name}`,
  text: `Hola, ${user.name}.\nTus entradas para ${event.name}, asientos F7 y F8, están listas.`,
  status: 'SENT', sentAt: '2027-01-01T00:00:07Z',
};

const pagosA = 'a1b2c3d4-1111-4c1a-9a11-000000000001';
const pagosB = 'e5f6a7b8-2222-4c1a-9a11-000000000002';

function service(
  name: DemoServiceStatus['service'], overrides: Partial<DemoServiceStatus> = {},
): DemoServiceStatus {
  return {
    service: name, instanceId: `${name}-1`, health: 'up',
    breaker: null, queueDepth: null, ...overrides,
  };
}

const onePagos = [service('pagos', { instanceId: pagosA, breaker: 'closed' })];

function stateEvent(
  { pagos = onePagos, emitterDown = false, queueDepth = 0 } = {},
): DemoStreamEvent {
  return {
    type: 'state',
    state: {
      services: [
        service('gateway'), service('eventos'), service('reservas'), ...pagos,
        service('entradas-avisos', emitterDown ? { health: 'down' } : {}), service('pasarela-simulada'),
      ],
      rabbitmq: { health: 'up', queueDepth },
    },
  };
}

type TraceRow = [DemoTrace['service'], DemoTrace['step'], DemoTrace['status'], string];

function traceEvents(entries: TraceRow[]): DemoStreamEvent[] {
  return entries.map(([name, step, status, detail], index) => {
    const serial = String(index + 1).padStart(12, '0');
    return {
      type: 'trace',
      trace: {
        kind: 'trace', id: `7c9e6679-7425-40de-944b-${serial}`,
        correlationId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301', userId: user.id, reservationId: held.id,
        service: name, step, status, detail,
        occurredAt: `2027-01-01T00:00:${String(index + 1).padStart(2, '0')}Z`,
      },
    };
  });
}

const holdTraces: TraceRow[] = [['reservas', 'reservas', 'started', 'Asientos F7, F8 retenidos']];
const startedTraces: TraceRow[] = [
  ...holdTraces,
  ['reservas', 'reservas', 'ok', 'Saga iniciada: payments.charge al outbox'],
  ['pagos', 'pagos', 'started', 'Cobro iniciado'],
];
const paidTraces: TraceRow[] = [
  ...startedTraces,
  ['pagos', 'pagos', 'ok', 'Intento 1 de 4: aprobado'],
  ['reservas', 'reservas', 'ok', 'Pago aprobado: asientos vendidos'],
];

const retryStep = 'Intento 2 de 4: la pasarela respondió 500. Reintento en 2,2 s';

type Scenario = {
  name: string;
  path: string;
  reservation: Reservation | null;
  /** `null`: el stream se corta antes de abrirse. */
  events: DemoStreamEvent[] | null;
  tickets?: Ticket[];
};

const fault = (mode: DemoFaultState['mode'], secondsLeft: number): DemoStreamEvent => ({
  type: 'fault', fault: { mode, secondsLeft },
});

const scenarios: Scenario[] = [
  { name: 'consola-vacia', path: eventPath, reservation: null, events: [stateEvent(), fault('none', 0)] },
  { name: 'consola-desconectada', path: eventPath, reservation: held, events: null },
  {
    name: 'consola-saga-ok', path: paymentPath, reservation: confirmed, tickets,
    events: [
      stateEvent(), fault('none', 0),
      ...traceEvents([
        ...paidTraces,
        ['entradas-avisos', 'entradas', 'ok', '2 entradas emitidas'],
        ['entradas-avisos', 'avisos', 'started', 'Correo en cola'],
        ['entradas-avisos', 'avisos', 'ok', 'Correo enviado'],
      ]),
    ],
  },
  {
    name: 'consola-reintentando', path: paymentPath, reservation: pending,
    events: [
      stateEvent(), fault('fail', 87),
      ...traceEvents([
        ...startedTraces,
        ['pagos', 'pagos', 'retry', 'Intento 1 de 4: la pasarela respondió 500. Reintento en 1,1 s'],
        ['pagos', 'pagos', 'retry', retryStep],
      ]),
    ],
  },
  {
    name: 'consola-circuito-abierto', path: paymentPath, reservation: rejected,
    events: [
      stateEvent({
        pagos: [
          service('pagos', { instanceId: pagosA, breaker: 'open' }),
          service('pagos', { instanceId: pagosB, breaker: 'closed' }),
        ],
      }),
      fault('fail', 64),
      ...traceEvents([
        ...startedTraces,
        ['pagos', 'pagos', 'failed', 'Circuito abierto: no se llamó a la pasarela'],
        ['reservas', 'reservas', 'failed', 'Compensación: pago rechazado (circuit_open), asientos liberados'],
      ]),
    ],
  },
  {
    name: 'consola-servicio-caido', path: paymentPath, reservation: confirmed, tickets: [],
    events: [
      stateEvent({ emitterDown: true, queueDepth: 1 }), fault('none', 0), ...traceEvents(paidTraces),
    ],
  },
];

/**
 * `route.fulfill` cierra la respuesta y la consola quedaría "desconectada". Para que el stream siga
 * abierto, la ruta se desvía a un servidor local que escribe los eventos y no termina la respuesta.
 */
const test = base.extend<{ openStream: (events: DemoStreamEvent[] | null) => Promise<void> }>({
  openStream: async ({ page }, use) => {
    let body = '';
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform' });
      response.write(body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/demo/stream`;

    await use(async (events) => {
      body = (events ?? []).map((item) => `data: ${JSON.stringify(item)}\n\n`).join('');
      await page.route('**/api/demo/stream', (route) => events ? route.continue({ url }) : route.abort());
    });

    server.closeAllConnections();
    server.close();
  },
});

async function prepare(page: Page, reservation: Reservation | null, ownTickets: Ticket[] = []) {
  const instant = new Date('2027-01-01T00:00:00Z');
  await page.clock.install({ time: instant });
  await page.clock.pauseAt(new Date(instant.getTime() + 60_000));
  await page.route('**/api/me', (route) => route.fulfill({ json: { user } }));
  await page.route(`**/api/events/${event.id}`, (route) => route.fulfill({ json: { event } }));
  await page.route(`**/api/events/${event.id}/seats`, (route) => route.fulfill({ json: {
    ...map,
    seats: map.seats.map((item) => (
      reservation?.status === 'HELD' && seats.some(({ seatId }) => seatId === item.seatId)
        ? { ...item, status: 'held' } : item
    )),
  } }));
  // El plano pregunta por la retención activa; la pantalla "Pago", por la reserva de la URL.
  await page.route('**/api/reservations**', (route) => reservation
    ? route.fulfill({ json: { reservation } }) : route.fulfill({ status: 404 }));
  await page.route('**/api/tickets*', (route) => route.fulfill({ json: { tickets: ownTickets } }));
  await page.route(`**/api${paymentPath}/email`, (route) => ownTickets.length
    ? route.fulfill({ json: { email } }) : route.fulfill({ status: 404 }));
}

async function enableDemoMode(page: Page) {
  await page.addInitScript(() => window.localStorage.setItem('ticketera.demo', 'true'));
}

async function expectNoOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  );
}

async function expectBuyerReady(page: Page, { path, reservation, tickets: ownTickets }: Scenario) {
  const main = page.getByRole('main');
  if (path === eventPath) {
    await expect(page.getByRole('group', { name: 'Plano de asientos' })).toBeVisible();
    if (reservation) await expect(page.getByText('Retomaste tu reserva')).toBeAttached();
    return;
  }
  const title = reservation!.status === 'PAYMENT_PENDING' ? 'Procesando pago'
    : reservation!.status === 'CANCELLED' ? 'El pago fue rechazado' : 'Pago aprobado';
  await expect(main.getByRole('heading', { name: title, includeHidden: true })).toBeAttached();
  if (ownTickets?.length) {
    await expect(main.getByRole('button', { name: 'Probar validación', includeHidden: true })).toHaveCount(2);
    await expect(main.getByText(email.to)).toBeAttached();
  } else if (ownTickets) {
    await expect(main.getByText('Emitiendo entradas')).toBeAttached();
  }
}

async function expectConsole(page: Page, { name, events }: Scenario) {
  const demo = page.getByRole('region', { name: 'Consola demo' });
  const services = demo.getByRole('list', { name: 'Servicios' });
  if (!events) {
    await expect(demo.getByRole('status').filter({ hasText: 'Consola desconectada, reintentando' })).toBeVisible();
    await expect(services).toHaveCount(0);
    return;
  }
  await expect(services).toBeVisible();
  await expect(demo.getByRole('status').first()).toBeEmpty();
  const log = demo.getByRole('log', { name: 'Log en vivo' });
  const traceCount = events.filter(({ type }) => type === 'trace').length;
  await expect(log.getByRole('listitem')).toHaveCount(traceCount);
  if (traceCount) {
    // Sin tolerancia: con el anclaje de scroll, el navegador quitaba a veces 1 px al final y la captura variaba.
    await expect.poll(() => log.evaluate((element) => (
      element.scrollHeight - element.clientHeight - element.scrollTop
    ))).toBe(0);
  }

  if (name === 'consola-vacia') {
    await expect(demo.getByText('Haz una compra para ver la saga')).toBeVisible();
  } else if (name === 'consola-saga-ok') {
    await expect(demo.getByRole('list', { name: 'Saga' }).locator('[data-status="ok"]')).toHaveCount(4);
  } else if (name === 'consola-reintentando') {
    await expect(demo.getByRole('button', { name: 'Hacer fallar pagos' })).toHaveAttribute('aria-pressed', 'true');
    await expect(demo.getByText('Activa · 1:27')).toBeVisible();
    await expect(demo.getByRole('button', { name: 'Vencer reserva ya' })).toBeEnabled();
  } else if (name === 'consola-circuito-abierto') {
    await expect(demo.getByText('Circuito abierto', { exact: true })).toBeVisible();
    await expect(demo.getByText('Circuito cerrado', { exact: true })).toBeVisible();
    await expect(demo.getByText('Activa · 1:04')).toBeVisible();
  } else if (name === 'consola-servicio-caido') {
    await expect(services.getByRole('listitem').filter({ hasText: 'entradas-avisos' })).toContainText('Caído');
    await expect(services.getByRole('listitem').filter({ hasText: 'rabbitmq' })).toContainText('1 en cola');
  }
}

/** La consola no se desborda a lo ancho (la hoja modal no cuenta para el ancho de la página). */
async function expectNoConsoleOverflow(page: Page) {
  expect(await page.getByRole('region', { name: 'Consola demo' }).evaluate((region) => (
    [region, region.closest('dialog')!].every((element) => element.scrollWidth <= element.clientWidth)
  ))).toBe(true);
}

for (const viewport of [{ width: 375, height: 812 }, { width: 768, height: 1024 }, { width: 1440, height: 900 }]) {
  const size = `${viewport.width}x${viewport.height}`;
  test.describe(size, () => {
    test.use({ viewport, reducedMotion: 'reduce' });

    for (const scenario of scenarios) {
      test(scenario.name, async ({ page, openStream }) => {
        await prepare(page, scenario.reservation, scenario.tickets);
        await openStream(scenario.events);
        await enableDemoMode(page);
        await page.goto(scenario.path);
        await expectBuyerReady(page, scenario);

        const toggle = page.getByRole('button', { name: 'Detrás de escena' });
        if (viewport.width === 1440) await expect(toggle).toHaveCount(0);
        else await toggle.click();
        await expectConsole(page, scenario);
        await expectNoOverflow(page);
        // Sin consola, la compra sigue funcionando (spec 11.4).
        if (!scenario.events) {
          await expect(page.getByRole('button', { name: /^Pagar \(simulado\)/, includeHidden: true })).toBeEnabled();
        }
        await expectNoConsoleOverflow(page);
        await expect(page).toHaveScreenshot(`${scenario.name}-${size}.png`, { animations: 'disabled' });

        // Las acciones van al final de la consola: si no caben, una segunda captura las muestra.
        const last = page.getByRole('region', { name: 'Consola demo' }).getByRole('button', { name: 'Vencer reserva ya' });
        const fits = await last.evaluate((element) => {
          const bounds = element.closest('section')!.getBoundingClientRect();
          const scroller = element.closest('dialog')!;
          const parent = scroller.parentElement!;
          return bounds.bottom <= window.innerHeight
            && scroller.scrollHeight <= scroller.clientHeight
            && parent.scrollHeight <= parent.clientHeight;
        });
        if (!fits) {
          await last.evaluate((element) => element.closest('section')!.scrollIntoView({ block: 'end' }));
          await expect(last).toBeInViewport({ ratio: 1 });
          await expectNoOverflow(page);
          await expect(page).toHaveScreenshot(`${scenario.name}-${size}-final.png`, { animations: 'disabled' });
        }
      });
    }
  });
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
  const size = `${viewport.width}x${viewport.height}`;
  test.describe(size, () => {
    test.use({ viewport, reducedMotion: 'reduce' });

    test('plano con retención y modo demo', async ({ page, openStream }) => {
      await prepare(page, held);
      await openStream([stateEvent(), fault('none', 0), ...traceEvents(holdTraces)]);
      await enableDemoMode(page);
      await page.goto(eventPath);

      const plan = page.getByRole('group', { name: 'Plano de asientos' });
      await expect(page.getByText('Retomaste tu reserva')).toBeVisible();
      await expect(page.getByRole('button', { name: /^Asiento F7,/ })).toHaveAccessibleName('Asiento F7, retenido por ti');
      await expect(page.getByRole('switch', { name: 'Modo demo' })).toBeChecked();
      const toggle = page.getByRole('button', { name: 'Detrás de escena' });
      if (viewport.width === 1280) {
        await expect(toggle).toHaveCount(0);
        const demo = page.getByRole('region', { name: 'Consola demo' });
        await expect(demo.getByRole('list', { name: 'Servicios' })).toBeVisible();
        await expect(demo.getByRole('log', { name: 'Log en vivo' }).getByRole('listitem')).toHaveCount(1);
        await expectNoConsoleOverflow(page);
      } else {
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(page.getByRole('region', { name: 'Consola demo' })).toHaveCount(0);
      }

      // CA15.1: la página no se desborda; si el plano no cabe, se desplaza dentro de su contenedor.
      await expectNoOverflow(page);
      const box = (await plan.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width === 1280 ? 540 : viewport.width);
      expect(await plan.evaluate((element) => (
        element.scrollWidth <= element.clientWidth || getComputedStyle(element).overflowX === 'auto'
      ))).toBe(true);
      await expect(page).toHaveScreenshot(`plano-retencion-demo-${size}.png`, { animations: 'disabled' });
      // Ni el panel ni la consola tapan el botón de pago al desplazar la página.
      await page.getByRole('button', { name: /^Pagar \(simulado\)/ }).click({ trial: true });
    });
  });
}

/** La columna de la consola, dentro de la ventana, y la línea divisoria hasta su borde inferior. */
async function expectColumnInWindow(page: Page) {
  const column = await page.getByRole('region', { name: 'Consola demo' }).evaluate((region) => {
    const { top, bottom, left } = region.closest('dialog')!.parentElement!.getBoundingClientRect();
    return { top, bottom, left };
  });
  const { height } = page.viewportSize()!;
  expect(column.top).toBeGreaterThanOrEqual(0);
  expect(column.bottom).toBeLessThanOrEqual(height);

  // La línea se comprueba por su color (--border) en la última fila de píxeles de la ventana.
  const png = await page.screenshot({ clip: { x: column.left, y: height - 1, width: 1, height: 1 } });
  const color = await page.evaluate(async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    const context = document.createElement('canvas').getContext('2d')!;
    context.drawImage(image, 0, 0);
    return Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3));
  }, png.toString('base64'));
  expect(color).toEqual([0x33, 0x41, 0x55]);
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 1440, height: 900 }]) {
  test.describe(`columna ${viewport.width}x${viewport.height}`, () => {
    test.use({ viewport, reducedMotion: 'reduce' });

    for (const [content, events] of [
      ['larga', scenarios.find(({ name }) => name === 'consola-saga-ok')!.events],
      ['corta', null],
    ] as const) {
      test(`consola ${content} dentro de la ventana`, async ({ page, openStream }) => {
        await prepare(page, confirmed, tickets);
        await openStream(events);
        await enableDemoMode(page);
        await page.goto(paymentPath);
        const demo = page.getByRole('region', { name: 'Consola demo' });
        const hint = demo.getByText('Retén asientos para poder vencerlos');
        if (events) await expect(demo.getByRole('list', { name: 'Saga' }).locator('[data-status="ok"]')).toHaveCount(4);
        else await expect(demo.getByText('Consola desconectada, reintentando')).toBeVisible();
        const scrollColumnToEnd = () => demo.evaluate((region) => {
          const column = region.closest('dialog')!.parentElement!;
          column.scrollTop = column.scrollHeight;
        });

        // CA91.1 y CA91.3: con la página sin desplazar.
        await expectColumnInWindow(page);
        await scrollColumnToEnd();
        await expect(hint).toBeInViewport({ ratio: 1 });
        expect(await page.evaluate(() => window.scrollY)).toBe(0);

        // CA91.2 y CA91.3: con la página desplazada (se alarga la compra para asegurar que haya desplazamiento).
        await page.getByRole('main').evaluate((main) => { main.style.minBlockSize = '200vh'; });
        await page.evaluate(() => window.scrollTo(0, 400));
        expect(await page.evaluate(() => window.scrollY)).toBe(400);
        await expectColumnInWindow(page);
        await scrollColumnToEnd();
        await expect(hint).toBeInViewport({ ratio: 1 });
      });
    }
  });
}

for (const viewport of [{ width: 375, height: 812 }, { width: 1440, height: 900 }]) {
  const size = `${viewport.width}x${viewport.height}`;
  test.describe(size, () => {
    test.use({ viewport, reducedMotion: 'reduce' });

    test('demo vencida', async ({ page }) => {
      await prepare(page, demoExpired);
      await page.goto(paymentPath);
      const main = page.getByRole('main');
      await expect(main.getByRole('heading', { name: 'Demo vencida' })).toBeFocused();
      await expect(main.getByText('Las compras de invitados duran 30 minutos. Liberamos tus asientos.')).toBeVisible();
      const action = main.getByRole('link', { name: 'Volver al plano' });
      await expect(action).toHaveAttribute('href', eventPath);
      await expect(action).toBeInViewport({ ratio: 1 });
      expect((await action.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      await expectNoOverflow(page);
      await expect(page).toHaveScreenshot(`demo-vencida-${size}.png`, { animations: 'disabled' });
    });
  });
}
