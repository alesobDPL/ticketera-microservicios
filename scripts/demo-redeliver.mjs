// Reentrega un mensaje ya publicado para ver que su consumidor lo ignora (consumidor idempotente).
// Uso: pnpm demo:redeliver [messageId]. Nunca imprime el payload ni las credenciales.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';

const ROOT = new URL('../', import.meta.url);
const RABBITMQ_API_URL = 'http://127.0.0.1:15672';
const HTTP_TIMEOUT_MS = 5_000;
const DUPLICATE_TIMEOUT_MS = 10_000;
const POLL_INTERVAL_MS = 500;
const LOGS_MAX_BUFFER = 64 * 1024 * 1024;
const LIST_LIMIT = 10;
const DUPLICATE_LOG = 'duplicado ignorado';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const composeEnvArgs = existsSync(new URL('.env', ROOT)) || process.env.COMPOSE_ENV_FILES
  ? []
  : ['--env-file', '.env.example'];

// Servicios que escriben en su outbox.
const SOURCES = [
  { database: 'reservas_db', role: 'reservas', passwordVariable: 'RESERVAS_DB_PASSWORD' },
  { database: 'pagos_db', role: 'pagos', passwordVariable: 'PAGOS_DB_PASSWORD' },
];

// Según los bindings que declara cada servicio. reservation.cancelled y
// reservation.expired no tienen consumidor.
const CONSUMERS = new Map([
  ['payments.charge', 'pagos'],
  ['payments.refund', 'pagos'],
  ['payment.approved', 'reservas'],
  ['payment.rejected', 'reservas'],
  ['payment.refunded', 'reservas'],
  ['reservation.confirmed', 'entradas-avisos'],
  ['reservation.demo_expired', 'entradas-avisos'],
]);

class CheckFailure extends Error {}

function dockerCompose(args, operation, { input, timeout = 30_000 } = {}) {
  const result = spawnSync('docker', ['compose', ...composeEnvArgs, ...args], {
    cwd: ROOT, input, timeout, encoding: 'utf8', maxBuffer: LOGS_MAX_BUFFER,
  });
  if (result.error || result.status !== 0) {
    const detail = result.error?.code ?? `código de salida ${result.status}`;
    throw new CheckFailure(`${operation} (${detail}). ¿Está la pila de compose levantada?`);
  }
  return result.stdout.trim();
}

// Cada fila sale como una línea JSON. El SQL solo puede interpolar valores ya validados.
function queryOutbox({ database, role, passwordVariable }, sql) {
  const command = `PGPASSWORD="$${passwordVariable}" psql -h localhost -U ${role} -d ${database} ` +
    '-X -qAt -v ON_ERROR_STOP=1 -c "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" -f - -c COMMIT';
  return dockerCompose(['exec', '-T', 'postgres', 'sh', '-c', command],
    `No se pudo consultar ${database}`, { input: sql })
    .split(/\r?\n/)
    .filter((line) => line.length > 0)
    .map((line) => ({ ...JSON.parse(line), database }));
}

function listMessages() {
  const messages = SOURCES.flatMap((source) => queryOutbox(source, `
    SELECT json_build_object(
      'id', id, 'type', type, 'createdAt', extract(epoch from created_at), 'published', published_at IS NOT NULL)
    FROM outbox ORDER BY created_at DESC LIMIT ${LIST_LIMIT};
  `))
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, LIST_LIMIT);
  if (messages.length === 0) {
    console.log('Todavía no hay mensajes en el outbox. Haz una compra y vuelve a intentarlo.');
    return;
  }
  console.log(`Últimos ${messages.length} mensajes (messageId, type, base de origen, consumidor):`);
  for (const { id, type, database, published } of messages) {
    const pending = published ? '' : '  (sin publicar)';
    console.log(`${id}  ${type.padEnd(24)}  ${database.padEnd(11)}  ${CONSUMERS.get(type) ?? 'sin consumidor'}${pending}`);
  }
  console.log('Para reentregar uno: pnpm demo:redeliver <messageId>');
}

// messageId debe llegar validado como UUID.
function findMessage(messageId) {
  for (const source of SOURCES) {
    const [message] = queryOutbox(source, `
      SELECT json_build_object(
        'type', type, 'published', published_at IS NOT NULL, 'envelope', payload)
      FROM outbox WHERE id = '${messageId}';
    `);
    if (message) return message;
  }
  throw new CheckFailure(`No existe ningún mensaje ${messageId} en el outbox de reservas_db ni de pagos_db.`);
}

function readCredentials() {
  const file = existsSync(new URL('.env', ROOT)) ? '.env' : '.env.example';
  let values;
  try {
    values = parseEnv(readFileSync(new URL(file, ROOT), 'utf8'));
  } catch {
    throw new CheckFailure(`No se pudieron leer las credenciales de ${file}.`);
  }
  const user = process.env.RABBITMQ_USER ?? values.RABBITMQ_USER;
  const password = process.env.RABBITMQ_PASSWORD ?? values.RABBITMQ_PASSWORD;
  if (!user || !password) {
    throw new CheckFailure('Faltan las credenciales de RabbitMQ para republicar el mensaje.');
  }
  return { user, password };
}

// Publica el sobre con las mismas propiedades que el relé del outbox.
async function publishEnvelope(envelope, { user, password }) {
  const authorization = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
  let response;
  let result;
  try {
    response = await fetch(`${RABBITMQ_API_URL}/api/exchanges/%2F/ticketera/publish`, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({
        properties: {
          delivery_mode: 2,
          content_type: 'application/json',
          message_id: envelope.messageId,
          type: envelope.type,
          headers: {
            'message-id': envelope.messageId,
            type: envelope.type,
            'x-correlation-id': envelope.correlationId,
          },
        },
        routing_key: envelope.type,
        payload: JSON.stringify(envelope),
        payload_encoding: 'string',
      }),
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    result = response.ok ? await response.json() : undefined;
  } catch {
    throw new CheckFailure('No se pudo usar la API de administración de RabbitMQ.');
  }
  if (!response.ok) {
    throw new CheckFailure(`La API de administración de RabbitMQ respondió HTTP ${response.status}.`);
  }
  if (result?.routed !== true) {
    throw new CheckFailure('RabbitMQ no enrutó el mensaje republicado a ninguna cola.');
  }
}

function duplicateLines(consumer, messageId, since) {
  return dockerCompose(['logs', '--no-log-prefix', '--no-color', '--since', since, consumer],
    `No se pudieron leer los logs de ${consumer}`)
    .split(/\r?\n/)
    .filter((line) => line.includes(messageId) && line.includes(DUPLICATE_LOG));
}

async function redeliver(messageId) {
  const { type, published, envelope, database } = findMessage(messageId);
  if (!published) {
    throw new CheckFailure(`El mensaje ${messageId} aún no se ha publicado (published_at nulo).`);
  }
  const consumer = CONSUMERS.get(type);
  if (!consumer) {
    throw new CheckFailure(`El tipo ${type} no tiene consumidor: no hay duplicado que observar.`);
  }
  const credentials = readCredentials();

  console.log(`messageId:     ${messageId}`);
  console.log(`type:          ${type}`);
  console.log(`base de origen: ${database}`);
  console.log(`consumidor:    ${consumer}`);

  // La marca sale del reloj del contenedor, que es el mismo de los logs. Se cuentan las
  // líneas previas para que una reentrega anterior en el mismo segundo no valga como esta.
  const since = dockerCompose(['exec', '-T', consumer, 'date', '-u', '+%Y-%m-%dT%H:%M:%SZ'],
    `El consumidor ${consumer} no responde`);
  const previous = duplicateLines(consumer, messageId, since).length;
  await publishEnvelope(envelope, credentials);
  console.log(`Mensaje republicado. Esperando "${DUPLICATE_LOG}" en los logs de ${consumer}...`);

  const deadline = Date.now() + DUPLICATE_TIMEOUT_MS;
  do {
    const lines = duplicateLines(consumer, messageId, since);
    if (lines.length > previous) {
      console.log(lines.at(-1));
      return;
    }
    await delay(POLL_INTERVAL_MS);
  } while (Date.now() < deadline);
  throw new CheckFailure(
    `Se agotó la espera de ${DUPLICATE_TIMEOUT_MS / 1000} s sin ver "${DUPLICATE_LOG}" en ${consumer}. ` +
    'Revisa que esté sano y que LOG_LEVEL permita los registros info.',
  );
}

try {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    listMessages();
  } else {
    // Validar antes de cualquier consulta: el valor termina dentro del SQL.
    if (args.length !== 1 || !UUID.test(args[0])) {
      throw new CheckFailure('El argumento debe ser un único messageId con formato UUID.');
    }
    await redeliver(args[0].toLowerCase());
  }
} catch (error) {
  // Un error inesperado no se muestra entero: podría arrastrar parte del sobre.
  console.error(error instanceof CheckFailure ? error.message : 'Error inesperado al reentregar el mensaje.');
  process.exitCode = 1;
}
