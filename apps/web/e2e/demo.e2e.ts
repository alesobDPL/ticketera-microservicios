import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import type { Me, ReservationResponse, SeatMapResponse } from '@ticketera/contracts';
import { seedEvents } from '../src/lib/events.fixture';

const root = resolve(__dirname, '../../..');
const composeEnvArgs = existsSync(resolve(root, '.env')) || process.env.COMPOSE_ENV_FILES
  ? []
  : ['--env-file', '.env.example'];
const reservationsPath = '/api/reservations';
const streamRoute = '**/api/demo/stream';
const disconnectedNotice = 'Consola desconectada, reintentando';
const paymentTimeout = 90_000;
// Coincide con lo que dura abierto el circuito: tras este silencio ya no puede estar abierto.
const quietSeconds = 15;

type Session = { id: string; state: Awaited<ReturnType<BrowserContext['storageState']>> };
type Hold = { id: string; label: string; correlation: string; requestedAt: number };
type StreamProbe = {
  sources: number; errors: number; openedAt: number; lastStateAt: number; disconnectedShown: boolean;
};

const event = seedEvents.find(({ name }) => name === 'Stand-up: Humor de Oficina');
if (!event) throw new Error('Falta Stand-up: Humor de Oficina en el catálogo de prueba.');
const eventPath = `/events/${event.id}`;

// Usuarios fijos: los invitados de toda la suite comparten un límite de 5 cada 10 minutos.
let buyer: Session;
let other: Session;
const contexts: BrowserContext[] = [];

function queryDatabase(database: 'reservas' | 'pagos', sql: string, ...variables: string[]) {
  const passwordVariable = `${database.toUpperCase()}_DB_PASSWORD`;
  const command = `PGPASSWORD="$${passwordVariable}" psql -h localhost -U ${database} -d ${database}_db ` +
    '-X -qAt -v ON_ERROR_STOP=1 "$@" -f -';
  const result = spawnSync('docker', [
    'compose', ...composeEnvArgs, 'exec', '-T', 'postgres', 'sh', '-c', command, 'psql', ...variables,
  ], { cwd: root, input: sql, timeout: 30_000, encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    throw new Error(`Falló la consulta a ${database} (${result.error?.message ?? result.status}).`);
  }
  return result.stdout.trim();
}

/**
 * Los demás archivos E2E corren en paralelo y pagan contra el mismo circuito. Antes de provocar
 * fallas, o de comprar de forma que dependa del circuito, espera a que hayan dejado de comprar.
 */
async function waitForOtherPurchases() {
  const variables = ['-v', `buyer=${buyer.id}`, '-v', `other=${other.id}`];
  const recent = (database: 'reservas' | 'pagos', table: string, column: string) => Number(queryDatabase(
    database,
    `SELECT count(*) FROM ${table} WHERE ${column} > now() - interval '${quietSeconds} seconds' ` +
      "AND user_id NOT IN (:'buyer', :'other');",
    ...variables,
  ));
  await expect.poll(
    () => recent('reservas', 'reservations', 'created_at') + recent('pagos', 'charges', 'updated_at'),
    { message: 'Compras de otros archivos E2E en curso', timeout: 240_000, intervals: [1_000] },
  ).toBe(0);
}

function readCredentials() {
  const read = (file: string) => parseEnv(readFileSync(resolve(root, file), 'utf8'));
  return existsSync(resolve(root, '.env')) ? read('.env') : read('.env.example');
}

/** Las pruebas repiten pagos con falla del mismo usuario antes de que pase la espera de gateway. */
function clearFaultCooldown(...sessions: Session[]) {
  const keys = sessions.map(({ id }) => `demo:fault-charge:${id}`);
  const result = spawnSync('docker', [
    'compose', ...composeEnvArgs, 'exec', '-T', 'redis', 'redis-cli', 'DEL', ...keys,
  ], { cwd: root, timeout: 30_000, encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    throw new Error(`Falló el borrado en Redis (${result.error?.message ?? result.status}).`);
  }
}

async function clearFault(context: BrowserContext) {
  await expect(await context.request.post('/api/demo/faults', { data: { mode: 'none' } })).toBeOK();
}

async function releaseHold(context: BrowserContext) {
  const active = await context.request.get(`${reservationsPath}/active`, { params: { eventId: event!.id } });
  if (active.status() === 404) return;
  await expect(active).toBeOK();
  const { reservation }: ReservationResponse = await active.json();
  if (reservation.status === 'HELD') {
    await expect(await context.request.delete(`${reservationsPath}/${reservation.id}`)).toBeOK();
  }
}

async function login(browser: Browser, email: string, passwordVariable: string): Promise<Session> {
  const password = process.env[passwordVariable] ?? readCredentials()[passwordVariable];
  if (!password) throw new Error(`Falta ${passwordVariable} para iniciar sesión como ${email}.`);
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    const response = await context.request.post('/api/auth/login', { data: { email, password } });
    await expect(response).toBeOK();
    const { user }: Me = await response.json();
    await clearFault(context);
    await releaseHold(context);
    return { id: user.id, state: await context.storageState() };
  } finally {
    await context.close();
  }
}

async function newPage(browser: Browser, session: Session) {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL, storageState: session.state });
  contexts.push(context);
  return context.newPage();
}

function demoConsole(page: Page) {
  return page.getByRole('region', { name: 'Consola demo', exact: true });
}

/** Abre el plano y activa "Modo demo" con el interruptor, como lo haría el comprador. */
async function openWithDemo(page: Page) {
  await page.goto(eventPath);
  // "Salir" solo aparece con la página hidratada y la sesión cargada.
  await expect(page.getByRole('button', { name: 'Salir', exact: true })).toBeVisible();
  const toggle = page.getByRole('switch', { name: 'Modo demo' });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(demoConsole(page)).toBeVisible();
}

async function expectConnected(page: Page) {
  await expect(demoConsole(page).getByRole('list', { name: 'Servicios', exact: true })).toBeVisible();
}

function logRows(page: Page, correlation: string) {
  return demoConsole(page).getByRole('log', { name: 'Log en vivo' }).getByRole('listitem')
    .filter({ hasText: correlation });
}

function sagaSteps(page: Page) {
  return demoConsole(page).getByRole('list', { name: 'Saga', exact: true }).getByRole('listitem');
}

async function expectSagaDone(page: Page) {
  await expect(sagaSteps(page)).toHaveText(
    [/^Reservas\s*Listo/, /^Pagos\s*Listo/, /^Entradas\s*Listo/, /^Avisos\s*Listo/],
    { timeout: paymentTimeout },
  );
}

function responseFor(page: Page, method: string, path: string) {
  return page.waitForResponse((response) =>
    response.request().method() === method && new URL(response.url()).pathname === path,
  );
}

function seatButton(page: Page, label: string, state: string) {
  return page.getByRole('button', { name: `Asiento ${label}, ${state}`, exact: true });
}

async function holdSeat(page: Page): Promise<Hold> {
  if (new URL(page.url()).pathname !== eventPath) await page.goto(eventPath);
  const seatMap = await page.request.get(`/api/events/${event!.id}/seats`);
  await expect(seatMap).toBeOK();
  const { seats }: SeatMapResponse = await seatMap.json();
  const seat = seats.find(({ status }) => status === 'available');
  if (!seat) throw new Error(`No quedan asientos disponibles en ${event!.name}.`);

  await seatButton(page, seat.label, 'disponible').click();
  const requestedAt = performance.now();
  const [response] = await Promise.all([
    responseFor(page, 'POST', reservationsPath),
    page.getByRole('button', { name: 'Retener asientos', exact: true }).click(),
  ]);
  expect(response.status()).toBe(201);
  const correlationId = response.headers()['x-correlation-id'];
  expect(correlationId, 'La retención responde con su correlation id').toBeTruthy();
  const { reservation }: ReservationResponse = await response.json();
  await expect(page.getByRole('button', { name: 'Soltar asientos', exact: true })).toBeVisible();
  return { id: reservation.id, label: seat.label, correlation: correlationId!.slice(0, 8), requestedAt };
}

async function pay(page: Page, id: string) {
  const [response] = await Promise.all([
    responseFor(page, 'POST', `${reservationsPath}/${id}/pay`),
    page.waitForURL(`/reservations/${id}`),
    page.getByRole('button', { name: /^Pagar \(simulado\) · / }).click(),
  ]);
  expect(response.status()).toBe(202);
}

function heading(page: Page, name: string) {
  return page.getByRole('heading', { name, exact: true });
}

async function buy(page: Page) {
  const hold = await holdSeat(page);
  await pay(page, hold.id);
  await expect(heading(page, 'Pago aprobado')).toBeVisible({ timeout: paymentTimeout });
  return hold;
}

function faultButton(page: Page, name: 'Hacer fallar pagos' | 'Lentitud') {
  return demoConsole(page).getByRole('button', { name, exact: true });
}

async function activateFault(page: Page, name: 'Hacer fallar pagos' | 'Lentitud') {
  const button = faultButton(page, name);
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(demoConsole(page).getByText(/^Activa · \d:\d{2}$/)).toBeVisible();
}

async function deactivateFault(page: Page, name: 'Hacer fallar pagos' | 'Lentitud') {
  const button = faultButton(page, name);
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await expect(demoConsole(page).getByText(/^Activa · /)).toHaveCount(0);
}

function breaker(page: Page, name: string | RegExp) {
  return demoConsole(page).getByText(name, { exact: true });
}

/** Si el circuito quedó semiabierto, solo un pago que sale bien lo cierra. */
async function closeCircuit(page: Page) {
  await expect(breaker(page, /^Circuito (cerrado|semiabierto)$/)).toBeVisible({ timeout: 30_000 });
  if (await breaker(page, 'Circuito semiabierto').isVisible()) {
    await buy(page);
    await expect(breaker(page, 'Circuito cerrado')).toBeVisible();
  }
}

test.beforeAll(async ({ browser }) => {
  buyer = await login(browser, 'bruno@demo.local', 'FIXED_USER_2_PASSWORD');
  other = await login(browser, 'ana@demo.local', 'FIXED_USER_1_PASSWORD');
});

test.beforeEach(() => {
  clearFaultCooldown(buyer, other);
});

// eslint-disable-next-line no-empty-pattern
test.afterEach(async ({}, testInfo) => {
  try {
    for (const context of contexts) {
      // Una prueba que pasó ya apagó su falla; no gasta el límite de los botones demo en repetirlo.
      if (testInfo.status !== testInfo.expectedStatus) await clearFault(context);
      await releaseHold(context);
    }
  } finally {
    await Promise.all(contexts.splice(0).map((context) => context.close()));
  }
});

test('activa el modo demo y muestra la compra completa en la consola', async ({ browser }) => {
  test.setTimeout(150_000);
  const page = await newPage(browser, buyer);
  await openWithDemo(page);
  await expectConnected(page);

  const hold = await holdSeat(page);
  const trace = logRows(page, hold.correlation).filter({ hasText: `Asientos ${hold.label} retenidos` });
  await expect(trace).toBeVisible({ timeout: Math.max(1, 2_000 - (performance.now() - hold.requestedAt)) });
  expect(performance.now() - hold.requestedAt, 'La traza llega sin que el proxy retenga el stream')
    .toBeLessThan(2_000);

  await pay(page, hold.id);
  await expect(heading(page, 'Pago aprobado')).toBeVisible({ timeout: paymentTimeout });
  await expectSagaDone(page);
  for (const service of ['reservas', 'pagos', 'entradas-avisos']) {
    await expect(logRows(page, hold.correlation).filter({ hasText: service }).first()).toBeVisible();
  }
});

test('mantiene el stream abierto tras 40 s sin compras', async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await newPage(browser, buyer);
  await page.addInitScript((notice) => {
    const probe = { sources: 0, errors: 0, openedAt: 0, lastStateAt: 0, disconnectedShown: false };
    Object.assign(window, { demoProbe: probe });
    window.EventSource = class extends window.EventSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        probe.sources += 1;
        this.addEventListener('open', () => { probe.openedAt ||= performance.now(); });
        this.addEventListener('error', () => { probe.errors += 1; });
        this.addEventListener('message', ({ data }) => {
          if (String(data).includes('"state"')) probe.lastStateAt = performance.now();
        });
      }
    };
    new MutationObserver(() => {
      if (document.body?.textContent?.includes(notice)) probe.disconnectedShown = true;
    }).observe(document, { subtree: true, childList: true, characterData: true });
  }, disconnectedNotice);
  const readProbe = () => page.evaluate(() => (window as unknown as { demoProbe: StreamProbe }).demoProbe);

  await openWithDemo(page);
  await expectConnected(page);
  // El stream sigue entregando estado 40 s después de abrirse, sin haberse reconectado.
  await expect.poll(async () => {
    const { openedAt, lastStateAt } = await readProbe();
    return lastStateAt - openedAt;
  }, { timeout: 60_000, intervals: [1_000] }).toBeGreaterThanOrEqual(40_000);

  expect(await readProbe()).toMatchObject({ sources: 1, errors: 0, disconnectedShown: false });
  await expect(demoConsole(page).getByText(disconnectedNotice, { exact: true })).toHaveCount(0);
});

test('con la consola caída la compra llega a Pago aprobado', async ({ browser }) => {
  test.setTimeout(420_000);
  await waitForOtherPurchases();
  const page = await newPage(browser, buyer);
  await page.route(streamRoute, (route) => route.abort());
  await openWithDemo(page);
  const notice = demoConsole(page).getByText(disconnectedNotice, { exact: true });
  await expect(notice).toBeVisible();

  await buy(page);

  await expect(notice).toBeVisible({ timeout: 15_000 });
  await expect(demoConsole(page).getByRole('log')).toHaveCount(0);
});

test('la compra de un comprador no aparece en el log de otro', async ({ browser }) => {
  test.setTimeout(420_000);
  await waitForOtherPurchases();
  const pageA = await newPage(browser, buyer);
  const pageB = await newPage(browser, other);
  await openWithDemo(pageA);
  await openWithDemo(pageB);
  await expectConnected(pageA);
  await expectConnected(pageB);

  const purchase = await buy(pageA);
  await expectSagaDone(pageA);

  // Control positivo: B recibe sus propias trazas, emitidas después de las de A.
  const own = await holdSeat(pageB);
  await expect(logRows(pageB, own.correlation).filter({ hasText: `Asientos ${own.label} retenidos` })).toBeVisible();
  await expect(logRows(pageB, purchase.correlation)).toHaveCount(0);
  await expect(logRows(pageA, own.correlation)).toHaveCount(0);
});

test('recargar durante la compra conserva las trazas, sin repetidas', async ({ browser }) => {
  test.setTimeout(420_000);
  await waitForOtherPurchases();
  const page = await newPage(browser, buyer);
  await openWithDemo(page);
  await closeCircuit(page);
  // "Lentitud" deja el pago en curso el tiempo suficiente para recargar a mitad de la compra.
  await activateFault(page, 'Lentitud');
  const hold = await holdSeat(page);
  await pay(page, hold.id);
  const rows = logRows(page, hold.correlation);
  await expect(rows.filter({ hasText: 'Intento 1 de 4: timeout' })).toBeVisible();
  const before = await rows.allTextContents();

  await page.reload();
  await expect(heading(page, 'Procesando pago')).toBeVisible();
  await expect.poll(() => rows.allTextContents()).toEqual(expect.arrayContaining(before));

  await expect(heading(page, 'Pago aprobado')).toBeVisible({ timeout: paymentTimeout });
  await expectSagaDone(page);
  const after = await rows.allTextContents();
  expect(after).toEqual(expect.arrayContaining(before));
  expect(after, 'Trazas sin repetidas').toEqual([...new Set(after)]);
  await expect(rows.filter({ hasText: `Asientos ${hold.label} retenidos` })).toHaveCount(1);
  await deactivateFault(page, 'Lentitud');
});

test('Lentitud y Vencer reserva ya en la pantalla Pago terminan en reembolso', async ({ browser }) => {
  test.setTimeout(420_000);
  await waitForOtherPurchases();
  const page = await newPage(browser, buyer);
  await openWithDemo(page);
  await closeCircuit(page);
  await activateFault(page, 'Lentitud');
  const hold = await holdSeat(page);
  await pay(page, hold.id);
  await expect(heading(page, 'Procesando pago')).toBeVisible();

  const [expired] = await Promise.all([
    responseFor(page, 'POST', `/api/demo/reservations/${hold.id}/expire`),
    demoConsole(page).getByRole('button', { name: 'Vencer reserva ya', exact: true }).click(),
  ]);
  expect(expired.status()).toBe(200);

  await expect(heading(page, 'Venció; el cobro fue reembolsado')).toBeVisible({ timeout: 60_000 });
  const rows = logRows(page, hold.correlation);
  await expect(rows.filter({ hasText: 'Intento 1 de 4: timeout' })).toBeVisible();
  await expect(rows.filter({ hasText: 'Venció; el cobro fue reembolsado' })).toBeVisible();
  await deactivateFault(page, 'Lentitud');
});

test('Vencer reserva ya en el plano libera el asiento para otra sesión', async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await newPage(browser, other);
  const observer = await newPage(browser, buyer);
  await openWithDemo(page);
  await expectConnected(page);
  const hold = await holdSeat(page);
  await observer.goto(eventPath);
  await expect(seatButton(observer, hold.label, 'retenido por otra persona')).toBeVisible();

  const [expired] = await Promise.all([
    responseFor(page, 'POST', `/api/demo/reservations/${hold.id}/expire`),
    demoConsole(page).getByRole('button', { name: 'Vencer reserva ya', exact: true }).click(),
  ]);
  const expiredAt = performance.now();
  expect(expired.status()).toBe(200);

  await expect(seatButton(observer, hold.label, 'disponible'))
    .toBeVisible({ timeout: Math.max(1, 3_000 - (performance.now() - expiredAt)) });
  await expect(page.getByText('Tu reserva venció', { exact: true })).toBeVisible();
  await expect(logRows(page, hold.correlation).filter({ hasText: 'Venció la retención: asientos liberados' }))
    .toBeVisible();
});

// Va al final: abre el circuito, que es compartido por todos los compradores.
test('Hacer fallar pagos rechaza el pago, libera el asiento y abre el circuito', async ({ browser }) => {
  test.setTimeout(420_000);
  await waitForOtherPurchases();
  const page = await newPage(browser, buyer);
  const observer = await newPage(browser, other);
  await openWithDemo(page);
  await closeCircuit(page);
  await activateFault(page, 'Hacer fallar pagos');

  const hold = await holdSeat(page);
  await observer.goto(eventPath);
  await expect(seatButton(observer, hold.label, 'retenido por otra persona')).toBeVisible();
  await pay(page, hold.id);

  await expect(heading(page, 'El pago fue rechazado')).toBeVisible({ timeout: paymentTimeout });
  await expect(breaker(page, 'Circuito abierto')).toBeVisible();
  await expect(seatButton(observer, hold.label, 'disponible')).toBeVisible();
  const rows = logRows(page, hold.correlation);
  await expect(rows.filter({ hasText: 'Cobro rechazado: gateway_error' })).toBeVisible();
  await expect(rows.filter({ hasText: 'Compensación: pago rechazado (gateway_error), asientos liberados' }))
    .toBeVisible();

  // Las pruebas que vengan después no heredan la falla ni el circuito.
  await deactivateFault(page, 'Hacer fallar pagos');
  await expect(breaker(page, 'Circuito semiabierto')).toBeVisible({ timeout: 30_000 });
  await closeCircuit(page);
  await expect(breaker(page, 'Circuito cerrado')).toBeVisible();
});
