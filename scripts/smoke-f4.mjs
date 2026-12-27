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
  for (const service of ['pagos', 'pasarela-simulada', 'reservas']) {
    if (!services.includes(service)) throw new CheckFailure(`Falta el servicio ${service} en Compose.`);
  }
}

function redisCommand(args) {
  return dockerCompose(['exec', '-T', 'redis', 'redis-cli', ...args], 'Falló la operación de Redis');
}

async function setDemoFault(userId, mode) {
  const key = `demo:fault:${userId}`;
  if (redisCommand(['SET', key, mode]) !== 'OK') {
    throw new CheckFailure('Redis no confirmó la escritura del fallo demo.');
  }
  return key;
}

async function clearDemoFault(key) {
  if (!key) return;
  const deleted = redisCommand(['DEL', key]);
  if (!['0', '1'].includes(deleted)) {
    throw new CheckFailure('No se pudo limpiar el fallo demo en Redis.');
  }
}

function checkDatabase(sql) {
  const command = 'PGPASSWORD="$RESERVAS_DB_PASSWORD" psql -h localhost -U reservas -d reservas_db ' +
    '-X -qAt -v ON_ERROR_STOP=1 -c "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" -f - -c COMMIT';
  return dockerCompose(['exec', '-T', 'postgres', 'sh', '-c', command],
    'No se pudo consultar reservas_db', { input: sql });
}

function execReservasDatabase(sql) {
  const command = 'PGPASSWORD="$RESERVAS_DB_PASSWORD" psql -h localhost -U reservas -d reservas_db ' +
    '-X -qAt -v ON_ERROR_STOP=1 -f -';
  return dockerCompose(['exec', '-T', 'postgres', 'sh', '-c', command],
    'No se pudo actualizar reservas_db', { input: sql });
}

function checkPagosDatabase(sql) {
  const command = 'PGPASSWORD="$PAGOS_DB_PASSWORD" psql -h localhost -U pagos -d pagos_db ' +
    '-X -qAt -v ON_ERROR_STOP=1 -c "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" -f - -c COMMIT';
  return dockerCompose(['exec', '-T', 'postgres', 'sh', '-c', command],
    'No se pudo consultar pagos_db', { input: sql });
}

function expireReservationNow(id) {
  if (!UUID.test(id)) throw new CheckFailure('Identificador de reserva inválido para expirar.');
  execReservasDatabase(`UPDATE reservations SET expires_at = now() WHERE id = '${id}';`);
}

function checkInvariant() {
  const sql = readFileSync(new URL('load/k6/invariant.sql', ROOT), 'utf8');
  const violations = checkDatabase(sql);
  if (violations) {
    const rows = violations.split(/\r?\n/);
    throw new CheckFailure(`invariant.sql detectó ${rows.length} infracciones. Primera fila (${rows[0]}).`);
  }
}

function isServiceReady(service, port) {
  const result = spawnSync('docker', [
    'compose', ...composeEnvArgs, 'exec', '-T', service,
    'wget', '-qO-', `http://127.0.0.1:${port}/health/ready`,
  ], { cwd: ROOT, timeout: 5_000, encoding: 'utf8' });
  return result.status === 0;
}

async function waitForServiceHealthy(service, port, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  do {
    if (isServiceReady(service, port)) return;
    await delay(POLL_INTERVAL_MS);
  } while (Date.now() < deadline);
  throw new CheckFailure(`El servicio ${service} no respondió en /health/ready tras reiniciarlo.`);
}

// Los cobros con falla usan el circuito de demo, que se cierra solo 60 s después de abrirse y
// que las compras normales no cierran. Antes de eso, otro cobro con falla puede salir con circuit_open.
async function waitForDemoCircuitClosed(timeoutMs = 75_000) {
  const deadline = Date.now() + timeoutMs;
  do {
    const metrics = dockerCompose(['exec', '-T', 'pagos', 'wget', '-qO-', 'http://127.0.0.1:9464/metrics'],
      'No se pudieron leer las métricas de pagos');
    const closed = metrics.split('\n').some((line) => line.startsWith('ticketera_circuit_state{') &&
      line.includes('lane="demo"') && line.includes('state="closed"') && line.endsWith(' 1'));
    if (closed) return;
    await delay(POLL_INTERVAL_MS);
  } while (Date.now() < deadline);
  throw new CheckFailure('El circuito de demo de pagos no se cerró a tiempo.');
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
  const headers = { 'idempotency-key': randomUUID() };
  const send = (status) => request(`/reservations/${id}/pay`, { method: 'POST', status, cookie, headers });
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
  if (reservation.id !== id || reservation.status !== 'PAYMENT_PENDING') {
    throw new CheckFailure('El inicio del pago no devolvió la reserva esperada en PAYMENT_PENDING.');
  }
}

async function waitForReservation(id, cookie, predicate, description, timeoutMs = PAYMENT_TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let last;
  do {
    last = await getReservation(id, cookie);
    if (predicate(last)) return last;
    await delay(POLL_INTERVAL_MS);
  } while (Date.now() < deadline);
  throw new CheckFailure(
    `Se agotó el tiempo esperando ${description} para ${id} ` +
    `(quedó en ${last.status}/${last.statusReason ?? 'sin motivo'}).`,
  );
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

let observer;
let eventId;
let buyer;
const failures = [];

try {
  await runCheck(1, 'Servicios de Compose y gateway listo', async () => {
    checkComposeServices();
    const response = await request('/health/ready');
    await response.body?.cancel();
  });

  await runCheck(2, 'Sesión de invitado y sesión para observar asientos', async () => {
    // Un único invitado se reutiliza en los cuatro escenarios (cada uno termina en un
    // estado final antes de pasar al siguiente) para no agotar RATE_LIMIT_GUEST.
    buyer = await loginGuest();
    observer = await login('bruno@demo.local', 'FIXED_USER_2_PASSWORD', readCredentials());
    eventId = catalog.events.find((event) => event.name === GALA_NAME)?.id;
    if (!eventId) throw new CheckFailure(`La semilla del catálogo no contiene ${GALA_NAME}.`);
  });

  await runCheck(3, 'Lentitud: cobro lento aprobado sin asientos inconsistentes', async () => {
    // Una corrida anterior, propia o de otro smoke, puede haberlo dejado abierto.
    await waitForDemoCircuitClosed();
    const faultKey = await setDemoFault(buyer.id, 'slow');
    try {
      const { id, seatIds } = await createHold(eventId, buyer.cookie);
      await pay(id, buyer.cookie);
      await waitForReservation(id, buyer.cookie, (r) => r.status === 'CONFIRMED', 'CONFIRMED tras un cobro lento', 30_000);
      await checkSeatStatus(eventId, observer.cookie, seatIds, 'sold');
      const attempts = checkPagosDatabase(`SELECT attempts FROM charges WHERE reservation_id = '${id}';`);
      if (attempts !== '3') {
        throw new CheckFailure(`Se esperaban 3 intentos de cobro lento en pagos_db y se registraron ${attempts || 'ninguno'}.`);
      }
    } finally {
      await clearDemoFault(faultKey);
    }
    checkInvariant();
  });

  await runCheck(4, 'Circuito: las fallas de la demo no frenan las compras normales', async () => {
    // Los cobros con falla y los normales usan circuitos distintos, compartidos por proceso y no
    // por comprador: se reutiliza el mismo invitado para las tres compras A/B/C.
    const faultKeyA = await setDemoFault(buyer.id, 'fail');
    try {
      const { id: idA, seatIds: seatsA } = await createHold(eventId, buyer.cookie);
      await pay(idA, buyer.cookie);
      const resultA = await waitForReservation(
        idA, buyer.cookie, (r) => r.status === 'CANCELLED', 'CANCELLED por gateway_error', 30_000,
      );
      if (resultA.statusReason !== 'payment_rejected' || resultA.paymentRejectionReason !== 'gateway_error') {
        throw new CheckFailure(
          `Se esperaba payment_rejected/gateway_error y se obtuvo ${resultA.statusReason}/${resultA.paymentRejectionReason}.`,
        );
      }
      await checkSeatStatus(eventId, observer.cookie, seatsA, 'available');
    } finally {
      await clearDemoFault(faultKeyA);
    }

    // B, sin falla: se aprueba de inmediato con el circuito de demo abierto.
    const { id: idB, seatIds: seatsB } = await createHold(eventId, buyer.cookie);
    await pay(idB, buyer.cookie);
    await waitForReservation(idB, buyer.cookie, (r) => r.status === 'CONFIRMED', 'CONFIRMED en la compra normal', 15_000);
    await checkSeatStatus(eventId, observer.cookie, seatsB, 'sold');

    // C, con falla otra vez: el circuito de demo sigue abierto y la rechaza.
    const faultKeyC = await setDemoFault(buyer.id, 'fail');
    try {
      const { id: idC, seatIds: seatsC } = await createHold(eventId, buyer.cookie);
      await pay(idC, buyer.cookie);
      const resultC = await waitForReservation(
        idC, buyer.cookie, (r) => r.status === 'CANCELLED', 'CANCELLED por circuit_open', 15_000,
      );
      if (resultC.statusReason !== 'payment_rejected' || resultC.paymentRejectionReason !== 'circuit_open') {
        throw new CheckFailure(
          `Se esperaba payment_rejected/circuit_open y se obtuvo ${resultC.statusReason}/${resultC.paymentRejectionReason}.`,
        );
      }
      await checkSeatStatus(eventId, observer.cookie, seatsC, 'available');
    } finally {
      await clearDemoFault(faultKeyC);
    }

    checkInvariant();
    // Los chequeos siguientes cobran con Lentitud, por el mismo circuito de demo.
    await waitForDemoCircuitClosed();
  });

  await runCheck(5, 'Pago tardío: reembolso exactamente una vez', async () => {
    const faultKey = await setDemoFault(buyer.id, 'slow');
    try {
      const { id, seatIds } = await createHold(eventId, buyer.cookie);
      await pay(id, buyer.cookie);
      expireReservationNow(id);
      const final = await waitForReservation(
        id, buyer.cookie,
        (r) => r.status === 'EXPIRED' && r.refundStatus === 'done',
        'EXPIRED con el reembolso hecho',
        60_000,
      );
      if (final.statusReason !== 'payment_expired') {
        throw new CheckFailure(`Se esperaba payment_expired y se obtuvo ${final.statusReason}.`);
      }
      await checkSeatStatus(eventId, observer.cookie, seatIds, 'available');
      const refundStatus = checkPagosDatabase(`
        SELECT status FROM refunds
        WHERE charge_id = (SELECT id FROM charges WHERE reservation_id = '${id}');
      `);
      if (refundStatus !== 'DONE') {
        throw new CheckFailure(`Se esperaba un reembolso DONE en pagos_db y se obtuvo ${refundStatus || 'ninguna fila'}.`);
      }
    } finally {
      await clearDemoFault(faultKey);
    }
    checkInvariant();
  });

  await runCheck(6, 'Reinicio de pagos a mitad de un intento', async () => {
    const faultKey = await setDemoFault(buyer.id, 'slow');
    try {
      const { id, seatIds } = await createHold(eventId, buyer.cookie);
      await pay(id, buyer.cookie);
      // El intento 1 espera hasta PASARELA_TIMEOUT_MS (2 s por defecto); reiniciar a mitad de camino.
      await delay(800);
      dockerCompose(['restart', 'pagos'], 'No se pudo reiniciar pagos');
      await waitForServiceHealthy('pagos', 4003);
      await waitForReservation(id, buyer.cookie, (r) => r.status === 'CONFIRMED', 'CONFIRMED tras el reinicio', 90_000);
      await checkSeatStatus(eventId, observer.cookie, seatIds, 'sold');
      const chargeCount = checkPagosDatabase(`SELECT count(*) FROM charges WHERE reservation_id = '${id}';`);
      if (chargeCount !== '1') {
        throw new CheckFailure(`Se esperaba un único cobro en pagos_db y se obtuvieron ${chargeCount}.`);
      }
    } finally {
      await clearDemoFault(faultKey);
    }
    checkInvariant();
  });
} catch (error) {
  failures.push(error.message);
} finally {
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
  console.log('SMOKE F4 OK');
}
