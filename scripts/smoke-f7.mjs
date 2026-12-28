// Comprueba con la pila de compose los criterios de F7: métricas, 2 réplicas de pagos y
// cobros con falla que no frenan a los demás.
// Uso: pnpm smoke:f7. Escala pagos a 2 réplicas, detiene una y vuelve a dejar 1.
// Nunca imprime credenciales ni cookies.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import catalog from '../infra/seed/catalog.json' with { type: 'json' };

const ROOT = new URL('../', import.meta.url);
const BASE_URL = process.env.BASE_URL ?? 'http://127.0.0.1:4000';
const WEB_URL = process.env.WEB_URL ?? 'http://127.0.0.1:3000';
const HTTP_TIMEOUT_MS = 5_000;
const PAYMENT_TIMEOUT_MS = 90_000;
const COMPOSE_TIMEOUT_MS = 180_000;
const POLL_INTERVAL_MS = 500;
const SERVICES = ['gateway', 'eventos', 'reservas', 'pagos', 'entradas-avisos', 'pasarela-simulada'];
const BATCH_PURCHASES = 12;
const SLOW_ROUNDS = 5;
const SLOW_ROUND_LIMIT_MS = 10_000;
const ABUSE_MS = 120_000;
const ABUSE_CYCLE_MS = 9_000;
const BUY_EVERY_MS = 10_000;
// El circuito de demo se cierra solo 60 s después de abrirse.
const CIRCUITS_TIMEOUT_MS = 75_000;
const LANES = ['normal', 'demo'];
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

async function waitUntil(check, timeoutMs, description, intervalMs = POLL_INTERVAL_MS) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() >= deadline) {
      const what = typeof description === 'function' ? description() : description;
      throw new CheckFailure(`Se agotó el tiempo (${timeoutMs / 1000} s) esperando ${what}.`);
    }
    await delay(intervalMs);
  }
}

function seconds(ms) {
  return `${(ms / 1000).toFixed(1)} s`;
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
  return { id: user.id, type, cookie: readSessionCookie(response) };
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
    const wait = Number(response.headers.get('retry-after')) || 600;
    await response.body?.cancel();
    console.log(`Límite de invitados alcanzado: se espera ${wait + 1} s.`);
    await delay((wait + 1) * 1000);
    response = await request('/auth/guest', { method: 'POST', status: 201 });
  }
  return readUser(response, 'guest');
}

// --- Docker, Redis y bases de datos ---

// Asíncrono para que los streams sigan leyéndose mientras Docker trabaja.
function docker(args, operation, { input, timeout = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { cwd: ROOT, timeout, stdio: ['pipe', 'pipe', 'ignore'] });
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

function compose(args, operation, options) {
  return docker(['compose', ...composeEnvArgs, ...args], operation, options);
}

function database(name, user, passwordVariable, sql) {
  const command = `PGPASSWORD="$${passwordVariable}" psql -h localhost -U ${user} -d ${name} ` +
    '-X -qAt -v ON_ERROR_STOP=1 -f -';
  return compose(['exec', '-T', 'postgres', 'sh', '-c', command],
    `Falló la consulta a ${name}`, { input: sql });
}

const reservasDatabase = (sql) => database('reservas_db', 'reservas', 'RESERVAS_DB_PASSWORD', sql);
const pagosDatabase = (sql) => database('pagos_db', 'pagos', 'PAGOS_DB_PASSWORD', sql);

function redis(args) {
  return compose(['exec', '-T', 'redis', 'redis-cli', ...args], 'Falló la operación de Redis');
}

// Las líneas de log en JSON; el resto se ignora.
function parseLogs(output) {
  return output.split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
}

// --- Réplicas y métricas ---

// El `instanceId` de cada servicio es el nombre del equipo: el id corto del contenedor.
async function pagosReplicas() {
  const ids = await compose(['ps', '-q', 'pagos'], 'No se pudieron listar las réplicas de pagos');
  return ids.split(/\r?\n/).filter(Boolean).map((id) => ({ id, instanceId: id.slice(0, 12) }))
    .sort((a, b) => a.instanceId.localeCompare(b.instanceId));
}

async function scalePagos(count) {
  await compose(['up', '-d', '--scale', `pagos=${count}`, '--wait'],
    `No se pudo dejar ${count} réplicas de pagos`, { timeout: COMPOSE_TIMEOUT_MS });
  // Sano no basta: los cobros se reparten cuando cada réplica ya consume sus colas.
  await waitUntil(async () => {
    const output = await compose(
      ['exec', '-T', 'rabbitmq', 'rabbitmqctl', '-q', 'list_queues', 'name', 'consumers', '--formatter', 'json'],
      'No se pudieron listar las colas de RabbitMQ',
    );
    const queues = JSON.parse(output);
    return ['pagos.commands', 'pagos.demo'].every(
      (name) => queues.find((queue) => queue.name === name)?.consumers === count);
  }, 60_000, `${count} consumidores en las colas de pagos`);
}

function parseMetrics(text) {
  return text.split('\n').flatMap((line) => {
    const match = !line.startsWith('#') && line.match(/^([\w:]+)(?:\{(.*)\})?\s+(\S+)/);
    if (!match) return [];
    const labels = Object.fromEntries(
      [...(match[2] ?? '').matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)].map(([, key, value]) => [key, value]));
    return [{ name: match[1], labels, value: Number(match[3]) }];
  });
}

const METRICS_COMMAND = ['wget', '-qO-', 'http://127.0.0.1:9464/metrics'];

async function replicaMetrics({ id, instanceId }) {
  return parseMetrics(await docker(['exec', id, ...METRICS_COMMAND],
    `La réplica ${instanceId} de pagos no respondió /metrics`));
}

// Cada réplica tiene un circuito para los cobros normales y otro para los de la demo con falla.
async function circuitOf(replica, lane) {
  const metrics = await replicaMetrics(replica);
  const current = metrics.find((m) => m.name === 'ticketera_circuit_state' && m.labels.lane === lane && m.value === 1);
  if (!current) {
    throw new CheckFailure(`La réplica ${replica.instanceId} no publica el estado de su circuito ${lane}.`);
  }
  return current.labels.state;
}

// Lo que muestra la consola: abierto pesa más que semiabierto, y este más que cerrado.
function worstState(states) {
  return ['open', 'half_open'].find((state) => states.includes(state)) ?? 'closed';
}

async function chargesProcessed(replica) {
  return (await replicaMetrics(replica))
    .filter((m) => m.name === 'ticketera_messages_total' &&
      m.labels.type === 'payments.charge' && m.labels.outcome === 'processed')
    .reduce((sum, m) => sum + m.value, 0);
}

// El circuito normal semiabierto solo se cierra con un cobro: se compra hasta que quede cerrado.
// El de demo no lo cierran las compras normales: se espera a que se cierre solo.
async function closeBreakers() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const replicas = await pagosReplicas();
    let normal;
    await waitUntil(async () => {
      normal = await Promise.all(replicas.map((replica) => circuitOf(replica, 'normal')));
      const demo = await Promise.all(replicas.map((replica) => circuitOf(replica, 'demo')));
      return !normal.includes('open') && demo.every((state) => state === 'closed');
    }, CIRCUITS_TIMEOUT_MS, 'que el circuito normal no siga abierto y el de demo se cierre solo');
    if (normal.every((state) => state === 'closed')) return;
    await purchase(guests[1]);
  }
  throw new CheckFailure('No se pudieron cerrar los circuitos de pagos.');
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

function pagosRows(state) {
  return state.services.filter((row) => row.service === 'pagos');
}

// Primer estado, desde `from`, que cumple la condición.
function waitForState(stream, predicate, timeoutMs, description, from = stream.events.length) {
  let last;
  return waitUntil(() => {
    const found = stream.events.slice(from).find((event) => {
      if (event.type !== 'state') return false;
      last = event.state;
      return predicate(event.state);
    });
    if (!found && stream.ended) throw new CheckFailure('El stream de la consola se cerró antes de tiempo.');
    return found?.state;
  }, timeoutMs, () => `${description}. Filas de pagos: ${describeRows(last)}`);
}

function describeRows(state) {
  if (!state) return 'ninguna';
  return pagosRows(state).map((row) => `${row.instanceId}=${row.health}/${row.breaker}`).join(', ');
}

// --- Falla demo y reservas ---

async function setFault(user, mode) {
  const send = (status) => request('/demo/faults', {
    method: 'POST', status, cookie: user.cookie, body: { mode },
  });
  let response = await send([200, 429]);
  if (response.status === 429) {
    const wait = Number(response.headers.get('retry-after')) || 60;
    await response.body?.cancel();
    await delay((wait + 1) * 1000);
    response = await send(200);
  }
  const body = await readJson(response);
  if (body?.fault?.mode !== mode) throw new CheckFailure(`No quedó guardado el modo de falla ${mode}.`);
}

// gateway acepta un cobro con falla cada cierto tiempo por comprador.
async function waitCooldown(user) {
  const remaining = Number(await redis(['PTTL', `demo:fault-charge:${user.id}`]));
  if (remaining > 0) await delay(remaining + 500);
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

async function freeSeats(eventId, user) {
  const body = await readJson(await request(`/events/${eventId}/seats`, { cookie: user.cookie }));
  if (!Array.isArray(body?.seats)) throw new CheckFailure('La respuesta no trajo un mapa de asientos.');
  // F7 se reserva para el smoke de F2.
  return body.seats.filter((seat) => seat.status === 'available' && seat.seatId !== 'F7')
    .map((seat) => seat.seatId);
}

// El evento con más asientos libres: repetir el smoke no agota uno solo.
async function pickSeat(user) {
  const options = await Promise.all(mainEvents.map(
    async (eventId) => ({ eventId, seats: await freeSeats(eventId, user) })));
  const [best] = options.sort((a, b) => b.seats.length - a.seats.length);
  if (!best.seats.length) throw new CheckFailure('No quedan asientos libres para el smoke.');
  return { eventId: best.eventId, seatId: best.seats[Math.floor(Math.random() * best.seats.length)] };
}

async function hold(user, { eventId, seatId }) {
  const reservation = readReservation(await readJson(await request('/reservations', {
    method: 'POST', status: 201, cookie: user.cookie, body: { eventId, seatIds: [seatId] },
  })));
  if (reservation.status !== 'HELD') throw new CheckFailure('Se esperaba una reserva HELD.');
  return reservation.id;
}

async function createHold(user) {
  return hold(user, await pickSeat(user));
}

function sendPayment(id, user, status, key = randomUUID()) {
  return request(`/reservations/${id}/pay`, {
    method: 'POST', status, cookie: user.cookie, headers: { 'idempotency-key': key },
  });
}

async function pay(id, user) {
  const key = randomUUID();
  let response = await sendPayment(id, user, [202, 429], key);
  if (response.status === 429) {
    const wait = Number(response.headers.get('retry-after')) || 30;
    await response.body?.cancel();
    console.log(`Enfriamiento de cobros con falla: se espera ${wait + 1} s.`);
    await delay((wait + 1) * 1000);
    response = await sendPayment(id, user, 202, key);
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
  }, timeoutMs, () => `${description} para ${id} (quedó en ${last.status}/${last.statusReason ?? 'sin motivo'})`);
}

const isSettled = (reservation) => reservation.status !== 'PAYMENT_PENDING';

function requireConfirmed(reservation) {
  if (reservation.status !== 'CONFIRMED') {
    throw new CheckFailure(`Se esperaba ${reservation.id} CONFIRMED y quedó ${reservation.status}/` +
      `${reservation.paymentRejectionReason ?? reservation.statusReason}.`);
  }
}

// Paga y espera el resultado; `waitMs` se cuenta desde que se pide el pago.
async function settlePayment(id, user) {
  const start = Date.now();
  await pay(id, user);
  const reservation = await waitForReservation(id, user, isSettled, 'el resultado del pago');
  return { reservation, waitMs: Date.now() - start };
}

async function purchase(user) {
  const result = await settlePayment(await createHold(user), user);
  requireConfirmed(result.reservation);
  return result;
}

async function releaseActiveHold(user, eventId) {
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
  await waitForReservation(reservation.id, user, isSettled, 'el fin de un pago anterior');
}

async function resetUser(user) {
  await setFault(user, 'none');
  for (const eventId of allEvents) await releaseActiveHold(user, eventId);
}

// --- Pasos ---

let mainEvents;
let extraEvent;
let allEvents;
let ana;
let bruno;
let guests = [];
let scaled = false;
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
    const eventId = (name) => {
      const id = catalog.events.find((event) => event.name === name)?.id;
      if (!id) throw new CheckFailure(`La semilla del catálogo no contiene ${name}.`);
      return id;
    };
    mainEvents = [eventId('Gala de Verano'), eventId('Stand-up: Humor de Oficina')];
    // `load:sale` exige este evento libre: aquí solo lo compran invitados, y sus compras vencen.
    extraEvent = eventId('Festival Rock del Sur');
    allEvents = [...mainEvents, extraEvent];
    const credentials = readCredentials();
    ana = await login('ana@demo.local', 'FIXED_USER_1_PASSWORD', credentials);
    bruno = await login('bruno@demo.local', 'FIXED_USER_2_PASSWORD', credentials);
    // Los usuarios fijos pueden traer una falla o una retención de una corrida anterior.
    for (const user of [ana, bruno]) await resetUser(user);
    for (let index = 0; index < 3; index += 1) guests.push(await loginGuest());
  } catch (error) {
    if (!(error instanceof CheckFailure)) throw error;
    throw new CheckFailure(`Preparación FALLÓ. ${error.message}`);
  }
}

async function twoReplicas() {
  scaled = true;
  await scalePagos(2);
  const replicas = await pagosReplicas();
  const expected = replicas.map((replica) => replica.instanceId).join();
  const view = await openStream(ana);
  // Las filas de una réplica quitada en otra corrida duran hasta 60 s.
  const state = await waitForState(view, (current) => {
    const rows = pagosRows(current);
    return rows.length === 2 && rows.every((row) => row.health === 'up' && row.breaker) &&
      rows.map((row) => row.instanceId).sort().join() === expected;
  }, 90_000, 'dos filas de pagos en up, con su circuito', 0);
  await view.close();
  return `dos filas de pagos en la consola: ${describeRows(state)}`;
}

async function metricsEndpoints() {
  // Un pedido por cada servicio con API, para que haya muestras que leer.
  for (const path of ['/events', `/events/${mainEvents[0]}`, `/events/${mainEvents[0]}/seats`]) {
    await (await request(path, { cookie: ana.cookie })).body?.cancel();
  }
  const replicas = await pagosReplicas();
  const targets = SERVICES.flatMap((service) => service === 'pagos'
    ? replicas.map((replica) => ({
      service, label: `pagos ${replica.instanceId}`, read: () => docker(['exec', replica.id, ...METRICS_COMMAND],
        'No respondió /metrics en pagos'),
    }))
    : [{
      service,
      label: service,
      read: () => compose(['exec', '-T', service, ...METRICS_COMMAND], `No respondió /metrics en ${service}`),
    }]);
  for (const { service, label, read } of targets) {
    const body = await read();
    const metrics = parseMetrics(body);
    const has = (name, labels = {}) => metrics.some((m) => m.name === name &&
      Object.entries({ service, ...labels }).every(([key, value]) => m.labels[key] === value));
    const missing = [
      !body.includes('# TYPE http_request_duration_seconds histogram') && 'http_request_duration_seconds',
      !body.includes('# TYPE ticketera_messages_total counter') && 'ticketera_messages_total',
      !has('process_cpu_seconds_total') && 'process_cpu_seconds_total',
      ['gateway', 'eventos', 'reservas'].includes(service) &&
        !has('http_request_duration_seconds_count') && 'http_request_duration_seconds_count',
      service === 'reservas' && !['HELD', 'PAYMENT_PENDING'].every(
        (status) => has('ticketera_active_holds', { status })) && 'ticketera_active_holds',
      service === 'pagos' && !LANES.every((lane) => ['closed', 'open', 'half_open'].every(
        (state) => has('ticketera_circuit_state', { lane, state }))) && 'ticketera_circuit_state',
    ].filter(Boolean);
    if (missing.length) throw new CheckFailure(`A ${label} le faltan métricas: ${missing.join(', ')}.`);
  }
  await waitUntil(
    () => fetch(`${WEB_URL}/login`, { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) })
      .then(async (response) => { await response.body?.cancel(); return true; }, () => false),
    60_000, `que responda ${WEB_URL}`);
  for (const url of [`${BASE_URL}/metrics`, `${WEB_URL}/api/metrics`]) {
    await (await fetchOk(url, { status: 404 })).body?.cancel();
  }
  return `6 servicios (${targets.length} contenedores) con sus métricas en 9464; ` +
    ':4000/metrics y :3000/api/metrics dan 404';
}

async function sharedCharges() {
  await closeBreakers();
  const buyers = [ana, bruno, ...guests];
  // Una retención activa por comprador y evento: 5 en cada evento principal y el resto,
  // de invitados, en el tercero.
  const plan = [
    ...mainEvents.flatMap((eventId) => buyers.map((user) => ({ user, eventId }))),
    ...guests.map((user) => ({ user, eventId: extraEvent })),
  ].slice(0, BATCH_PURCHASES);
  for (const user of guests) {
    for (const eventId of allEvents) await releaseActiveHold(user, eventId);
  }
  for (const eventId of allEvents) {
    const seats = await freeSeats(eventId, ana);
    const items = plan.filter((item) => item.eventId === eventId);
    if (seats.length < items.length) throw new CheckFailure('No quedan asientos libres para el smoke.');
    items.forEach((item, index) => { item.seatId = seats[index]; });
  }
  const replicas = await pagosReplicas();
  const before = await Promise.all(replicas.map(chargesProcessed));
  const ids = await Promise.all(plan.map((item) => hold(item.user, item)));
  const start = Date.now();
  const results = await Promise.all(ids.map((id, index) => settlePayment(id, plan[index].user)));
  const elapsed = seconds(Date.now() - start);
  results.forEach(({ reservation }) => requireConfirmed(reservation));
  const after = await Promise.all(replicas.map(chargesProcessed));
  const split = replicas.map((replica, index) => `${replica.instanceId}=${after[index] - before[index]}`);
  if (after.some((count, index) => count <= before[index])) {
    throw new CheckFailure(`Los cobros no se repartieron entre las réplicas: ${split.join(', ')}.`);
  }
  return `${results.length} compras de ${buyers.length} compradores CONFIRMED en ${elapsed}; ` +
    `reparto de payments.charge: ${split.join(', ')}`;
}

async function oneOpenCircuit() {
  await closeBreakers();
  const replicas = await pagosReplicas();
  const view = await openStream(ana);
  await waitCooldown(ana);
  await setFault(ana, 'fail');
  const id = await createHold(ana);
  const mark = view.events.length;
  const { reservation } = await settlePayment(id, ana);
  await setFault(ana, 'none');
  if (reservation.status !== 'CANCELLED' || reservation.statusReason !== 'payment_rejected') {
    throw new CheckFailure(`Se esperaba CANCELLED/payment_rejected y quedó ${reservation.status}.`);
  }
  const state = await waitForState(view, (current) =>
    pagosRows(current).map((row) => row.breaker).sort().join() === 'closed,open',
  12_000, 'un circuito open y el otro closed', mark);
  const lanes = await Promise.all(replicas.map(
    (replica) => Promise.all(LANES.map((lane) => circuitOf(replica, lane)))));
  const measured = lanes.map(worstState);
  await view.close();
  for (const [index, replica] of replicas.entries()) {
    const shown = pagosRows(state).find((row) => row.instanceId === replica.instanceId)?.breaker;
    if (shown !== measured[index]) {
      throw new CheckFailure(`La réplica ${replica.instanceId} muestra ${shown} en la consola y ` +
        `${measured[index]} en /metrics.`);
    }
  }
  const detail = replicas.map((replica, index) => `${replica.instanceId}=${measured[index]} ` +
    `(${LANES.map((lane, position) => `${lane} ${lanes[index][position]}`).join(', ')})`);
  return `consola y /metrics: ${detail.join(', ')}`;
}

async function replicaStopped() {
  await closeBreakers();
  const replicas = await pagosReplicas();
  await waitCooldown(bruno);
  await setFault(bruno, 'slow');
  const id = await createHold(bruno);
  const logsOf = async ({ id: containerId }) =>
    parseLogs(await docker(['logs', containerId], 'No se pudieron leer los logs de pagos'))
      .filter((entry) => entry.reservationId === id);
  await pay(id, bruno);
  const busy = await waitUntil(async () => {
    for (const replica of replicas) {
      if ((await logsOf(replica)).some((entry) => entry.msg === 'Cobro iniciado')) return replica;
    }
  }, 10_000, 'que una réplica inicie el cobro', 100);
  const survivor = replicas.find((replica) => replica !== busy);
  await docker(['stop', busy.id], 'No se pudo detener la réplica de pagos');
  await setFault(bruno, 'none');
  const final = await waitForReservation(id, bruno, isSettled, 'el fin del cobro tras detener la réplica');
  requireConfirmed(final);
  const finished = (entries) => entries.some((entry) => entry.msg === 'Resultado del cobro: approved');
  if (finished(await logsOf(busy))) {
    throw new CheckFailure(`La réplica detenida ${busy.instanceId} alcanzó a terminar el cobro.`);
  }
  if (!finished(await logsOf(survivor))) {
    throw new CheckFailure(`La réplica ${survivor.instanceId} no registró el resultado del cobro.`);
  }
  const charges = (await pagosDatabase(`SELECT id, status FROM charges WHERE reservation_id = '${id}';`))
    .split(/\r?\n/);
  const [chargeId, status] = charges[0].split('|');
  if (charges.length !== 1 || status !== 'APPROVED') {
    throw new CheckFailure(`Se esperaba un solo cobro APPROVED en pagos_db y hay ${charges.join(', ')}.`);
  }
  const approvals = parseLogs(await compose(['logs', '--no-color', '--no-log-prefix', 'pasarela-simulada'],
    'No se pudieron leer los logs de la pasarela'))
    .filter((entry) => entry.idempotencyKey === chargeId && entry.msg?.startsWith('Cobro aprobado'));
  if (approvals.length !== 1) {
    throw new CheckFailure(`La pasarela registró ${approvals.length} cobros aprobados para ${id} en lugar de 1.`);
  }
  return `${busy.instanceId} detenida con el cobro en curso; ${survivor.instanceId} lo terminó, ` +
    'reserva CONFIRMED y 1 cobro aprobado en la pasarela';
}

async function normalBehindSlow() {
  await scalePagos(1);
  await closeBreakers();
  const slow = guests;
  const waits = [];
  for (let round = 0; round < SLOW_ROUNDS; round += 1) {
    await Promise.all(slow.map(waitCooldown));
    const holds = [];
    for (const user of slow) {
      await setFault(user, 'slow');
      holds.push({ user, id: await createHold(user) });
    }
    const normal = await createHold(ana);
    await Promise.all(holds.map(({ user, id }) => pay(id, user)));
    const { reservation, waitMs } = await settlePayment(normal, ana);
    requireConfirmed(reservation);
    waits.push(waitMs);
    const results = await Promise.all(holds.map(({ user, id }) =>
      waitForReservation(id, user, isSettled, 'el fin de una compra lenta')));
    results.forEach(requireConfirmed);
  }
  for (const user of slow) await setFault(user, 'none');
  const sorted = [...waits].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const max = sorted.at(-1);
  const summary = `compra normal con 3 lentas delante, ${SLOW_ROUNDS} veces: ` +
    `mediana ${seconds(median)}, máximo ${seconds(max)}`;
  if (max > SLOW_ROUND_LIMIT_MS) {
    throw new CheckFailure(`${summary}; ninguna podía pasar de ${seconds(SLOW_ROUND_LIMIT_MS)}.`);
  }
  return summary;
}

// Un invitado insistente: retiene, paga con falla y vence la reserva sin parar.
async function abuse(user, mode, end) {
  const accepted = [];
  let limited = 0;
  let refreshAt = Date.now() + ABUSE_MS / 2;
  const expire = async (id) => {
    // 409: el cobro terminó antes; 429: límite de la demo.
    const response = await request(`/demo/reservations/${id}/expire`, {
      method: 'POST', status: [200, 409, 429], cookie: user.cookie,
    });
    await response.body?.cancel();
  };
  while (Date.now() < end) {
    const cycleStart = Date.now();
    if (cycleStart >= refreshAt) {
      await setFault(user, mode);
      refreshAt = Infinity;
    }
    const seat = await pickSeat(user);
    const created = await request('/reservations', {
      method: 'POST', status: [201, 409, 429], cookie: user.cookie,
      body: { eventId: seat.eventId, seatIds: [seat.seatId] },
    });
    if (created.status === 201) {
      const { id } = readReservation(await readJson(created));
      const paid = await sendPayment(id, user, [202, 429]);
      await paid.body?.cancel();
      if (paid.status === 202) accepted.push(id);
      else limited += 1;
      await expire(id);
    } else {
      await created.body?.cancel();
      // Quedó una retención sin vencer de la vuelta anterior.
      const active = await request(`/reservations/active?eventId=${seat.eventId}`, {
        status: [200, 404, 429], cookie: user.cookie,
      });
      if (active.status === 200) await expire(readReservation(await readJson(active)).id);
      else await active.body?.cancel();
    }
    await delay(Math.max(0, Math.min(cycleStart + ABUSE_CYCLE_MS, end) - Date.now()));
  }
  return { accepted, limited };
}

async function buyEvery(user, start) {
  const results = [];
  for (let index = 0; index < ABUSE_MS / BUY_EVERY_MS; index += 1) {
    await delay(Math.max(0, start + index * BUY_EVERY_MS - Date.now()));
    results.push(await settlePayment(await createHold(user), user));
  }
  return results;
}

async function abusePhase(mode, label, abusers, buyer) {
  await closeBreakers();
  // Cada fase parte sin el enfriamiento que dejó la anterior.
  for (const abuser of abusers) {
    await waitCooldown(abuser);
    await setFault(abuser, mode);
  }
  const view = await openStream(buyer);
  const start = Date.now();
  const mark = view.events.length;
  // Si una de las partes falla, se espera a las otras antes de limpiar.
  const parts = await Promise.allSettled([
    buyEvery(buyer, start),
    delay(ABUSE_MS).then(() => view.events.slice(mark).filter((event) => event.type === 'state')),
    ...abusers.map((abuser) => abuse(abuser, mode, start + ABUSE_MS)),
  ]);
  const failed = parts.find((part) => part.status === 'rejected');
  if (failed) throw failed.reason;
  const [results, samples, ...attacks] = parts.map((part) => part.value);
  await view.close();
  for (const abuser of abusers) await setFault(abuser, 'none');
  if (attacks.some((attack) => !attack.accepted.length)) {
    throw new CheckFailure('Algún insistente no logró iniciar ningún cobro con falla.');
  }
  if (!samples.length) throw new CheckFailure('La consola no entregó estados durante el abuso.');
  const accepted = attacks.flatMap((attack) => attack.accepted);
  const limited = attacks.reduce((sum, attack) => sum + attack.limited, 0);
  // Los cobros del abuso terminan antes de la fase siguiente.
  const list = accepted.map((id) => `'${id}'`).join(', ');
  await waitUntil(async () => Number(await pagosDatabase(
    `SELECT count(*) FROM charges WHERE reservation_id IN (${list}) AND status <> 'PENDING';`,
  )) === accepted.length, 60_000, 'el fin de los cobros con falla insistentes');

  const approved = results.filter(({ reservation }) => reservation.status === 'CONFIRMED').length;
  const circuitOpen = results.filter(
    ({ reservation }) => reservation.paymentRejectionReason === 'circuit_open').length;
  const maxWait = Math.max(...results.map((result) => result.waitMs));
  const open = samples.filter((event) => pagosRows(event.state).some((row) => row.breaker === 'open')).length;
  const summary = `${label}: ${approved} de ${results.length} compras normales aprobadas, espera máxima ` +
    `${seconds(maxWait)}, ${circuitOpen} con circuit_open, circuito abierto ` +
    `${Math.round((100 * open) / samples.length)} % del tiempo (cobros con falla insistentes: ` +
    `${accepted.length} iniciados y ${limited} frenados)`;
  return { summary, approved, circuitOpen, total: results.length };
}

function requireAllApproved({ summary, approved, circuitOpen, total }) {
  console.log(`  ${summary}`);
  if (approved !== total || circuitOpen !== 0) {
    throw new CheckFailure(`Debían aprobarse todas las compras normales, sin circuit_open. ${summary}.`);
  }
}

async function insistentGuest() {
  const [abuser, buyer] = guests;
  requireAllApproved(await abusePhase('slow', 'Con Lentitud', [abuser], buyer));
  requireAllApproved(await abusePhase('fail', 'Con Hacer fallar pagos', [abuser], buyer));
  requireAllApproved(await abusePhase('fail', 'Con 4 insistentes a la vez en Hacer fallar pagos',
    [...guests, bruno], ana));
  await closeBreakers();
  return 'todas las compras normales se aprobaron: con un insistente en Lentitud o en ' +
    'Hacer fallar pagos, y con 4 a la vez';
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
  await runStep(1, 'Dos réplicas de pagos en la consola', twoReplicas);
  await runStep(2, 'Métricas internas', metricsEndpoints);
  await runStep(3, 'Cobros repartidos', sharedCharges);
  await runStep(4, 'Un circuito por réplica', oneOpenCircuit);
  await runStep(5, 'Réplica detenida con un cobro en curso', replicaStopped);
  await runStep(6, 'Compra normal con cobros lentos delante', normalBehindSlow);
  await runStep(7, 'Invitado insistente', insistentGuest);
  await runStep(8, 'Invariante de asientos', invariant);
} catch (error) {
  failures.push(error instanceof CheckFailure ? error.message : 'El smoke terminó por un error inesperado.');
} finally {
  await Promise.all([...openStreams].map((stream) => stream.close()));
  try {
    if (scaled) await scalePagos(1);
  } catch (error) {
    failures.push(`No se pudo volver a una réplica de pagos. ${error.message}`);
  }
  if (failures.length && allEvents) {
    // Limpieza de mejor esfuerzo: no tapa el fallo original.
    const users = [ana, bruno, ...guests].filter(Boolean);
    const cleanups = await Promise.allSettled(users.map(resetUser));
    if (cleanups.some((result) => result.status === 'rejected')) {
      failures.push('Además, no se pudo limpiar alguna falla o retención creada por el smoke.');
    }
  }
}

if (failures.length) {
  console.error(failures.join(' '));
  process.exitCode = 1;
} else {
  console.log('SMOKE F7 OK');
}
