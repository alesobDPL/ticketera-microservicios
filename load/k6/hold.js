import { check } from 'k6';
import http from 'k6/http';
import { Counter, Trend } from 'k6/metrics';

const mode = __ENV.MODE || 'hold';
const loadUsers = Number(__ENV.LOAD_USERS || '100');
const baseUrl = __ENV.BASE_URL;
const eventId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a12';
const sessionCookie = 'ticketera_session';
const jsonHeaders = { 'Content-Type': 'application/json' };
const seatCount = 10;

if (mode !== 'hold' && mode !== 'release') throw new Error(`MODE inválido (${mode}).`);
if (!Number.isSafeInteger(loadUsers) || loadUsers < 1) throw new Error('LOAD_USERS debe ser un entero positivo.');

const holds201 = new Counter('holds_201');
const holds409 = new Counter('holds_409');
const holds5xx = new Counter('holds_5xx');
const holdDuration = new Trend('hold_duration', true);

export const options = {
  setupTimeout: '5m',
  maxRedirects: 0,
  summaryTrendStats: ['p(95)', 'p(99)'],
  scenarios: {
    [mode]: { executor: 'per-vu-iterations', vus: loadUsers, iterations: 1, maxDuration: '2m' },
  },
  thresholds: {
    checks: ['rate==1'],
    iterations: [`count==${loadUsers}`],
    ...(mode === 'hold' && { holds_201: ['count>0'], holds_5xx: ['count==0'] }),
  },
};

export function setup() {
  if (!baseUrl || !__ENV.LOAD_USERS_PASSWORD) {
    throw new Error('Se requieren BASE_URL y LOAD_USERS_PASSWORD para iniciar las sesiones de carga.');
  }
  const sessions = [];
  for (let index = 1; index <= loadUsers; index++) {
    const email = `load-${String(index).padStart(3, '0')}@demo.local`;
    const response = http.post(`${baseUrl}/auth/login`, JSON.stringify({
      email,
      password: __ENV.LOAD_USERS_PASSWORD,
    }), { headers: jsonHeaders });
    const session = response.cookies[sessionCookie]?.[0]?.value;
    if (response.status !== 200 || !session) {
      throw new Error(`No se obtuvo una sesión para ${email} (HTTP ${response.status}).`);
    }
    sessions.push(session);
  }
  return sessions;
}

function reservationFrom(response) {
  try {
    return response.json()?.reservation;
  } catch {
    return undefined;
  }
}

function hold(params) {
  const first = Math.floor(Math.random() * seatCount);
  const remaining = Math.floor(Math.random() * (seatCount - 1));
  const second = remaining < first ? remaining : remaining + 1;
  const seatIds = [`A${first + 1}`, `A${second + 1}`];
  const response = http.post(`${baseUrl}/reservations`, JSON.stringify({ eventId, seatIds }), {
    ...params,
    headers: jsonHeaders,
  });
  holds201.add(response.status === 201 ? 1 : 0);
  holds409.add(response.status === 409 ? 1 : 0);
  holds5xx.add(response.status >= 500 && response.status < 600 ? 1 : 0);
  holdDuration.add(response.timings.duration);

  if (!check(response, { 'POST responde 201 o 409': ({ status }) => status === 201 || status === 409 })) {
    console.error(`POST /reservations respondió HTTP ${response.status} al VU ${__VU}.`);
    return;
  }
  if (response.status === 409) return;

  const reservation = reservationFrom(response);
  const seats = Array.isArray(reservation?.seats) ? reservation.seats.map((seat) => seat?.seatId) : [];
  if (!check(reservation, {
    'El 201 devuelve la reserva con los asientos solicitados': (value) =>
      typeof value?.id === 'string' && value.id.length > 0 &&
      seats.length === seatIds.length && seatIds.every((seatId) => seats.includes(seatId)),
  })) return;

  console.info(`HOLD_OK ${JSON.stringify({ reservationId: reservation.id, seats })}`);
}

function release(params) {
  const active = http.get(`${baseUrl}/reservations/active?eventId=${eventId}`, params);
  if (!check(active, { 'GET active responde 200 o 404': ({ status }) => status === 200 || status === 404 })) {
    console.error(`No se pudo consultar la retención activa del VU ${__VU} (HTTP ${active.status}).`);
    return;
  }
  if (active.status === 404) return;

  const reservation = reservationFrom(active);
  if (!check(reservation, { 'La retención activa tiene id': (value) => typeof value?.id === 'string' && value.id.length > 0 })) {
    console.error(`La retención activa del VU ${__VU} llegó sin id.`);
    return;
  }

  const response = http.del(`${baseUrl}/reservations/${reservation.id}`, null, params);
  if (!check(response, { 'DELETE responde 204': ({ status }) => status === 204 })) {
    console.error(`No se pudo liberar la retención del VU ${__VU} (HTTP ${response.status}).`);
  }
}

export default function run(sessions) {
  const params = { cookies: { [sessionCookie]: { value: sessions[__VU - 1], replace: true } } };
  if (mode === 'hold') hold(params);
  else release(params);
}

export function handleSummary({ metrics }) {
  if (mode === 'release') return {};

  const duration = metrics.hold_duration?.values;
  const percentile = (key) => Number.isFinite(duration?.[key]) ? `${duration[key].toFixed(2)} ms` : 'sin muestras';
  return { stdout: [
    `holds_201: ${metrics.holds_201?.values.count ?? 0}`,
    `holds_409: ${metrics.holds_409?.values.count ?? 0}`,
    `holds_5xx: ${metrics.holds_5xx?.values.count ?? 0}`,
    `POST /reservations p95: ${percentile('p(95)')}`,
    `POST /reservations p99: ${percentile('p(99)')}`,
    `Rate limit subido para la prueba: ${__ENV.RATE_LIMIT_DETAIL || 'sin detalle'}`,
    '',
  ].join('\n') };
}
