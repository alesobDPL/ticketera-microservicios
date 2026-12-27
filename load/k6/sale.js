// «Se abrió la venta»: todos los usuarios parten juntos sobre un evento de 112 asientos.
import { check } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Trend } from 'k6/metrics';

const loadUsers = Number(__ENV.LOAD_USERS || '100');
const baseUrl = __ENV.BASE_URL;
const eventId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a12';
const sessionCookie = 'ticketera_session';
const jsonHeaders = { 'Content-Type': 'application/json' };
const maxAttempts = 5;
const maxSeatsPerUser = 4;

if (!Number.isSafeInteger(loadUsers) || loadUsers < 1) throw new Error('LOAD_USERS debe ser un entero positivo.');

const holds201 = new Counter('holds_201');
const holds409 = new Counter('holds_409');
const holds5xx = new Counter('holds_5xx');
const seatReads5xx = new Counter('seat_reads_5xx');
const holdDuration = new Trend('hold_duration', true);

export const options = {
  setupTimeout: '10m',
  maxRedirects: 0,
  summaryTrendStats: ['p(95)', 'p(99)'],
  scenarios: {
    sale: { executor: 'per-vu-iterations', vus: loadUsers, iterations: 1, maxDuration: '5m' },
  },
  // Los 5xx no hacen fallar la medición: se publican en el informe.
  thresholds: {
    checks: ['rate==1'],
    iterations: [`count==${loadUsers}`],
    holds_201: ['count>0'],
  },
};

// Las sesiones se inician aquí, fuera de la medición.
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
      throw new Error(`No se obtuvo una sesión para la cuenta de carga ${index} (HTTP ${response.status}).`);
    }
    sessions.push(session);
  }
  return sessions;
}

const is5xx = (status) => status >= 500 && status < 600;

function jsonFrom(response) {
  try {
    return response.json();
  } catch {
    return undefined;
  }
}

// Asientos libres, o `undefined` si la lectura no respondió 200.
function readFreeSeats(params) {
  const response = http.get(`${baseUrl}/events/${eventId}/seats`, params);
  seatReads5xx.add(is5xx(response.status) ? 1 : 0);
  if (!check(response, { 'GET seats responde 200 o 5xx': ({ status }) => status === 200 || is5xx(status) })) {
    console.error(`GET seats respondió HTTP ${response.status} al VU ${__VU}.`);
  }
  if (response.status !== 200) return undefined;
  return jsonFrom(response).seats.filter(({ status }) => status === 'available').map(({ seatId }) => seatId);
}

// Entre 1 y 4 asientos libres al azar.
function pickSeats(free) {
  const wanted = Math.min(free.length, 1 + Math.floor(Math.random() * maxSeatsPerUser));
  const pool = free.slice();
  return Array.from({ length: wanted }, () => pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
}

// Devuelve `true` cuando el usuario terminó: con su retención o sin nada más que intentar.
function attempt(params) {
  const free = readFreeSeats(params);
  if (!free) return false;
  if (!free.length) return true;

  const seatIds = pickSeats(free);
  const response = http.post(`${baseUrl}/reservations`, JSON.stringify({ eventId, seatIds }), {
    ...params,
    headers: jsonHeaders,
  });
  holds201.add(response.status === 201 ? 1 : 0);
  holds409.add(response.status === 409 ? 1 : 0);
  holds5xx.add(is5xx(response.status) ? 1 : 0);
  holdDuration.add(response.timings.duration);

  if (!check(response, {
    'POST responde 201, 409 o 5xx': ({ status }) => status === 201 || status === 409 || is5xx(status),
  })) {
    console.error(`POST /reservations respondió HTTP ${response.status} al VU ${__VU}.`);
    return true;
  }
  if (response.status === 409) return jsonFrom(response)?.error?.code !== 'seats_unavailable';
  if (response.status !== 201) return false;

  const atMs = Date.now() - exec.scenario.startTime;
  const reservation = jsonFrom(response)?.reservation;
  const seats = Array.isArray(reservation?.seats) ? reservation.seats.map((seat) => seat?.seatId) : [];
  if (check(reservation, {
    'El 201 devuelve la reserva con los asientos solicitados': (value) =>
      typeof value?.id === 'string' && value.id.length > 0 &&
      seats.length === seatIds.length && seatIds.every((seatId) => seats.includes(seatId)),
  })) {
    console.info(`HOLD_OK ${JSON.stringify({ reservationId: reservation.id, seats, atMs })}`);
  }
  return true;
}

export default function run(sessions) {
  const params = { cookies: { [sessionCookie]: { value: sessions[__VU - 1], replace: true } } };
  for (let attempts = 0; attempts < maxAttempts; attempts++) {
    if (attempt(params)) return;
  }
}

export function handleSummary({ metrics }) {
  const count = (name) => metrics[name]?.values.count ?? 0;
  const duration = metrics.hold_duration?.values;
  const percentile = (key) => (Number.isFinite(duration?.[key]) ? Number(duration[key].toFixed(2)) : null);
  const summary = {
    holds201: count('holds_201'),
    holds409: count('holds_409'),
    holds5xx: count('holds_5xx'),
    seatReads5xx: count('seat_reads_5xx'),
    p95Ms: percentile('p(95)'),
    p99Ms: percentile('p(99)'),
  };
  return { stdout: [`holds_201: ${summary.holds201}`, `SALE_SUMMARY ${JSON.stringify(summary)}`, ''].join('\n') };
}
