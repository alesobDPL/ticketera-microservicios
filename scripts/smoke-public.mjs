// Comprueba una demo publicada usando solo pedidos públicos: sin Docker, sin SSH y sin dependencias.
// Uso: PUBLIC_URL=https://… pnpm smoke:public. ALLOWED_PORTS=5432,… excluye del paso 9 puertos de otro
// proyecto del mismo servidor. Crea 5 invitados y agota el cupo de la IP. Nunca imprime cookies.
import { randomInt, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { connect } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

const HTTP_TIMEOUT_MS = 10_000;
const PORT_TIMEOUT_MS = 5_000;
const POLL_INTERVAL_MS = 500;
const PURCHASE_TIMEOUT_MS = 60_000;
const STATE_DEADLINE_MS = 5_000;
// El circuito de demo se cierra solo 60 s después de abrirse.
const CIRCUIT_CLOSED_TIMEOUT_MS = 75_000;
const AFTER_FAILURE_MS = 15_000;
const GUEST_LIMIT = 5;
const GUEST_WINDOW_S = 600;
const GUEST_WINDOW_MARGIN_S = 150;
const WRITE_LIMIT = 30;
const WRITE_WINDOW_S = 60;
const WRITE_WINDOW_MARGIN_S = 15;
const CLOSED_PORTS = [3000, 4000, 4001, 4002, 4003, 4004, 4010, 5432, 5433, 5672, 6379, 6380, 8025, 1025,
  9464, 15672];
const SERVICES = ['gateway', 'eventos', 'reservas', 'pagos', 'entradas-avisos', 'pasarela-simulada'];
const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-frame-options': 'DENY',
};
const SESSION_COOKIE = 'ticketera_session';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class CheckFailure extends Error {}

function fail(message) {
  throw new CheckFailure(message);
}

// --- Pedidos ---

let site;
let allowedPorts;
let clockOffsetMs = 0;
const openStreams = new Set();
const guests = [];

function describeNetworkError(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'un tiempo de espera agotado';
  const code = error?.cause?.code ?? error?.code;
  if (/CERT|SIGNATURE|TLS|SSL/.test(code ?? '')) return `un certificado no válido (${code})`;
  return code ? `un error de red (${code})` : 'un error de red';
}

async function send(url, { method = 'GET', body, cookie, headers } = {}) {
  const requestHeaders = new Headers(headers);
  if (body !== undefined) requestHeaders.set('content-type', 'application/json');
  if (cookie) requestHeaders.set('cookie', cookie);
  try {
    const response = await fetch(url, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    const text = await response.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = undefined;
    }
    return { method, path: new URL(url).pathname, status: response.status, headers: response.headers, text, data };
  } catch (error) {
    fail(`${method} ${url} terminó en ${describeNetworkError(error)}.`);
  }
}

function api(path, options) {
  return send(`${site.origin}${path}`, options);
}

function describeResponse(response) {
  const code = response.data?.error?.code;
  return `HTTP ${response.status}${typeof code === 'string' ? ` (${code})` : ''}`;
}

function expectResponse(response, status, code, context = '') {
  if (response.status !== status || (code && response.data?.error?.code !== code)) {
    const expected = `HTTP ${status}${code ? ` (${code})` : ''}`;
    fail(`${context}${response.method} ${response.path}: se esperaba ${expected} y llegó ${describeResponse(response)}.`);
  }
  return response;
}

async function waitUntil(check, timeoutMs, description) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() >= deadline) {
      const what = typeof description === 'function' ? description() : description;
      fail(`Se agotó el tiempo (${Math.round(timeoutMs / 1000)} s) esperando ${what}.`);
    }
    await delay(POLL_INTERVAL_MS);
  }
}

// --- Ventanas fijas de los límites, según el reloj del servidor ---

function serverTime(response) {
  const time = Date.parse(response.headers.get('date') ?? '');
  return Number.isNaN(time) ? Date.now() + clockOffsetMs : time;
}

function windowOf(response, seconds) {
  return Math.floor(serverTime(response) / 1000 / seconds);
}

async function waitForWindow(seconds, marginSeconds, label) {
  const left = seconds - (Math.floor((Date.now() + clockOffsetMs) / 1000) % seconds);
  if (left >= marginSeconds) return;
  console.log(`Quedan ${left} s de la ventana del límite de ${label}: se espera ${left + 2} s a la siguiente.`);
  await delay((left + 2) * 1000);
}

// --- Invitados, asientos y compras ---

function readSessionCookie(response) {
  const line = response.headers.getSetCookie().find((entry) => entry.startsWith(`${SESSION_COOKIE}=`));
  const pair = line?.split(';', 1)[0];
  if (!pair || pair.length <= SESSION_COOKIE.length + 1) {
    fail(`La respuesta de ${response.path} no trajo la cookie de sesión.`);
  }
  return { pair, attributes: line.split(';').slice(1).map((part) => part.trim().toLowerCase()) };
}

const guestWindows = new Set();

async function createGuest() {
  const response = await api('/api/auth/guest', { method: 'POST' });
  if (response.status === 429) {
    const seconds = response.headers.get('retry-after') ?? '?';
    fail(`El límite de invitados llegó tras ${guests.length} en esta corrida y se esperaban ${GUEST_LIMIT}. ` +
      `Tu IP ya había gastado parte del cupo o el límite es más estricto; espera ${seconds} s y repite.`);
  }
  expectResponse(response, 201);
  const cookie = readSessionCookie(response);
  const guest = { id: response.data?.user?.id, cookie: cookie.pair, attributes: cookie.attributes, holds: [] };
  guests.push(guest);
  guestWindows.add(windowOf(response, GUEST_WINDOW_S));
  return guest;
}

let eventId;

async function availableSeats(user, id = eventId) {
  const response = expectResponse(await api(`/api/events/${id}/seats`, { cookie: user.cookie }), 200);
  if (!Array.isArray(response.data?.seats)) fail('La respuesta no trajo un mapa de asientos.');
  return response.data.seats.filter((seat) => seat.status === 'available').map((seat) => seat.seatId);
}

async function chooseEvent(user) {
  const response = expectResponse(await api('/api/events', { cookie: user.cookie }), 200);
  const events = (response.data?.events ?? []).filter((event) => event.availability !== 'sold_out');
  events.sort((a, b) => Number(b.featured) - Number(a.featured));
  for (const event of events) {
    if ((await availableSeats(user, event.id)).length >= 12) return event.id;
  }
  fail('No hay un evento con 12 asientos libres para hacer las pruebas.');
}

// Elegir al azar evita chocar con otros visitantes de la demo.
function pickSeats(seats, count) {
  if (seats.length < count) fail(`No quedan ${count} asientos libres en el evento.`);
  const pool = [...seats];
  return Array.from({ length: count }, () => pool.splice(randomInt(pool.length), 1)[0]);
}

async function requestHold(user, seatIds) {
  const response = await api('/api/reservations', {
    method: 'POST', cookie: user.cookie, body: { eventId, seatIds },
  });
  const id = response.data?.reservation?.id;
  // Se anota cualquier retención creada, también las que no debieron crearse, para soltarla al final.
  if (response.status === 201 && UUID.test(id ?? '')) user.holds.push(id);
  return response;
}

async function createHold(user) {
  const response = expectResponse(await requestHold(user, pickSeats(await availableSeats(user), 1)), 201);
  if (response.data?.reservation?.status !== 'HELD') fail('Se esperaba una reserva HELD.');
  return response.data.reservation.id;
}

async function pay(id, user) {
  const headers = { 'idempotency-key': randomUUID() };
  const attempt = () => api(`/api/reservations/${id}/pay`, { method: 'POST', cookie: user.cookie, headers });
  let response = await attempt();
  if (response.status === 429) {
    // Con una falla activa, la demo acepta un cobro cada pocos segundos por comprador.
    const seconds = Number(response.headers.get('retry-after')) || 10;
    await delay((seconds + 1) * 1000);
    response = await attempt();
  }
  expectResponse(response, 202);
}

async function getReservation(id, user) {
  const response = expectResponse(await api(`/api/reservations/${id}`, { cookie: user.cookie }), 200);
  return response.data?.reservation ?? fail('La respuesta no trajo la reserva.');
}

async function waitForPayment(id, user, timeoutMs = PURCHASE_TIMEOUT_MS) {
  let last;
  return waitUntil(async () => {
    last = await getReservation(id, user);
    return last.status === 'PAYMENT_PENDING' ? undefined : last;
  }, timeoutMs, () => `el resultado del pago (quedó en ${last.status})`);
}

function describeReservation(reservation) {
  const reason = reservation.paymentRejectionReason ?? reservation.statusReason;
  return reason ? `${reservation.status}/${reason}` : reservation.status;
}

// --- Consola en vivo ---

async function openStream(user) {
  const controller = new AbortController();
  const connectTimer = setTimeout(() => controller.abort(), STATE_DEADLINE_MS);
  let response;
  try {
    response = await fetch(`${site.origin}/api/demo/stream`, {
      headers: { cookie: user.cookie, accept: 'text/event-stream' },
      redirect: 'manual',
      signal: controller.signal,
    });
  } catch (error) {
    fail(`No se pudo abrir /api/demo/stream: se obtuvo ${describeNetworkError(error)}.`);
  } finally {
    clearTimeout(connectTimer);
  }
  if (response.status !== 200) {
    controller.abort();
    fail(`GET /api/demo/stream: se esperaba HTTP 200 y llegó HTTP ${response.status}.`);
  }

  const stream = { states: [], ended: false };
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
        if (!data) continue;
        const event = JSON.parse(data);
        if (event.type === 'state') stream.states.push({ at: Date.now(), state: event.state });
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

function summarize(state) {
  if (!state) return 'ninguno';
  const rows = state.services.map((row) => `${row.service}=${row.health}${row.breaker ? `/${row.breaker}` : ''}`);
  return `${rows.join(', ')}, rabbitmq=${state.rabbitmq.health}`;
}

function waitForState(stream, predicate, timeoutMs, description, from = stream.states.length) {
  return waitUntil(() => {
    const found = stream.states.slice(from).find(predicate);
    if (!found && stream.ended) fail('El stream de la consola se cerró antes de tiempo.');
    return found;
  }, timeoutMs, () => `${description}. Último estado: ${summarize(stream.states.at(-1)?.state)}`);
}

function downServices(state) {
  const down = SERVICES.filter(
    (service) => !state.services.some((row) => row.service === service && row.health === 'up'));
  return state.rabbitmq.health === 'up' ? down : [...down, 'rabbitmq'];
}

function breakerOf(state) {
  return state.services.filter((row) => row.service === 'pagos').map((row) => row.breaker);
}

function isClosed({ state }) {
  const breakers = breakerOf(state);
  return breakers.length > 0 && breakers.every((breaker) => breaker === 'closed');
}

// --- Pasos ---

let guestA;
let consoleA;

async function checkHttps() {
  if (site.protocol !== 'https:') {
    fail('PUBLIC_URL usa http://: la demo publicada exige HTTPS con un certificado válido.');
  }
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    fail('NODE_TLS_REJECT_UNAUTHORIZED=0 apaga la comprobación del certificado: quítela.');
  }
  const home = expectResponse(await api('/'), 200);
  clockOffsetMs = serverTime(home) - Date.now();
  for (const [name, expected] of Object.entries(SECURITY_HEADERS)) {
    const actual = home.headers.get(name);
    if (actual !== expected) fail(`La cabecera ${name} debe ser "${expected}" y es ${actual === null ? 'inexistente' : `"${actual}"`}.`);
  }
  const hsts = home.headers.get('strict-transport-security');
  if (!/^max-age=\d+(;|$)/i.test(hsts ?? '')) fail('Falta la cabecera Strict-Transport-Security con max-age.');

  const notes = ['certificado válido', `cabeceras presentes (HSTS ${hsts})`];
  if (site.port === '') {
    const plain = await send(`http://${site.hostname}/`);
    const header = plain.headers.get('location');
    const location = header ? URL.parse(header, `http://${site.hostname}/`) : null;
    if (![301, 302, 307, 308].includes(plain.status) || location?.protocol !== 'https:' ||
      location.hostname !== site.hostname) {
      fail(`http://${site.hostname}/ debe redirigir a https:// y respondió HTTP ${plain.status}` +
        `${location ? ` hacia ${location.protocol}//${location.host}` : ''}.`);
    }
    notes.push('http:// redirige a https://');
  } else {
    notes.push(`redirección de http:// omitida (el puerto ${site.port} no es 443)`);
  }
  if (process.env.NODE_EXTRA_CA_CERTS) notes.push('con la raíz adicional de NODE_EXTRA_CA_CERTS');
  return notes.join('; ');
}

async function checkClosed() {
  expectResponse(await api('/api/auth/login', {
    method: 'POST', body: { email: 'smoke@demo.local', password: 'no-es-una-clave' },
  }), 404, undefined, 'El login con contraseña no está apagado. ');
  expectResponse(await api('/api/metrics'), 404, undefined, 'Las métricas están expuestas. ');
  const page = expectResponse(await api('/login'), 200);
  // El botón de invitado confirma que se mira la página de entrada y no un error.
  if (!page.text.includes('Entrar como demo')) fail('/login no muestra la página de entrada esperada.');
  if (/(type|name)\s*=\s*["']?password/i.test(page.text)) fail('/login trae el formulario de contraseña.');
  return 'login 404, métricas 404 y /login sin formulario de contraseña';
}

async function checkSession() {
  await waitForWindow(GUEST_WINDOW_S, GUEST_WINDOW_MARGIN_S, 'invitados');
  guestA = await createGuest();
  const missing = ['Secure', 'HttpOnly', 'SameSite=Lax']
    .filter((attribute) => !guestA.attributes.includes(attribute.toLowerCase()));
  if (missing.length) fail(`A la cookie de sesión le falta: ${missing.join(', ')}.`);
  return 'cookie con Secure, HttpOnly y SameSite=Lax';
}

async function checkConsole() {
  const start = Date.now();
  consoleA = await openStream(guestA);
  const first = await waitForState(consoleA, () => true, STATE_DEADLINE_MS, 'el primer estado', 0);
  if (first.at - start > STATE_DEADLINE_MS) fail('El primer estado de la consola tardó más de 5 s.');
  // Separados en el tiempo: dos estados que llegan juntos no prueban que la consola sea en vivo.
  const isNext = ({ at }) => at - first.at >= 500 && at - first.at <= STATE_DEADLINE_MS;
  await waitForState(consoleA, isNext, STATE_DEADLINE_MS, 'un segundo estado en los 5 s siguientes', 0);
  const ready = await waitForState(consoleA,
    (entry) => isNext(entry) && downServices(entry.state).length === 0,
    Math.max(0, first.at + STATE_DEADLINE_MS - Date.now()), 'los 6 servicios y rabbitmq en up', 0);
  return `primer estado en ${((first.at - start) / 1000).toFixed(1)} s, otro ` +
    `${((ready.at - first.at) / 1000).toFixed(1)} s después con los 6 servicios y rabbitmq en up`;
}

async function checkPurchase() {
  eventId = await chooseEvent(guestA);
  const id = await createHold(guestA);
  await pay(id, guestA);
  const result = await waitForPayment(id, guestA);
  if (result.status !== 'CONFIRMED') fail(`La compra de A quedó ${describeReservation(result)}.`);
  let tickets;
  await waitUntil(async () => {
    const response = expectResponse(await api(`/api/tickets?reservationId=${id}`, { cookie: guestA.cookie }), 200);
    tickets = response.data?.tickets ?? [];
    return tickets.length > 0;
  }, PURCHASE_TIMEOUT_MS, 'la entrada de A');
  if (!tickets.every((ticket) => ticket.qrImage?.startsWith('data:image/png;base64,') &&
    ticket.qrPayload?.startsWith('TKT1.') && ticket.demoExpired === false)) {
    fail('La entrada de A no trae un QR válido.');
  }
  return 'A quedó CONFIRMED y su entrada trae el QR';
}

async function setFault(user, mode) {
  if (mode !== 'none') user.fault = true;
  const response = expectResponse(await api('/api/demo/faults', {
    method: 'POST', cookie: user.cookie, body: { mode },
  }), 200);
  if (response.data?.fault?.mode !== mode) fail(`No quedó guardado el modo de falla ${mode}.`);
  if (mode === 'none') user.fault = false;
}

// Devuelve false si el circuito de demo ya estaba abierto y la falla de B no llegó a probar nada.
async function failureDoesNotSpread(holdA, guestB) {
  await waitForState(consoleA, isClosed, CIRCUIT_CLOSED_TIMEOUT_MS, 'el circuito cerrado antes de la falla');
  await setFault(guestB, 'fail');
  const holdB = await createHold(guestB);
  const mark = consoleA.states.length;
  await pay(holdB, guestB);
  const resultB = await waitForPayment(holdB, guestB);
  const rejectedAt = Date.now();
  if (resultB.status !== 'CANCELLED' || resultB.statusReason !== 'payment_rejected') {
    fail(`«Hacer fallar pagos» no rechazó el pago de B: quedó ${describeReservation(resultB)}.`);
  }
  if (resultB.paymentRejectionReason === 'circuit_open') return false;
  if (resultB.paymentRejectionReason !== 'gateway_error') {
    fail(`Se esperaba gateway_error en el pago de B y quedó ${describeReservation(resultB)}.`);
  }

  await pay(holdA, guestA);
  const resultA = await waitForPayment(holdA, guestA,
    Math.max(0, rejectedAt + AFTER_FAILURE_MS - Date.now()));
  if (resultA.status !== 'CONFIRMED') {
    fail(`La falla de B afectó la compra de A, que quedó ${describeReservation(resultA)}.`);
  }
  const elapsed = Date.now() - rejectedAt;
  if (elapsed > AFTER_FAILURE_MS) fail('La compra de A tardó más de 15 s tras la falla de B.');
  // Sin un circuito abierto, la compra de A no probaría nada.
  await waitForState(consoleA, ({ state }) => breakerOf(state).some((breaker) => breaker !== 'closed' && breaker),
    8_000, 'ver abierto el circuito que abrió la falla de B', mark);
  return `B rechazado (gateway_error) con el circuito abierto y A CONFIRMED ${(elapsed / 1000).toFixed(1)} s después`;
}

async function checkForeignFailure() {
  const guestB = await createGuest();
  // La retención de A se crea antes, para que solo le quede pagar en cuanto falle B.
  const holdA = await createHold(guestA);
  // Otro visitante pudo abrir el circuito de demo justo antes: se repite una vez.
  const note = await failureDoesNotSpread(holdA, guestB) || await failureDoesNotSpread(holdA, guestB);
  if (!note) fail('El pago con falla de B salió circuit_open dos veces: no se pudo provocar la falla.');
  await setFault(guestB, 'none');
  return note;
}

async function checkHoarding() {
  const guestC = await createGuest();
  await waitForWindow(WRITE_WINDOW_S, WRITE_WINDOW_MARGIN_S, 'escrituras');
  const seats = await availableSeats(guestC);
  const seven = pickSeats(seats, 7);
  const [first, second] = pickSeats(seats.filter((seat) => !seven.includes(seat)), 2);
  const writes = [];
  const write = async (request) => {
    const response = await request();
    writes.push(response);
    return response;
  };

  expectResponse(await write(() => requestHold(guestC, seven)), 400, 'invalid_request', 'Retener 7 asientos. ');
  expectResponse(await write(() => requestHold(guestC, [first])), 201);
  expectResponse(await write(() => requestHold(guestC, [second])), 409, 'active_hold_exists',
    'Segunda retención en el mismo evento. ');
  // Se suelta antes de agotar el cupo de escrituras, que también cuenta el borrado.
  expectResponse(await write(() => api(`/api/reservations/${guestC.holds[0]}`, {
    method: 'DELETE', cookie: guestC.cookie,
  })), 204);
  guestC.holds.length = 0;

  // Pedidos de 7 asientos: se rechazan sin crear nada y cuentan como escritura.
  while (writes.length <= WRITE_LIMIT && writes.at(-1).status !== 429) {
    await write(() => requestHold(guestC, seven));
  }
  const last = writes.at(-1);
  if (last.status !== 429 || writes.length !== WRITE_LIMIT + 1) {
    const crossed = windowOf(writes[0], WRITE_WINDOW_S) !== windowOf(last, WRITE_WINDOW_S);
    const outcome = last.status === 429 ? `el 429 llegó en la escritura ${writes.length}` :
      `hubo ${writes.length} escrituras seguidas sin 429`;
    fail(`Se esperaba 429 en la escritura ${WRITE_LIMIT + 1} del minuto y ${outcome}.` +
      `${crossed ? ' La ventana del límite cambió a mitad: repite la prueba.' : ''}`);
  }
  expectResponse(last, 429, 'rate_limited');
  return `7 asientos: 400; segunda retención: 409 active_hold_exists; escritura ${writes.length}: 429 rate_limited`;
}

// Direcciones de un rango reservado para pruebas, distintas en cada corrida.
function fakeIp() {
  return `198.${18 + randomInt(2)}.${randomInt(256)}.${1 + randomInt(254)}`;
}

async function checkClientIp() {
  while (guests.length < GUEST_LIMIT) await createGuest();
  const blocked = await api('/api/auth/guest', { method: 'POST' });
  if (guestWindows.size !== 1 || windowOf(blocked, GUEST_WINDOW_S) !== [...guestWindows][0]) {
    fail('La ventana del límite de invitados cambió a mitad de la corrida: repite la prueba.');
  }
  expectResponse(blocked, 429, 'rate_limited', `El sexto invitado de la misma IP. `);
  for (const forged of [fakeIp(), `${fakeIp()}, ${fakeIp()}`]) {
    expectResponse(await api('/api/auth/guest', { method: 'POST', headers: { 'x-forwarded-for': forged } }),
      429, 'rate_limited', 'Un x-forwarded-for inventado consiguió otro cupo. ');
  }
  return '5 invitados y 429 en el sexto, también con x-forwarded-for inventado';
}

// Devuelve 'open', 'closed' o el código del error que impidió comprobarlo.
function probePort(address, port) {
  return new Promise((resolve) => {
    const socket = connect({ host: address, port });
    const finish = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(PORT_TIMEOUT_MS, () => finish('closed'));
    socket.once('connect', () => finish('open'));
    socket.once('error', (error) =>
      finish(['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH'].includes(error.code) ? 'closed' : error.code));
  });
}

async function checkPorts() {
  const host = site.hostname.replace(/^\[|\]$/g, '');
  let addresses;
  try {
    addresses = await lookup(host, { all: true });
  } catch (error) {
    fail(`No se pudo resolver ${host} (${error.code}).`);
  }
  const ports = CLOSED_PORTS.filter((port) => !allowedPorts.includes(port));
  const open = [];
  for (const { address } of addresses) {
    // Si ni el puerto público responde, «cerrado» no significaría nada.
    const control = await probePort(address, Number(site.port || 443));
    if (control !== 'open') fail(`No se pudo comprobar ${address}: su puerto HTTPS no responde (${control}).`);
    const results = await Promise.all(ports.map((port) => probePort(address, port)));
    results.forEach((result, index) => {
      if (result === 'open') open.push(`${ports[index]} (${address})`);
      else if (result !== 'closed') fail(`No se pudo comprobar el puerto ${ports[index]} de ${address} (${result}).`);
    });
  }
  if (open.length) fail(`Puertos abiertos: ${open.join(', ')}.`);
  const excluded = allowedPorts.length ? `; excluidos por ALLOWED_PORTS: ${allowedPorts.join(', ')}` : '';
  return `sin conexión a ${ports.join(', ')} en ${addresses.map((entry) => entry.address).join(', ')}${excluded}`;
}

function isLocal(hostname) {
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname) || hostname.endsWith('.localhost');
}

// --- Ejecución ---

let cleaning;

// Apaga las fallas y suelta las retenciones de los invitados de esta corrida.
function cleanUp() {
  cleaning ??= (async () => {
    for (const stream of [...openStreams]) await stream.close();
    for (const guest of guests) {
      try {
        if (guest.fault) await setFault(guest, 'none');
        if (!eventId) continue;
        const active = await api(`/api/reservations/active?eventId=${eventId}`, { cookie: guest.cookie });
        const held = active.data?.reservation?.status === 'HELD' ? [active.data.reservation.id] : [];
        for (const id of new Set([...guest.holds, ...held])) {
          const release = () => api(`/api/reservations/${id}`, { method: 'DELETE', cookie: guest.cookie });
          let response = await release();
          if (response.status === 429) {
            const seconds = Number(response.headers.get('retry-after')) || WRITE_WINDOW_S;
            console.log(`Se espera ${seconds + 1} s para soltar una retención.`);
            await delay((seconds + 1) * 1000);
            response = await release();
          }
          // 404 y 409: ya no estaba retenida.
          if (![204, 404, 409].includes(response.status)) {
            console.error(`Aviso: no se soltó una retención (${describeResponse(response)}); vence en 10 min.`);
          }
        }
      } catch (error) {
        const detail = error instanceof CheckFailure ? error.message : 'error inesperado';
        console.error(`Aviso: la limpieza no terminó: ${detail}`);
      }
    }
  })();
  return cleaning;
}

function readSettings() {
  const raw = process.env.PUBLIC_URL;
  const url = raw ? URL.parse(raw) : null;
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
    url.pathname !== '/' || url.search || url.hash) {
    fail('Indique PUBLIC_URL con el origen del sitio, por ejemplo https://demo.ejemplo.cl.');
  }
  const ports = (process.env.ALLOWED_PORTS ?? '').split(',').map((part) => part.trim()).filter(Boolean);
  if (!ports.every((part) => /^\d+$/.test(part) && Number(part) >= 1 && Number(part) <= 65535)) {
    fail('ALLOWED_PORTS debe ser una lista de puertos separados por comas.');
  }
  return { url, ports: ports.map(Number) };
}

async function main() {
  ({ url: site, ports: allowedPorts } = readSettings());
  console.log(`smoke:public contra ${site.origin}`);
  console.log(`Aviso: crea ${GUEST_LIMIT} invitados y agota el cupo de invitados de esta IP por 10 minutos.`);
  const steps = [
    ['HTTPS', checkHttps],
    ['Cerrado', checkClosed],
    ['Sesión', checkSession],
    ['Consola', checkConsole],
    ['Compra', checkPurchase],
    ['Falla ajena', checkForeignFailure],
    ['Acaparamiento', checkHoarding],
    ['IP real', checkClientIp],
    ['Puertos', checkPorts, () => isLocal(site.hostname) && 'sitio local; se comprueba contra el servidor'],
  ];
  const skipped = [];
  for (const [index, [name, step, skip]] of steps.entries()) {
    const number = index + 1;
    const reason = skip?.();
    if (reason) {
      skipped.push(number);
      console.log(`Paso ${number} OMITIDO (${name}): ${reason}.`);
      continue;
    }
    try {
      console.log(`Paso ${number} OK (${name}): ${await step()}.`);
    } catch (error) {
      // Un error inesperado puede llevar cabeceras en su mensaje: no se muestra.
      const detail = error instanceof CheckFailure ? error.message : `Error inesperado (${error?.name}).`;
      fail(`Paso ${number} FALLÓ (${name}). ${detail}`);
    }
  }
  console.log(`smoke:public OK: ${steps.length - skipped.length} de ${steps.length} pasos en verde` +
    `${skipped.length ? `; omitido: ${skipped.join(', ')}` : ''}.`);
}

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.once(signal, () => void cleanUp().finally(() => process.exit(code)));
}

try {
  await main();
} catch (error) {
  console.error(error instanceof CheckFailure ? error.message : `Error inesperado (${error?.name}).`);
  process.exitCode = 1;
} finally {
  await cleanUp();
}
