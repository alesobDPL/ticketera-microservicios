import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import catalog from '../infra/seed/catalog.json' with { type: 'json' };

const ROOT = new URL('../', import.meta.url);
const BASE_URL = process.env.BASE_URL ?? 'http://127.0.0.1:4000';
const HTTP_TIMEOUT_MS = 5_000;
const PAYMENT_TIMEOUT_MS = 90_000;
const POLL_INTERVAL_MS = 500;
const GALA_NAME = 'Gala de Verano';
const SESSION_COOKIE = 'ticketera_session=';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const composeEnvArgs = existsSync(new URL('.env', ROOT)) || process.env.COMPOSE_ENV_FILES
  ? []
  : ['--env-file', '.env.example'];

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

async function login(email, passwordVariable, credentials) {
  const password = process.env[passwordVariable] ?? credentials[passwordVariable];
  if (!password) throw new CheckFailure(`Falta ${passwordVariable} para iniciar sesión como ${email}.`);
  try {
    const response = await request('/auth/login', { method: 'POST', body: { email, password } });
    const { user } = (await readJson(response)) ?? {};
    if (user?.type !== 'fixed' || !UUID.test(user.id ?? '')) {
      throw new CheckFailure('La respuesta no identificó al usuario fijo esperado.');
    }
    return { id: user.id, cookie: readSessionCookie(response) };
  } catch (error) {
    if (!(error instanceof CheckFailure)) throw error;
    throw new CheckFailure(`Login de ${email}. ${error.message}`);
  }
}

async function loginGuest() {
  const response = await request('/auth/guest', { method: 'POST', status: 201 });
  const { user } = (await readJson(response)) ?? {};
  if (user?.type !== 'guest' || !UUID.test(user.id ?? '')) {
    throw new CheckFailure('La respuesta no identificó al usuario invitado esperado.');
  }
  return { id: user.id, cookie: readSessionCookie(response) };
}

function dockerCompose(args, operation, { input, timeout = 30_000 } = {}) {
  const result = spawnSync('docker', ['compose', ...composeEnvArgs, ...args], {
    cwd: ROOT, input, timeout, encoding: 'utf8',
  });
  if (result.error || result.status !== 0) {
    const detail = result.error?.code ?? `código de salida ${result.status}`;
    throw new CheckFailure(`${operation} (${detail}).`);
  }
  return result.stdout.trim();
}

function checkComposeServices() {
  const services = dockerCompose(['config', '--services'], 'No se pudo leer la configuración de Compose')
    .split(/\r?\n/);
  for (const service of ['pagos', 'pasarela-simulada']) {
    if (!services.includes(service)) throw new CheckFailure(`Falta el servicio ${service} en Compose.`);
  }
}

function redisCommand(args) {
  return dockerCompose(['exec', '-T', 'redis', 'redis-cli', ...args], 'Falló la operación de Redis');
}

function checkDatabase(sql) {
  const command = 'PGPASSWORD="$RESERVAS_DB_PASSWORD" psql -h localhost -U reservas -d reservas_db ' +
    '-X -qAt -v ON_ERROR_STOP=1 -c "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" -f - -c COMMIT';
  return dockerCompose(['exec', '-T', 'postgres', 'sh', '-c', command],
    'No se pudo consultar reservas_db', { input: sql });
}

function checkUnpublishedCharge(id) {
  const rows = checkDatabase(`
    SELECT count(*) FROM outbox
    WHERE type = 'payments.charge'
      AND payload->'payload'->>'reservationId' = '${id}'
      AND published_at IS NULL;
  `);
  if (rows !== '1') {
    throw new CheckFailure(`Se esperaba un cobro sin publicar en el outbox para ${id} y se obtuvo ${rows}.`);
  }
}

function checkInvariant() {
  const sql = readFileSync(new URL('load/k6/invariant.sql', ROOT), 'utf8');
  const violations = checkDatabase(sql);
  if (violations) {
    const rows = violations.split(/\r?\n/);
    throw new CheckFailure(`invariant.sql detectó ${rows.length} infracciones. Primera fila (${rows[0]}).`);
  }
}

function readReservation(body) {
  const reservation = body?.reservation;
  if (!UUID.test(reservation?.id ?? '')) {
    throw new CheckFailure('La respuesta no trajo un identificador válido de reserva.');
  }
  return reservation;
}

async function getReservation(id, cookie) {
  const reservation = readReservation(await readJson(await request(`/reservations/${id}`, { cookie })));
  if (reservation.id !== id) throw new CheckFailure('La respuesta trajo una reserva distinta.');
  return reservation;
}

async function readSeats(eventId, cookie) {
  const body = await readJson(await request(`/events/${eventId}/seats`, { cookie }));
  if (!Array.isArray(body?.seats)) throw new CheckFailure('La respuesta no trajo un mapa de asientos.');
  return body.seats;
}

async function createHold(eventId, cookie) {
  // F7 se reserva para el smoke de F2. Elegir asientos libres permite repetir el smoke.
  const seatIds = (await readSeats(eventId, cookie))
    .filter((seat) => seat.status === 'available' && seat.seatId !== 'F7')
    .slice(0, 2)
    .map((seat) => seat.seatId);
  if (seatIds.length !== 2) throw new CheckFailure('Se necesitan dos asientos libres en Gala.');
  const reservation = readReservation(await readJson(await request('/reservations', {
    method: 'POST', status: 201, cookie, body: { eventId, seatIds },
  })));
  if (reservation.status !== 'HELD') throw new CheckFailure('Se esperaba una reserva HELD.');
  return { id: reservation.id, seatIds };
}

async function pay(id, cookie) {
  const reservation = readReservation(await readJson(await request(`/reservations/${id}/pay`, {
    method: 'POST', status: 202, cookie, headers: { 'idempotency-key': randomUUID() },
  })));
  if (reservation.id !== id || reservation.status !== 'PAYMENT_PENDING') {
    throw new CheckFailure('El inicio del pago no devolvió la reserva esperada en PAYMENT_PENDING.');
  }
}

async function waitForPayment(id, cookie, expectedStatus) {
  const deadline = Date.now() + PAYMENT_TIMEOUT_MS;
  do {
    const reservation = await getReservation(id, cookie);
    if (reservation.status === expectedStatus) return reservation;
    if (reservation.status !== 'PAYMENT_PENDING') {
      throw new CheckFailure(`Se esperaba ${expectedStatus} y la reserva terminó en ${reservation.status}.`);
    }
    await delay(POLL_INTERVAL_MS);
  } while (Date.now() < deadline);
  throw new CheckFailure(`Se agotó el tiempo de espera de ${expectedStatus} para ${id}.`);
}

async function checkSeatStatus(eventId, cookie, seatIds, expectedStatus) {
  const deadline = Date.now() + HTTP_TIMEOUT_MS;
  do {
    const seats = await readSeats(eventId, cookie);
    if (seatIds.every((id) => seats.some((seat) => seat.seatId === id && seat.status === expectedStatus))) {
      return;
    }
    await delay(POLL_INTERVAL_MS);
  } while (Date.now() < deadline);
  throw new CheckFailure(`Se esperaba ver los asientos ${seatIds.join(', ')} como ${expectedStatus} desde otra sesión.`);
}

async function releaseActiveHold(eventId, cookie) {
  const response = await request(`/reservations/active?eventId=${eventId}`, { status: [200, 404], cookie });
  if (response.status === 404) {
    await response.body?.cancel();
    return;
  }
  const reservation = readReservation(await readJson(response));
  // Solo se pueden liberar retenciones; un pago iniciado se resuelve por la saga.
  if (reservation.status === 'HELD') {
    await request(`/reservations/${reservation.id}`, { method: 'DELETE', status: 204, cookie });
  }
}

async function runCheck(number, name, check) {
  try {
    return await check();
  } catch (error) {
    const detail = error instanceof CheckFailure
      ? error.message
      : 'Se esperaba completar el chequeo y se obtuvo un error inesperado.';
    throw new CheckFailure(`Chequeo ${number} (${name}). ${detail}`);
  }
}

let buyer;
let eventId;
let faultKey;
let rabbitStopped = false;
const failures = [];
try {
  await runCheck(1, 'Servicios de Compose y gateway listo', async () => {
    checkComposeServices();
    const response = await request('/health/ready');
    await response.body?.cancel();
  });

  const observer = await runCheck(2, 'Sesión de invitado y otra sesión para el plano', async () => {
    buyer = await loginGuest();
    const session = await login('bruno@demo.local', 'FIXED_USER_2_PASSWORD', readCredentials());
    if (buyer.id === session.id || buyer.cookie === session.cookie) {
      throw new CheckFailure('Se esperaban dos sesiones de usuarios distintos.');
    }
    eventId = catalog.events.find((event) => event.name === GALA_NAME)?.id;
    if (!eventId) throw new CheckFailure(`La semilla del catálogo no contiene ${GALA_NAME}.`);
    return session;
  });

  await runCheck(3, 'Compra con pago aprobado', async () => {
    const { id, seatIds } = await createHold(eventId, buyer.cookie);
    await pay(id, buyer.cookie);
    await waitForPayment(id, buyer.cookie, 'CONFIRMED');
    await checkSeatStatus(eventId, observer.cookie, seatIds, 'sold');
  });

  await runCheck(4, 'Compra con pago rechazado y asientos liberados', async () => {
    const { id, seatIds } = await createHold(eventId, buyer.cookie);
    faultKey = `demo:fault:${buyer.id}`;
    if (redisCommand(['SET', faultKey, 'fail']) !== 'OK') {
      throw new CheckFailure('Redis no confirmó la escritura del fallo demo.');
    }
    await pay(id, buyer.cookie);
    const reservation = await waitForPayment(id, buyer.cookie, 'CANCELLED');
    if (reservation.statusReason !== 'payment_rejected') {
      throw new CheckFailure(`Se esperaba payment_rejected y se obtuvo ${reservation.statusReason}.`);
    }
    await checkSeatStatus(eventId, observer.cookie, seatIds, 'available');
    if (redisCommand(['DEL', faultKey]) !== '1') {
      throw new CheckFailure('Redis no confirmó la eliminación del fallo demo.');
    }
    faultKey = undefined;
  });

  await runCheck(5, 'Pago con RabbitMQ detenido y reiniciado', async () => {
    // El fallo del chequeo 4 abre el circuito de pagos; cierra 15 s (CIRCUIT_OPEN_MS) después.
    await delay(16_000);
    const { id, seatIds } = await createHold(eventId, buyer.cookie);
    rabbitStopped = true;
    dockerCompose(['stop', 'rabbitmq'], 'No se pudo detener RabbitMQ');
    await pay(id, buyer.cookie);
    if ((await getReservation(id, buyer.cookie)).status !== 'PAYMENT_PENDING') {
      throw new CheckFailure('Se esperaba PAYMENT_PENDING con RabbitMQ detenido.');
    }
    checkUnpublishedCharge(id);
    dockerCompose(['start', 'rabbitmq'], 'No se pudo iniciar RabbitMQ');
    rabbitStopped = false;
    await waitForPayment(id, buyer.cookie, 'CONFIRMED');
    await checkSeatStatus(eventId, observer.cookie, seatIds, 'sold');
  });

  await runCheck(6, 'Invariante SQL', checkInvariant);
} catch (error) {
  failures.push(error.message);
} finally {
  try {
    if (rabbitStopped) dockerCompose(['start', 'rabbitmq'], 'No se pudo restaurar RabbitMQ');
  } catch (error) {
    failures.push(error.message);
  }
  try {
    if (faultKey) {
      const deleted = redisCommand(['DEL', faultKey]);
      if (!['0', '1'].includes(deleted)) throw new CheckFailure('No se pudo limpiar el fallo demo en Redis.');
    }
  } catch (error) {
    failures.push(error.message);
  }
  try {
    if (failures.length && buyer && eventId) await releaseActiveHold(eventId, buyer.cookie);
  } catch (error) {
    failures.push(`Falló además la limpieza de la retención creada por el smoke. ${error.message}`);
  }
}

if (failures.length) {
  console.error(failures.join(' '));
  process.exitCode = 1;
} else {
  console.log('SMOKE F3 OK');
}
