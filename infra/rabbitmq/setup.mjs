// Crea un usuario de RabbitMQ por servicio con los permisos mínimos. Usa la API de administración y
// se puede repetir sin efectos. Nunca imprime contraseñas, tampoco al fallar.
import { setTimeout as delay } from 'node:timers/promises';

const API_URL = process.env.RABBITMQ_API_URL ?? 'http://rabbitmq:15672';
const VHOST = '%2F';
const API_TIMEOUT_MS = 60_000;
const REQUEST_TIMEOUT_MS = 5_000;
const RETRY_INTERVAL_MS = 1_000;
// Las contraseñas van dentro de la URL AMQP de cada servicio.
const URL_SAFE = /^[A-Za-z0-9]+$/;

// RabbitMQ busca la expresión en cualquier parte del nombre: sin anclar, permitiría de más.
const only = (...patterns) => `^(${patterns.join('|')})$`;
const NOTHING = '^$';
const EXCHANGE = 'ticketera';
const TRACES_EXCHANGE = 'demo.traces';
// Con las mismas propiedades que declara packages/messaging: si no, fallaría la declaración del servicio.
const EXCHANGES = [
  { name: EXCHANGE, type: 'topic', durable: true },
  { name: TRACES_EXCHANGE, type: 'topic', durable: false },
];
const TRACES = 'demo\\.traces';
const TEMPORARY_QUEUE = 'amq\\.gen-.+';
const owned = (service) => `${service}\\..+`;
const telemetryKeys = (service) => only(`(trace|heartbeat)\\.${service}`);
const PAYMENT_RESULTS = 'payment\\.(approved|rejected|refunded)';
const PAYMENT_COMMANDS = 'payments\\.(charge|charge\\.demo|refund)';

/** Solo publica su propia telemetría. */
function emitter(name, passwordVariable) {
  return {
    name,
    passwordVariable,
    configure: only(TRACES),
    write: only(TRACES),
    read: NOTHING,
    keys: { publish: NOTHING, receive: NOTHING },
    traces: { publish: telemetryKeys(name), receive: NOTHING },
  };
}

/** Publica en `ticketera` y consume sus propias colas. */
function participant(name, passwordVariable, keys) {
  const all = only(EXCHANGE, TRACES, owned(name));
  return {
    name,
    passwordVariable,
    configure: all,
    write: all,
    read: only(EXCHANGE, owned(name)),
    keys,
    traces: { publish: telemetryKeys(name), receive: NOTHING },
  };
}

const USERS = [
  {
    // Solo escucha la telemetría, en una cola temporal que nombra el servidor.
    name: 'gateway',
    passwordVariable: 'GATEWAY_MQ_PASSWORD',
    configure: only(TRACES, TEMPORARY_QUEUE),
    write: only(TEMPORARY_QUEUE),
    read: only(TRACES, TEMPORARY_QUEUE),
    keys: { publish: NOTHING, receive: NOTHING },
    traces: { publish: NOTHING, receive: only('#') },
  },
  emitter('eventos', 'EVENTOS_MQ_PASSWORD'),
  emitter('pasarela-simulada', 'PASARELA_MQ_PASSWORD'),
  participant('reservas', 'RESERVAS_MQ_PASSWORD', {
    publish: only(PAYMENT_COMMANDS, 'reservation\\.[a-z_]+'),
    receive: only(PAYMENT_RESULTS),
  }),
  participant('pagos', 'PAGOS_MQ_PASSWORD', {
    publish: only(PAYMENT_RESULTS),
    receive: only(PAYMENT_COMMANDS),
  }),
  {
    // Declara `ticketera` y liga su cola, pero no publica en él.
    name: 'entradas-avisos',
    passwordVariable: 'ENTRADAS_MQ_PASSWORD',
    configure: only(EXCHANGE, TRACES, owned('entradas-avisos')),
    write: only(TRACES, owned('entradas-avisos')),
    read: only(EXCHANGE, owned('entradas-avisos')),
    keys: { publish: NOTHING, receive: only('reservation\\.(confirmed|demo_expired)') },
    traces: { publish: telemetryKeys('entradas-avisos'), receive: NOTHING },
  },
];

class SetupFailure extends Error {}

function checkEnvironment() {
  const passwords = USERS.map(({ passwordVariable }) => passwordVariable);
  const missing = ['RABBITMQ_USER', 'RABBITMQ_PASSWORD', ...passwords].filter((name) => !process.env[name]);
  if (missing.length) throw new SetupFailure(`Faltan variables de entorno: ${missing.join(', ')}.`);
  const invalid = passwords.filter((name) => !URL_SAFE.test(process.env[name]));
  if (invalid.length) {
    throw new SetupFailure(`Estas variables solo admiten letras y números: ${invalid.join(', ')}.`);
  }
}

function callApi(method, path, body) {
  const credentials = `${process.env.RABBITMQ_USER}:${process.env.RABBITMQ_PASSWORD}`;
  return fetch(`${API_URL}/api/${path}`, {
    method,
    headers: {
      authorization: `Basic ${Buffer.from(credentials).toString('base64')}`,
      'content-type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

// El puerto AMQP puede abrir antes que la API de administración.
async function waitForApi() {
  const deadline = Date.now() + API_TIMEOUT_MS;
  for (;;) {
    let status;
    try {
      const response = await callApi('GET', 'whoami');
      await response.body?.cancel();
      status = response.status;
    } catch {
      status = undefined;
    }
    if (status === 200) return;
    if (status === 401) {
      throw new SetupFailure('La API de RabbitMQ rechazó RABBITMQ_USER y RABBITMQ_PASSWORD.');
    }
    if (Date.now() >= deadline) throw new SetupFailure('La API de RabbitMQ no respondió a tiempo.');
    await delay(RETRY_INTERVAL_MS);
  }
}

// El error solo nombra la ruta y el código: el cuerpo lleva la contraseña.
async function put(path, body) {
  const response = await callApi('PUT', path, body);
  await response.body?.cancel();
  if (!response.ok) throw new SetupFailure(`RabbitMQ respondió HTTP ${response.status} a PUT ${path}.`);
}

async function createUser({ name, passwordVariable, configure, write, read, keys, traces }) {
  // Sin etiquetas: el usuario no entra a la administración.
  await put(`users/${name}`, { password: process.env[passwordVariable], tags: '' });
  await put(`permissions/${VHOST}/${name}`, { configure, write, read });
  // Un exchange sin permiso por clave las admite todas: se fijan los dos.
  for (const [exchange, { publish, receive }] of [[EXCHANGE, keys], [TRACES_EXCHANGE, traces]]) {
    await put(`topic-permissions/${VHOST}/${name}`, { exchange, write: publish, read: receive });
  }
}

try {
  checkEnvironment();
  await waitForApi();
  // La API solo acepta permisos por clave sobre un exchange que ya existe.
  for (const { name, ...options } of EXCHANGES) await put(`exchanges/${VHOST}/${name}`, options);
  for (const user of USERS) await createUser(user);
  console.log(`Usuarios de RabbitMQ listos: ${USERS.map(({ name }) => name).join(', ')}.`);
} catch (error) {
  console.error(error instanceof SetupFailure ? error.message : 'No se pudieron crear los usuarios de RabbitMQ.');
  process.exitCode = 1;
}
