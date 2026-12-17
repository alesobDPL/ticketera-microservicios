import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import catalog from '../infra/seed/catalog.json' with { type: 'json' };

const BASE_URL = 'http://127.0.0.1:4000';
const HTTP_TIMEOUT_MS = 5_000;
const GALA_NAME = 'Gala de Verano';
const JAZZ_NAME = 'Noche de Jazz en el Puerto';
const SMOKE_SEAT = 'F7';
const SESSION_COOKIE = 'ticketera_session=';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

async function checkReady(url) {
  const response = await fetchOk(url);
  await response.body?.cancel();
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
      return parseEnv(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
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

function readReservationId(body) {
  const id = body?.reservation?.id;
  if (!UUID.test(id ?? '')) throw new CheckFailure('La respuesta no trajo un identificador válido de reserva.');
  return id;
}

async function releaseHold(id, cookie) {
  await request(`/reservations/${id}`, { method: 'DELETE', status: 204, cookie });
}

async function releaseActiveHold(activePath, cookie) {
  const response = await request(activePath, { status: [200, 404], cookie });
  if (response.status === 404) {
    await response.body?.cancel();
    return;
  }
  await releaseHold(readReservationId(await readJson(response)), cookie);
}

async function checkEvents() {
  const body = await readJson(await request('/events'));
  if (!Array.isArray(body?.events) || body.events.length !== 4) {
    throw new CheckFailure('Se esperaban cuatro eventos de GET /events.');
  }
  const jazz = body.events.filter((event) => event?.name === JAZZ_NAME);
  if (jazz.length !== 1 || jazz[0].availability !== 'sold_out') {
    throw new CheckFailure(`Se esperaba que ${JAZZ_NAME} apareciera una vez con disponibilidad sold_out.`);
  }
  const otherEvents = body.events.filter((event) => event?.name !== JAZZ_NAME);
  if (!otherEvents.every((event) => ['available', 'few_left', 'sold_out'].includes(event?.availability))) {
    throw new CheckFailure('Se esperaba un chip de disponibilidad para cada uno de los otros tres eventos.');
  }
}

async function checkGuest() {
  const response = await request('/auth/guest', { method: 'POST', status: 201 });
  const cookie = readSessionCookie(response);
  await response.body?.cancel();
  const me = await readJson(await request('/me', { cookie }));
  if (me?.user?.type !== 'guest') {
    throw new CheckFailure('Se esperaba un usuario de tipo guest de GET /me con la sesión de invitado.');
  }
}

async function checkSeatStatus(eventId, cookie, expectedStatus) {
  const path = `/events/${eventId}/seats`;
  const body = await readJson(await request(path, { cookie }));
  const seat = Array.isArray(body?.seats) && body.seats.find((entry) => entry?.seatId === SMOKE_SEAT);
  if (seat?.status !== expectedStatus) {
    const outcome = seat ? `el estado fue ${seat.status}` : 'el asiento no apareció en el mapa';
    throw new CheckFailure(`Se esperaba que Bruno viera ${SMOKE_SEAT} como ${expectedStatus} y ${outcome}.`);
  }
}

async function createHold(eventId, cookie, status = 201) {
  const response = await request('/reservations', {
    method: 'POST', status, cookie, body: { eventId, seatIds: [SMOKE_SEAT] },
  });
  return readJson(response);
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

let pendingHold;
try {
  await runCheck(1, 'Readiness de gateway, eventos y reservas', async () => {
    await checkReady(`${BASE_URL}/health/ready`);
    await checkReady('http://127.0.0.1:4001/health/ready');
    await checkReady('http://127.0.0.1:4002/health/ready');
  });

  const { ana, bruno, eventId, activePath } = await runCheck(2, 'Login fijo y limpieza de Gala', async () => {
    const credentials = readCredentials();
    const ana = await login('ana@demo.local', 'FIXED_USER_1_PASSWORD', credentials);
    const bruno = await login('bruno@demo.local', 'FIXED_USER_2_PASSWORD', credentials);
    if (ana.id === bruno.id || ana.cookie === bruno.cookie) {
      throw new CheckFailure('Se esperaban dos sesiones de usuarios distintos para Ana y Bruno.');
    }
    const eventId = catalog.events.find((event) => event.name === GALA_NAME)?.id;
    if (!eventId) throw new CheckFailure(`La semilla del catálogo no contiene ${GALA_NAME}.`);
    const activePath = `/reservations/active?eventId=${eventId}`;
    await releaseActiveHold(activePath, ana.cookie);
    await releaseActiveHold(activePath, bruno.cookie);
    return { ana, bruno, eventId, activePath };
  });

  await runCheck(3, 'Disponibilidad del catálogo', checkEvents);
  await runCheck(4, 'Sesión de invitado', checkGuest);

  const anaHoldId = await runCheck(5, 'Retención y conflicto en F7 de Gala', async () => {
    const id = readReservationId(await createHold(eventId, ana.cookie));
    pendingHold = { id, cookie: ana.cookie };
    await checkSeatStatus(eventId, bruno.cookie, 'held');
    const conflict = await createHold(eventId, bruno.cookie, 409);
    if (conflict?.error?.code !== 'seats_unavailable') {
      throw new CheckFailure('Se esperaba el error seats_unavailable al intentar que Bruno retuviera F7.');
    }
    return id;
  });

  await runCheck(6, 'Aislamiento de reservas', async () => {
    const reservationPath = `/reservations/${anaHoldId}`;
    const options = { status: 404, cookie: bruno.cookie, headers: { 'x-user-id': ana.id } };
    for (const [method, path] of [['GET', reservationPath], ['DELETE', reservationPath], ['GET', activePath]]) {
      const response = await request(path, { ...options, method });
      await response.body?.cancel();
    }
  });

  await runCheck(7, 'Liberación y nueva retención de F7', async () => {
    await releaseHold(anaHoldId, ana.cookie);
    pendingHold = undefined;
    await checkSeatStatus(eventId, bruno.cookie, 'available');
    const id = readReservationId(await createHold(eventId, bruno.cookie));
    pendingHold = { id, cookie: bruno.cookie };
    await releaseHold(id, bruno.cookie);
    pendingHold = undefined;
  });

  console.log('SMOKE F2 OK');
} catch (error) {
  let message = error.message;
  if (pendingHold) {
    try {
      await releaseHold(pendingHold.id, pendingHold.cookie);
    } catch {
      message += ' Falló además la limpieza de la retención creada por el smoke.';
    }
  }
  console.error(message);
  process.exitCode = 1;
}
