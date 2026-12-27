/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS: corre dentro del contenedor de Kuma. */
// Corre dentro del contenedor de Uptime Kuma (`pnpm kuma:setup`): crea la cuenta y los monitores
// que falten. Usa la API interna por socket.io, sin garantía entre versiones: por eso la imagen va
// fijada en compose.yaml. Nunca imprime la contraseña ni el token de la sesión.
const { createRequire } = require('node:module');
const config = require('./monitors.json');

// socket.io-client es el que ya trae la imagen; el repo no suma esa dependencia.
const { io } = createRequire('/app/package.json')('socket.io-client');

const KUMA_URL = 'http://127.0.0.1:3001';
const TIMEOUT_MS = 20_000;
const { KUMA_USER: username, KUMA_PASSWORD: password } = process.env;

/** El servidor registra sus eventos antes de atender nada de lo que llegue tras `info`. */
function connect() {
  const socket = io(KUMA_URL, { transports: ['websocket'], reconnection: false });
  return new Promise((resolve, reject) => {
    const fail = () => {
      socket.close();
      reject(new Error('No se pudo conectar con Uptime Kuma.'));
    };
    const timer = setTimeout(fail, TIMEOUT_MS);
    socket.once('connect_error', () => {
      clearTimeout(timer);
      fail();
    });
    socket.once('info', () => {
      clearTimeout(timer);
      resolve(socket);
    });
  });
}

async function call(socket, event, ...args) {
  try {
    return await socket.timeout(TIMEOUT_MS).emitWithAck(event, ...args);
  } catch {
    throw new Error(`Uptime Kuma no respondió al evento ${event}.`);
  }
}

function requireOk(response, action) {
  if (!response?.ok) throw new Error(`${action} (${response?.msg ?? 'sin motivo'}).`);
}

async function configure(socket) {
  let monitors = {};
  socket.on('monitorList', (list) => {
    monitors = list;
  });

  if (await call(socket, 'needSetup')) {
    requireOk(await call(socket, 'setup', username, password), 'No se pudo crear la cuenta');
    console.log('Cuenta creada.');
  } else {
    console.log('La cuenta ya existía.');
  }
  requireOk(await call(socket, 'login', { username, password, token: '' }),
    'La cuenta existente no admite KUMA_USER/KUMA_PASSWORD');

  // La lista llega por el evento `monitorList` antes que la respuesta.
  requireOk(await call(socket, 'getMonitorList'), 'No se pudo leer los monitores');
  const existing = new Set(Object.values(monitors).map((monitor) => monitor.name));
  const missing = config.monitors.filter((monitor) => !existing.has(monitor.name));

  for (const { name, url } of missing) {
    requireOk(await call(socket, 'add', {
      type: 'http',
      name,
      url,
      method: 'GET',
      interval: config.interval,
      retryInterval: config.interval,
      maxretries: config.maxretries,
      maxredirects: 10,
      accepted_statuscodes: ['200-299'],
      notificationIDList: {},
      conditions: [],
      kafkaProducerBrokers: [],
      kafkaProducerSaslOptions: { mechanism: 'None' },
      rabbitmqNodes: [],
    }), `No se pudo crear el monitor ${name}`);
  }
  console.log(`Monitores creados: ${missing.length}; ya existían: ${config.monitors.length - missing.length}.`);
}

async function main() {
  if (!username || !password) throw new Error('Faltan KUMA_USER y KUMA_PASSWORD en el contenedor.');
  const socket = await connect();
  try {
    await configure(socket);
  } finally {
    socket.close();
  }
}

main().catch((error) => {
  console.log(error.message);
  process.exitCode = 1;
});
