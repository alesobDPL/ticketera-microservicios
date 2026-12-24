import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import catalog from '../infra/seed/catalog.json' with { type: 'json' };

const ROOT = new URL('../', import.meta.url);
const BASE_URL = process.env.BASE_URL ?? 'http://127.0.0.1:4000';
const MAILPIT_URL = 'http://127.0.0.1:8025';
const RABBITMQ_API_URL = 'http://127.0.0.1:15672';
const HTTP_TIMEOUT_MS = 5_000;
const PAYMENT_TIMEOUT_MS = 90_000;
const TICKETS_TIMEOUT_MS = 90_000;
const EMAIL_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 500;
const REDELIVERY_SETTLE_MS = 5_000;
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

// Mismo patrón que checkUnpublishedCharge/checkInvariant de smoke-f3.mjs: la saga de
// reservas escribe reservation.confirmed en el outbox de reservas_db antes de publicarlo.
function queryReservasDb(sql) {
  const command = 'PGPASSWORD="$RESERVAS_DB_PASSWORD" psql -h localhost -U reservas -d reservas_db ' +
    '-X -qAt -v ON_ERROR_STOP=1 -c "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" -f - -c COMMIT';
  return dockerCompose(['exec', '-T', 'postgres', 'sh', '-c', command],
    'No se pudo consultar reservas_db', { input: sql });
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
  // F7 se reserva para el smoke de F2; otros smoke pueden haber dejado asientos vendidos.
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
  throw new CheckFailure(`Se esperaba ver los asientos ${seatIds.join(', ')} como ${expectedStatus}.`);
}

async function fetchTickets(reservationId, cookie) {
  const body = await readJson(await request(`/tickets?reservationId=${reservationId}`, { cookie }));
  if (!Array.isArray(body?.tickets)) throw new CheckFailure('La respuesta no trajo una lista de entradas.');
  return body.tickets;
}

async function waitForTickets(reservationId, cookie, expectedCount) {
  const deadline = Date.now() + TICKETS_TIMEOUT_MS;
  do {
    const tickets = await fetchTickets(reservationId, cookie);
    if (tickets.length === expectedCount) return tickets;
    if (tickets.length > expectedCount) {
      throw new CheckFailure(`Se esperaban ${expectedCount} entradas y aparecieron ${tickets.length}.`);
    }
    await delay(POLL_INTERVAL_MS);
  } while (Date.now() < deadline);
  throw new CheckFailure(`Se agotó el tiempo de espera de ${expectedCount} entradas para la reserva.`);
}

async function verifyTicket(id, qrPayload, cookie) {
  const body = await readJson(await request(`/tickets/${id}/verify`, {
    method: 'POST', cookie, body: { qrPayload },
  }));
  if (!body || typeof body.result !== 'string') {
    throw new CheckFailure('La respuesta de verificación no trajo un resultado.');
  }
  return body.result;
}

async function waitForEmailSent(reservationId, cookie) {
  const deadline = Date.now() + EMAIL_TIMEOUT_MS;
  do {
    const body = await readJson(await request(`/reservations/${reservationId}/email`, { cookie }));
    const email = body?.email;
    if (email?.status === 'SENT') return email;
    if (email?.status === 'FAILED') throw new CheckFailure('El correo de la reserva quedó en FAILED.');
    await delay(POLL_INTERVAL_MS);
  } while (Date.now() < deadline);
  throw new CheckFailure('Se agotó el tiempo de espera de un correo SENT para la reserva.');
}

async function countMailpitMessages(email) {
  const url = `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`;
  const body = await readJson(await fetchOk(url));
  if (!Array.isArray(body?.messages)) {
    throw new CheckFailure('La búsqueda en Mailpit no trajo una lista de mensajes.');
  }
  return body.messages.length;
}

function readConfirmedEnvelope(reservationId) {
  const rows = queryReservasDb(`
    SELECT payload::text FROM outbox
    WHERE type = 'reservation.confirmed'
      AND payload->'payload'->>'reservationId' = '${reservationId}';
  `);
  const lines = rows.split(/\r?\n/).filter((line) => line.length > 0);
  if (lines.length !== 1) {
    throw new CheckFailure(
      `Se esperaba un sobre de reservation.confirmed en el outbox y se obtuvieron ${lines.length}.`,
    );
  }
  try {
    return JSON.parse(lines[0]);
  } catch {
    throw new CheckFailure('No se pudo leer el sobre de reservation.confirmed del outbox.');
  }
}

async function publishEnvelope(envelope, credentials) {
  const user = process.env.RABBITMQ_USER ?? credentials.RABBITMQ_USER;
  const password = process.env.RABBITMQ_PASSWORD ?? credentials.RABBITMQ_PASSWORD;
  if (!user || !password) {
    throw new CheckFailure('Faltan las credenciales de RabbitMQ para republicar el sobre.');
  }
  const authorization = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
  const response = await fetchOk(`${RABBITMQ_API_URL}/api/exchanges/%2F/ticketera/publish`, {
    method: 'POST',
    headers: { authorization },
    body: {
      properties: {
        delivery_mode: 2,
        content_type: 'application/json',
        message_id: envelope.messageId,
      },
      routing_key: envelope.type,
      payload: JSON.stringify(envelope),
      payload_encoding: 'string',
    },
  });
  const result = await readJson(response);
  if (result?.routed !== true) {
    throw new CheckFailure('RabbitMQ no enrutó el sobre republicado a ninguna cola.');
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

const failures = [];
try {
  const buyer = await loginGuest();
  // Mismo patrón de correo que UsersRepository para un invitado: guest-<id>@demo.local.
  const buyerEmail = `guest-${buyer.id}@demo.local`;
  const eventId = catalog.events.find((event) => event.name === GALA_NAME)?.id;
  if (!eventId) throw new CheckFailure(`La semilla del catálogo no contiene ${GALA_NAME}.`);

  const reservationId = await runCheck(1, 'Compra con pago aprobado', async () => {
    const { id, seatIds } = await createHold(eventId, buyer.cookie);
    await pay(id, buyer.cookie);
    await waitForPayment(id, buyer.cookie, 'CONFIRMED');
    await checkSeatStatus(eventId, buyer.cookie, seatIds, 'sold');
    return id;
  });

  const tickets = await runCheck(2, 'Dos entradas emitidas', () => waitForTickets(reservationId, buyer.cookie, 2));

  await runCheck(3, 'Verificación de una entrada y su reintento', async () => {
    const [ticket] = tickets;
    if (typeof ticket?.qrPayload !== 'string') {
      throw new CheckFailure('La primera entrada no trajo un código QR.');
    }
    const first = await verifyTicket(ticket.id, ticket.qrPayload, buyer.cookie);
    if (first !== 'valid') {
      throw new CheckFailure(`Se esperaba valid en la primera verificación y se obtuvo ${first}.`);
    }
    const second = await verifyTicket(ticket.id, ticket.qrPayload, buyer.cookie);
    if (second !== 'already_used') {
      throw new CheckFailure(`Se esperaba already_used en la segunda verificación y se obtuvo ${second}.`);
    }
  });

  await runCheck(4, 'Correo confirmado', () => waitForEmailSent(reservationId, buyer.cookie));

  await runCheck(5, 'Correo en Mailpit', async () => {
    const count = await countMailpitMessages(buyerEmail);
    if (count !== 1) throw new CheckFailure(`Se esperaba 1 correo en Mailpit y se obtuvieron ${count}.`);
  });

  const envelope = await runCheck(6, 'Redespacho del mismo evento de confirmación', async () => {
    const original = readConfirmedEnvelope(reservationId);
    const credentials = readCredentials();
    await publishEnvelope(original, credentials);
    await publishEnvelope(original, credentials);
    return original;
  });
  void envelope;

  await runCheck(7, 'Sin duplicados tras redespachar', async () => {
    await delay(REDELIVERY_SETTLE_MS);
    const tickets = await fetchTickets(reservationId, buyer.cookie);
    if (tickets.length !== 2) {
      throw new CheckFailure(`Se esperaban 2 entradas tras redespachar y se obtuvieron ${tickets.length}.`);
    }
    const count = await countMailpitMessages(buyerEmail);
    if (count !== 1) {
      throw new CheckFailure(`Se esperaba 1 correo en Mailpit tras redespachar y se obtuvieron ${count}.`);
    }
  });
} catch (error) {
  failures.push(error.message);
}

if (failures.length) {
  console.error(failures.join(' '));
  process.exitCode = 1;
} else {
  console.log('SMOKE F5 OK');
}
