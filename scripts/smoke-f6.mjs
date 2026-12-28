// Comprueba con la pila de compose los criterios de F6 que no dependen del navegador.
// Uso: pnpm smoke:f6. Detiene y vuelve a arrancar rabbitmq y eventos. Nunca imprime credenciales.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import catalog from '../infra/seed/catalog.json' with { type: 'json' };

const ROOT = new URL('../', import.meta.url);
const BASE_URL = process.env.BASE_URL ?? 'http://127.0.0.1:4000';
const HTTP_TIMEOUT_MS = 5_000;
const PAYMENT_TIMEOUT_MS = 90_000;
const TRACES_TIMEOUT_MS = 60_000;
// El circuito de demo se cierra solo 60 s después de abrirse; las compras normales no lo cierran.
const CIRCUIT_CLOSED_TIMEOUT_MS = 75_000;
const POLL_INTERVAL_MS = 500;
const SERVICES = ['gateway', 'eventos', 'reservas', 'pagos', 'entradas-avisos', 'pasarela-simulada'];
const STEPS = ['reservas', 'pagos', 'entradas', 'avisos'];
const GALA_NAME = 'Gala de Verano';
const SESSION_COOKIE = 'ticketera_session=';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const composeEnvArgs = existsSync(new URL('.env', ROOT)) || process.env.COMPOSE_ENV_FILES
  ? []
  : ['--env-file', '.env.example'];
const openStreams = new Set();

class CheckFailure extends Error {}

function describeHttpFailure(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return 'un tiempo de espera agotado';
  }
  if (error?.cause?.code === 'ECONNREFUSED') {
    return 'una conexión rechazada (ECONNREFUSED)';
  }
  return 'un error de red';
}

async function fetchOk(url, { method = 'GET', status = 200, body, cookie, headers } = {}) {
  const requestHeaders = new Headers(headers);
  if (body !== undefined) requestHeaders.set('content-type', 'application/json');
  if (cookie) requestHeaders.set('cookie', cookie);
  const expected = Array.isArray(status) ? status : [status];
  const description = `Se esperaba HTTP ${expected.join(' o ')} de ${method} ${url}`;
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch (error) {
    throw new CheckFailure(`${description} y se obtuvo ${describeHttpFailure(error)}.`);
  }
  if (!expected.includes(response.status)) {
    await response.body?.cancel();
    throw new CheckFailure(`${description} y se recibió HTTP ${response.status}.`);
  }
  return response;
}

function request(path, options) {
  return fetchOk(`${BASE_URL}${path}`, options);
}

async function readJson(response) {
  try {
    return await response.json();
  } catch (error) {
    const outcome = error instanceof SyntaxError ? 'un cuerpo sin JSON válido' : describeHttpFailure(error);
    throw new CheckFailure(`Se esperaba JSON de ${response.url} y se obtuvo ${outcome}.`);
  }
}

async function waitUntil(check, timeoutMs, description) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() >= deadline) {
      const what = typeof description === 'function' ? description() : description;
      throw new CheckFailure(`Se agotó el tiempo (${timeoutMs / 1000} s) esperando ${what}.`);
    }
    await delay(POLL_INTERVAL_MS);
  }
}

function secondsSince(start) {
  return `${((Date.now() - start) / 1000).toFixed(1)} s`;
}

// --- Sesiones ---

function readCredentials() {
  for (const file of ['.env', '.env.example']) {
    try {
      return parseEnv(readFileSync(new URL(file, ROOT), 'utf8'));
    } catch (error) {
      if (error?.code !== 'ENOENT' || file === '.env.example') {
        throw new CheckFailure(`No se pudieron leer las credenciales de ${file}.`);
      }
    }
  }
}

function readSessionCookie(response) {
  const cookie = response.headers.getSetCookie()
    .map((entry) => entry.split(';', 1)[0])
    .find((entry) => entry.startsWith(SESSION_COOKIE) && entry.length > SESSION_COOKIE.length);
  if (!cookie) {
    throw new CheckFailure(`Falta la cookie de sesión en la respuesta de ${response.url}.`);
  }
  return cookie;
}

async function readUser(response, type) {
  const { user } = (await readJson(response)) ?? {};
  if (user?.type !== type || !UUID.test(user.id ?? '')) {
    throw new CheckFailure(`La respuesta no identificó al usuario ${type} esperado.`);
  }
  return { id: user.id, cookie: readSessionCookie(response) };
}

async function login(email, passwordVariable, credentials) {
  const password = process.env[passwordVariable] ?? credentials[passwordVariable];
  if (!password) throw new CheckFailure(`Falta ${passwordVariable} para iniciar sesión como ${email}.`);
  const response = await request('/auth/login', { method: 'POST', body: { email, password } });
  return readUser(response, 'fixed');
}

async function loginGuest() {
  let response = await request('/auth/guest', { method: 'POST', status: [201, 429] });
  if (response.status === 429) {
    const seconds = Number(response.headers.get('retry-after')) || 600;
    await response.body?.cancel();
    console.log(`Límite de invitados alcanzado: se espera ${seconds + 1} s.`);
    await delay((seconds + 1) * 1000);
    response = await request('/auth/guest', { method: 'POST', status: 201 });
  }
  return readUser(response, 'guest');
}

// --- Compose y base de datos ---

// Asíncrono para que los streams sigan leyéndose mientras Compose trabaja.
function dockerCompose(args, operation, { input, timeout = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', ['compose', ...composeEnvArgs, ...args], {
      cwd: ROOT, timeout, stdio: ['pipe', 'pipe', 'ignore'],
    });
    let output = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { output += chunk; });
    child.on('error', (error) => reject(new CheckFailure(`${operation} (${error.code}).`)));
    child.on('close', (code) => {
      if (code === 0) resolve(output.trim());
      else reject(new CheckFailure(`${operation} (código de salida ${code}).`));
    });
    child.stdin.end(input);
  });
}

function reservasDatabase(sql) {
  const command = 'PGPASSWORD="$RESERVAS_DB_PASSWORD" psql -h localhost -U reservas -d reservas_db ' +
    '-X -qAt -v ON_ERROR_STOP=1 -f -';
  return dockerCompose(['exec', '-T', 'postgres', 'sh', '-c', command],
    'Falló la consulta a reservas_db', { input: sql });
}

// --- Stream de la consola ---

async function openStream(user) {
  const url = `${BASE_URL}/demo/stream`;
  const controller = new AbortController();
  const connectTimer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(url, {
      headers: { cookie: user.cookie, accept: 'text/event-stream' },
      signal: controller.signal,
    });
  } catch (error) {
    throw new CheckFailure(`No se pudo abrir ${url}: se obtuvo ${describeHttpFailure(error)}.`);
  } finally {
    clearTimeout(connectTimer);
  }
  if (response.status !== 200) {
    controller.abort();
    throw new CheckFailure(`Se esperaba HTTP 200 de ${url} y se recibió HTTP ${response.status}.`);
  }

  const stream = { events: [], ended: false };
  const reading = (async () => {
    const decoder = new TextDecoder();
    let buffer = '';
    for await (const chunk of response.body) {
      buffer += decoder.decode(chunk, { stream: true });
      const blocks = buffer.split(/\r?\n\r?\n/);
      buffer = blocks.pop();
      for (const block of blocks) {
        const data = block.split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (data) stream.events.push(JSON.parse(data));
      }
    }
  })().catch(() => {}).finally(() => { stream.ended = true; });
  stream.close = async () => {
    controller.abort();
    await reading;
    openStreams.delete(stream);
  };
  openStreams.add(stream);
  return stream;
}

// Espera sobre los eventos del stream; falla enseguida si el servidor lo cortó.
function waitForStream(stream, find, timeoutMs, description) {
  return waitUntil(() => {
    const found = find(stream.events);
    if (!found && stream.ended) throw new CheckFailure('El stream de la consola se cerró antes de tiempo.');
    return found;
  }, timeoutMs, description);
}

function waitForState(stream, predicate, timeoutMs, description, from = stream.events.length) {
  let last;
  return waitForStream(stream, (events) => events.slice(from).find((event) => {
    if (event.type !== 'state') return false;
    last = event.state;
    return predicate(event.state);
  })?.state, timeoutMs, () => `${description}. Último estado: ${summarize(last)}`);
}

function summarize(state) {
  if (!state) return 'ninguno';
  const rows = state.services.map((row) => `${row.service}=${row.health}${row.breaker ? `/${row.breaker}` : ''}`);
  return `${rows.join(', ')}, rabbitmq=${state.rabbitmq.health}`;
}

function rowsOf(state, service) {
  return state.services.filter((row) => row.service === service);
}

function isUp(state, service) {
  return rowsOf(state, service).some((row) => row.health === 'up');
}

function allUp(state) {
  return state.rabbitmq.health === 'up' && SERVICES.every((service) => isUp(state, service));
}

function hasBreaker(state, breaker) {
  return rowsOf(state, 'pagos').some((row) => row.breaker === breaker);
}

// Un cobro lento con el circuito de demo semiabierto lo volvería a abrir: se exige cerrado.
function waitForClosedCircuit(stream) {
  return waitForState(stream, (state) => hasBreaker(state, 'closed'), CIRCUIT_CLOSED_TIMEOUT_MS,
    'el circuito cerrado');
}

function allTraces(stream) {
  return stream.events.filter((event) => event.type === 'trace').map((event) => event.trace);
}

function tracesOf(stream, reservationId) {
  return allTraces(stream).filter((trace) => trace.reservationId === reservationId);
}

function describeTraces(stream, reservationId) {
  const traces = tracesOf(stream, reservationId).map((trace) => `${trace.step}:${trace.status} "${trace.detail}"`);
  return traces.length ? traces.join('; ') : 'ninguna';
}

function waitForTraces(stream, reservationId, predicate, description, timeoutMs = TRACES_TIMEOUT_MS) {
  return waitForStream(stream, () => {
    const traces = tracesOf(stream, reservationId);
    return predicate(traces) ? traces : undefined;
  }, timeoutMs, () => `${description}. Trazas vistas: ${describeTraces(stream, reservationId)}`);
}

// --- Falla demo y reservas ---

async function setFault(user, mode) {
  const body = await readJson(await request('/demo/faults', {
    method: 'POST', cookie: user.cookie, body: { mode },
  }));
  if (body?.fault?.mode !== mode) throw new CheckFailure(`No quedó guardado el modo de falla ${mode}.`);
}

function readReservation(body) {
  const reservation = body?.reservation;
  if (!UUID.test(reservation?.id ?? '')) {
    throw new CheckFailure('La respuesta no trajo un identificador válido de reserva.');
  }
  return reservation;
}

async function getReservation(id, user) {
  return readReservation(await readJson(await request(`/reservations/${id}`, { cookie: user.cookie })));
}

async function readSeats(user) {
  const body = await readJson(await request(`/events/${eventId}/seats`, { cookie: user.cookie }));
  if (!Array.isArray(body?.seats)) throw new CheckFailure('La respuesta no trajo un mapa de asientos.');
  return body.seats;
}

async function createHold(user) {
  // F7 se reserva para el smoke de F2. Elegir un asiento libre permite repetir el smoke.
  const seat = (await readSeats(user)).find((s) => s.status === 'available' && s.seatId !== 'F7');
  if (!seat) throw new CheckFailure('No quedan asientos libres en Gala.');
  const reservation = readReservation(await readJson(await request('/reservations', {
    method: 'POST', status: 201, cookie: user.cookie, body: { eventId, seatIds: [seat.seatId] },
  })));
  if (reservation.status !== 'HELD') throw new CheckFailure('Se esperaba una reserva HELD.');
  return { id: reservation.id, seatId: seat.seatId };
}

async function pay(id, user) {
  const headers = { 'idempotency-key': randomUUID() };
  const send = (status) => request(`/reservations/${id}/pay`, {
    method: 'POST', status, cookie: user.cookie, headers,
  });
  let response = await send([202, 429]);
  if (response.status === 429) {
    // Con una falla activa, gateway acepta un cobro cada 10 s por comprador.
    const seconds = Number(response.headers.get('retry-after')) || 30;
    await response.body?.cancel();
    console.log(`Enfriamiento de cobros con falla: se espera ${seconds + 1} s.`);
    await delay((seconds + 1) * 1000);
    response = await send(202);
  }
  const reservation = readReservation(await readJson(response));
  if (reservation.status !== 'PAYMENT_PENDING') {
    throw new CheckFailure(`El pago no dejó la reserva en PAYMENT_PENDING sino en ${reservation.status}.`);
  }
}

async function waitForReservation(id, user, predicate, description, timeoutMs = PAYMENT_TIMEOUT_MS) {
  let last;
  return waitUntil(async () => {
    last = await getReservation(id, user);
    return predicate(last) ? last : undefined;
  }, timeoutMs, () => `${description} para ${id} (quedó en ${last.status}/${last.statusReason ?? 'sin motivo'}` +
    `, reembolso ${last.refundStatus ?? 'sin pedir'})`);
}

function waitForConfirmed(id, user) {
  return waitForReservation(id, user, (r) => r.status === 'CONFIRMED', 'CONFIRMED');
}

async function purchase(user) {
  const hold = await createHold(user);
  await pay(hold.id, user);
  await waitForConfirmed(hold.id, user);
  return hold;
}

function waitForSeat(seatId, user, status) {
  return waitUntil(
    async () => (await readSeats(user)).some((seat) => seat.seatId === seatId && seat.status === status),
    HTTP_TIMEOUT_MS,
    `ver el asiento ${seatId} como ${status}`,
  );
}

async function fetchTickets(reservationId, user) {
  const body = await readJson(await request(`/tickets?reservationId=${reservationId}`, { cookie: user.cookie }));
  if (!Array.isArray(body?.tickets)) throw new CheckFailure('La respuesta no trajo una lista de entradas.');
  return body.tickets;
}

function waitForTickets(reservationId, user, predicate, description) {
  return waitUntil(async () => {
    const tickets = await fetchTickets(reservationId, user);
    return tickets.length > 0 && predicate(tickets) ? tickets : undefined;
  }, TRACES_TIMEOUT_MS, description);
}

async function releaseActiveHold(user) {
  const response = await request(`/reservations/active?eventId=${eventId}`, {
    status: [200, 404], cookie: user.cookie,
  });
  if (response.status === 404) {
    await response.body?.cancel();
    return;
  }
  const reservation = readReservation(await readJson(response));
  // Un pago iniciado lo resuelve la saga.
  if (reservation.status === 'HELD') {
    await request(`/reservations/${reservation.id}`, { method: 'DELETE', status: 204, cookie: user.cookie });
    return;
  }
  await waitForReservation(reservation.id, user,
    (r) => r.status !== 'PAYMENT_PENDING', 'el fin de un pago anterior');
}

// --- Pasos ---

let eventId;
let guestA;
let guestB;
let ana;
let bruno;
let consoleA;
let guestPurchase;
const failures = [];

async function runStep(number, name, step) {
  try {
    const note = await step();
    console.log(`Paso ${number} OK (${name}): ${note}`);
  } catch (error) {
    const detail = error instanceof CheckFailure
      ? error.message
      : 'Se esperaba completar el paso y se obtuvo un error inesperado.';
    throw new CheckFailure(`Paso ${number} FALLÓ (${name}). ${detail}`);
  }
}

async function prepare() {
  try {
    eventId = catalog.events.find((event) => event.name === GALA_NAME)?.id;
    if (!eventId) throw new CheckFailure(`La semilla del catálogo no contiene ${GALA_NAME}.`);
    const credentials = readCredentials();
    ana = await login('ana@demo.local', 'FIXED_USER_1_PASSWORD', credentials);
    bruno = await login('bruno@demo.local', 'FIXED_USER_2_PASSWORD', credentials);
    // Los usuarios fijos pueden traer una falla o una retención de una corrida anterior.
    for (const user of [ana, bruno]) {
      await setFault(user, 'none');
      await releaseActiveHold(user);
    }
    guestA = await loginGuest();
    guestB = await loginGuest();
  } catch (error) {
    if (!(error instanceof CheckFailure)) throw error;
    throw new CheckFailure(`Preparación FALLÓ. ${error.message}`);
  }
}

async function consoleShowsServices() {
  const start = Date.now();
  consoleA = await openStream(guestA);
  await waitForState(consoleA, allUp, 15_000, 'los 6 servicios y rabbitmq en up', 0);
  const elapsed = secondsSince(start);
  // Un circuito de demo sin cerrar, de una corrida anterior, rechazaría el cobro lento del paso 3.
  await waitForClosedCircuit(consoleA);
  return `6 servicios y rabbitmq en up en ${elapsed}`;
}

async function normalPurchase() {
  guestPurchase = await purchase(guestA);
  const traces = await waitForTraces(consoleA, guestPurchase.id,
    (all) => STEPS.every((step) => all.some((trace) => trace.step === step && trace.status === 'ok')),
    'los 4 pasos en ok');
  const correlationIds = new Set(traces.map((trace) => trace.correlationId));
  if (correlationIds.size !== 1) {
    throw new CheckFailure(`Se esperaba un solo correlationId y hubo ${correlationIds.size}.`);
  }
  return `${STEPS.join(', ')} en ok con un solo correlationId (${traces.length} trazas)`;
}

async function slowPayment() {
  await setFault(guestA, 'slow');
  const { id } = await createHold(guestA);
  await pay(id, guestA);
  const count = (traces, status) => traces.filter((t) => t.step === 'pagos' && t.status === status).length;
  await waitForTraces(consoleA, id, (traces) => count(traces, 'ok') > 0, 'el ok de pagos');
  await waitForConfirmed(id, guestA);
  await setFault(guestA, 'none');
  const traces = tracesOf(consoleA, id);
  if (count(traces, 'retry') !== 2 || count(traces, 'ok') !== 1) {
    throw new CheckFailure(`Se esperaban 2 retry y 1 ok de pagos. Trazas vistas: ${describeTraces(consoleA, id)}.`);
  }
  return '2 retry y 1 ok de pagos; compra CONFIRMED';
}

async function expireDuringRetries() {
  await waitForClosedCircuit(consoleA);
  await setFault(guestA, 'slow');
  const { id, seatId } = await createHold(guestA);
  await pay(id, guestA);
  await setFault(guestA, 'none');
  await waitForTraces(consoleA, id,
    (traces) => traces.some((t) => t.step === 'pagos' && t.status === 'retry'), 'el primer reintento', 15_000);
  const expired = readReservation(await readJson(await request(`/demo/reservations/${id}/expire`, {
    method: 'POST', cookie: guestA.cookie,
  })));
  if (expired.status !== 'EXPIRED') {
    throw new CheckFailure(`Vencer reserva ya devolvió ${expired.status} en lugar de EXPIRED.`);
  }
  const start = Date.now();
  const final = await waitForReservation(id, guestA,
    (r) => r.status === 'EXPIRED' && r.refundStatus === 'done', 'EXPIRED con el reembolso hecho', 60_000);
  const elapsed = secondsSince(start);
  if (final.statusReason !== 'payment_expired') {
    throw new CheckFailure(`Se esperaba payment_expired y se obtuvo ${final.statusReason}.`);
  }
  await waitForSeat(seatId, guestA, 'available');
  await waitForTraces(consoleA, id,
    (traces) => traces.some((t) => t.step === 'reservas' && t.detail === 'Venció; el cobro fue reembolsado'),
    'la traza del reembolso', 15_000);
  return `EXPIRED con refundStatus done (${elapsed} tras vencer) y traza "Venció; el cobro fue reembolsado"`;
}

async function failingPayments() {
  const consoleB = await openStream(guestB);
  const mark = consoleA.events.length;
  await setFault(guestA, 'fail');
  const holdA = await createHold(guestA);
  await pay(holdA.id, guestA);
  const resultA = await waitForReservation(holdA.id, guestA,
    (r) => r.status !== 'PAYMENT_PENDING', 'el resultado del pago de A', 45_000);
  if (resultA.status !== 'CANCELLED' || resultA.statusReason !== 'payment_rejected') {
    throw new CheckFailure(`Se esperaba A CANCELLED/payment_rejected y quedó ${resultA.status}/${resultA.statusReason}.`);
  }
  await waitForSeat(holdA.seatId, guestB, 'available');

  const openIndex = () => consoleA.events.findIndex(
    (event, index) => index >= mark && event.type === 'state' && hasBreaker(event.state, 'open'));
  await waitForStream(consoleA, () => openIndex() >= 0, 10_000, 'el circuito abierto');
  const opened = Date.now();
  // Sin pagos nuevos: el semiabierto tiene que verse solo.
  await waitForState(consoleA, (state) => hasBreaker(state, 'half_open'), 30_000,
    'el circuito semiabierto', openIndex() + 1);
  const halfOpen = secondsSince(opened);

  const holdB = await purchase(guestB);
  const check = await openStream(guestA);
  const { fault } = await waitForStream(check,
    (events) => events.find((event) => event.type === 'fault'), 10_000, 'el estado de la falla de A');
  await check.close();
  if (fault.mode !== 'fail' || fault.secondsLeft <= 0) {
    throw new CheckFailure(`La falla de A ya no estaba activa al comprar B (modo ${fault.mode}).`);
  }
  await waitForTraces(consoleB, holdB.id,
    (traces) => traces.some((t) => t.step === 'avisos' && t.status === 'ok'), 'las trazas de B');
  const tracesA = tracesOf(consoleA, holdA.id);
  if (tracesA.length === 0) throw new CheckFailure('El stream de A no trajo sus propias trazas.');
  const correlationA = new Set(tracesA.map((t) => t.correlationId));
  const leaked = allTraces(consoleB).filter(
    (t) => t.userId !== guestB.id || t.reservationId === holdA.id || correlationA.has(t.correlationId));
  if (leaked.length) throw new CheckFailure(`El stream de B trajo ${leaked.length} trazas ajenas.`);
  await consoleB.close();
  await setFault(guestA, 'none');
  return `A CANCELLED (${resultA.paymentRejectionReason}), circuito open y half_open ${halfOpen} después; ` +
    `B CONFIRMED con la falla de A activa (${fault.secondsLeft} s) y sin trazas de A`;
}

async function demoExpiry() {
  const fixed = await purchase(ana);
  await waitForTickets(fixed.id, ana, () => true, 'las entradas del usuario fijo');
  await waitForTickets(guestPurchase.id, guestA, () => true, 'las entradas del invitado');
  const ids = [guestPurchase.id, fixed.id];
  if (!ids.every((id) => UUID.test(id))) throw new CheckFailure('Identificador de reserva inválido.');
  const updated = await reservasDatabase(
    `UPDATE reservations SET confirmed_at = now() - interval '31 minutes' ` +
    `WHERE id IN ('${ids.join("', '")}') AND status = 'CONFIRMED' RETURNING id;`,
  );
  if (updated.split(/\r?\n/).length !== 2) {
    throw new CheckFailure('No se pudo atrasar confirmed_at en las dos compras confirmadas.');
  }
  const start = Date.now();
  await waitForReservation(guestPurchase.id, guestA,
    (r) => r.status === 'DEMO_EXPIRED', 'DEMO_EXPIRED', 15_000);
  const elapsed = secondsSince(start);
  await waitForSeat(guestPurchase.seatId, guestB, 'available');
  await waitForTickets(guestPurchase.id, guestA,
    (tickets) => tickets.every((t) => t.demoExpired === true), 'las entradas del invitado como demoExpired');
  // Más de una vuelta del barrido (5 s) para confirmar que el usuario fijo no cambia.
  await delay(7_000);
  const fixedNow = await getReservation(fixed.id, ana);
  if (fixedNow.status !== 'CONFIRMED') {
    throw new CheckFailure(`La compra del usuario fijo pasó a ${fixedNow.status}.`);
  }
  await waitForSeat(fixed.seatId, ana, 'sold');
  if ((await fetchTickets(fixed.id, ana)).some((t) => t.demoExpired)) {
    throw new CheckFailure('Las entradas del usuario fijo quedaron como demoExpired.');
  }
  return `invitado DEMO_EXPIRED en ${elapsed}, asiento libre y entradas demoExpired; usuario fijo sin cambios`;
}

async function brokerDown() {
  const { id } = await createHold(guestB);
  const mark = consoleA.events.length;
  try {
    await dockerCompose(['stop', 'rabbitmq'], 'No se pudo detener rabbitmq');
    await pay(id, guestB);
    await waitForState(consoleA, (state) => state.rabbitmq.health === 'down', 15_000,
      'rabbitmq en down', mark);
    const pending = await getReservation(id, guestB);
    if (pending.status !== 'PAYMENT_PENDING') {
      throw new CheckFailure(`Sin RabbitMQ se esperaba PAYMENT_PENDING y se obtuvo ${pending.status}.`);
    }
  } finally {
    await dockerCompose(['start', 'rabbitmq'], 'No se pudo volver a arrancar rabbitmq');
  }
  const start = Date.now();
  await waitForConfirmed(id, guestB);
  const elapsed = secondsSince(start);
  await waitForState(consoleA, allUp, 60_000, 'todos los servicios en up tras volver rabbitmq');
  return `pago 202 sin RabbitMQ, rabbitmq down en la consola y CONFIRMED ${elapsed} después de arrancarlo`;
}

async function serviceDown() {
  let down;
  try {
    await dockerCompose(['stop', 'eventos'], 'No se pudo detener eventos');
    const start = Date.now();
    await waitForState(consoleA, (state) => rowsOf(state, 'eventos').every((row) => row.health === 'down'),
      25_000, 'eventos en down');
    down = secondsSince(start);
  } finally {
    await dockerCompose(['start', 'eventos'], 'No se pudo volver a arrancar eventos');
  }
  const start = Date.now();
  await waitForState(consoleA, (state) => isUp(state, 'eventos'), 60_000, 'eventos en up');
  return `eventos down a los ${down} y up ${secondsSince(start)} después de arrancarlo`;
}

async function capacity() {
  const slowUsers = [guestA, ana, bruno];
  // El paso 5 abrió el circuito de demo: las lentas lo necesitan cerrado.
  await waitForClosedCircuit(consoleA);
  for (const user of slowUsers) await setFault(user, 'slow');
  await setFault(guestB, 'none');
  const slow = [];
  for (const user of slowUsers) slow.push({ user, ...(await createHold(user)) });
  const normal = await createHold(guestB);
  await Promise.all(slow.map(({ id, user }) => pay(id, user)));
  const start = Date.now();
  await pay(normal.id, guestB);
  await waitForConfirmed(normal.id, guestB);
  const elapsed = secondsSince(start);
  const results = await Promise.all(slow.map(({ id, user }) =>
    waitForReservation(id, user, (r) => r.status !== 'PAYMENT_PENDING', 'el fin de una compra lenta')));
  for (const user of slowUsers) await setFault(user, 'none');
  return `compra normal CONFIRMED en ${elapsed} con 3 lentas delante ` +
    `(lentas: ${results.map((r) => r.status).join(', ')})`;
}

async function invariant() {
  const violations = await reservasDatabase(readFileSync(new URL('load/k6/invariant.sql', ROOT), 'utf8'));
  if (violations) {
    const rows = violations.split(/\r?\n/);
    throw new CheckFailure(`invariant.sql detectó ${rows.length} infracciones. Primera fila (${rows[0]}).`);
  }
  return 'invariant.sql sin filas';
}

try {
  await prepare();
  await runStep(1, 'Consola con todos los servicios', consoleShowsServices);
  await runStep(2, 'Compra normal', normalPurchase);
  await runStep(3, 'Lentitud con reintentos', slowPayment);
  await runStep(4, 'Vencer durante los reintentos', expireDuringRetries);
  await runStep(5, 'Fallar pagos sin afectar a otro comprador', failingPayments);
  await runStep(6, 'Demo vencida', demoExpiry);
  await runStep(7, 'RabbitMQ detenido', brokerDown);
  await runStep(8, 'Servicio detenido', serviceDown);
  await runStep(9, 'Capacidad con compras lentas', capacity);
  await runStep(10, 'Invariante de asientos', invariant);
} catch (error) {
  failures.push(error instanceof CheckFailure ? error.message : 'El smoke terminó por un error inesperado.');
} finally {
  await Promise.all([...openStreams].map((stream) => stream.close()));
  if (failures.length) {
    // Limpieza de mejor esfuerzo: no tapa el fallo original.
    const users = [guestA, guestB, ana, bruno].filter(Boolean);
    const cleanups = await Promise.allSettled(users.map(async (user) => {
      await setFault(user, 'none');
      await releaseActiveHold(user);
    }));
    if (cleanups.some((result) => result.status === 'rejected')) {
      failures.push('Además, no se pudo limpiar alguna falla o retención creada por el smoke.');
    }
  }
}

if (failures.length) {
  console.error(failures.join(' '));
  process.exitCode = 1;
} else {
  console.log('SMOKE F6 OK');
}
