// Comprueba con la pila arriba que Uptime Kuma marca caído un servicio detenido y luego recuperado.
// Uso: pnpm kuma:setup y después pnpm smoke:kuma. Detiene y vuelve a arrancar eventos.
// Nunca imprime credenciales.
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import config from '../infra/uptime-kuma/monitors.json' with { type: 'json' };
import { CheckFailure, dockerCompose, requireSuccess, root } from './lib/load-stack.mjs';

const HTTP_TIMEOUT_MS = 10_000;
const POLL_INTERVAL_MS = 1_000;
const ALL_UP_TIMEOUT_MS = 90_000;
const DOWN_TIMEOUT_MS = 60_000;
const STOPPED = 'eventos';
const UP = 1;
const DOWN = 0;
const names = config.monitors.map((monitor) => monitor.name);

// La misma precedencia que Compose: el entorno gana; después .env y, si no existe, .env.example.
function readSettings() {
  for (const file of ['.env', '.env.example']) {
    try {
      return { ...parseEnv(readFileSync(new URL(file, root), 'utf8')), ...process.env };
    } catch (error) {
      if (error?.code !== 'ENOENT' || file === '.env.example') {
        throw new CheckFailure(`No se pudieron leer las credenciales de ${file}.`);
      }
    }
  }
}

const settings = readSettings();
const metricsUrl = `http://127.0.0.1:${settings.KUMA_HOST_PORT || 3001}/metrics`;

/** Estado de cada monitor esperado según `monitor_status`; `undefined` si todavía no informa. */
async function readStatuses() {
  const credentials = Buffer.from(`${settings.KUMA_USER}:${settings.KUMA_PASSWORD}`).toString('base64');
  let response;
  let body;
  try {
    response = await fetch(metricsUrl, {
      headers: { authorization: `Basic ${credentials}` },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
    body = await response.text();
  } catch {
    throw new CheckFailure(`Uptime Kuma no responde en ${metricsUrl}. Ejecuta antes pnpm kuma:setup.`);
  }
  if (response.status !== 200) {
    throw new CheckFailure(`Se esperaba HTTP 200 de ${metricsUrl} y se recibió HTTP ${response.status}. ` +
      'Revisa KUMA_USER y KUMA_PASSWORD y ejecuta antes pnpm kuma:setup.');
  }

  const series = new Map(names.map((name) => [name, []]));
  for (const line of body.split('\n')) {
    const [, labels, value] = line.match(/^monitor_status\{(.*)\} (\d+)$/) ?? [];
    const name = labels?.match(/(?:^|,)monitor_name="([^"]*)"/)?.[1];
    series.get(name)?.push(Number(value));
  }
  const repeated = names.filter((name) => series.get(name).length > 1);
  if (repeated.length) throw new CheckFailure(`Hay monitores duplicados: ${repeated.join(', ')}.`);
  return new Map(names.map((name) => [name, series.get(name)[0]]));
}

function summarize(statuses) {
  return names.map((name) => `${name}=${statuses.get(name) ?? 'sin dato'}`).join(', ');
}

async function waitForStatuses(predicate, timeoutMs, description, start = Date.now()) {
  for (;;) {
    const statuses = await readStatuses();
    const elapsed = Date.now() - start;
    if (predicate(statuses) && elapsed <= timeoutMs) return { statuses, elapsed: `${(elapsed / 1000).toFixed(1)} s` };
    if (elapsed >= timeoutMs) {
      throw new CheckFailure(`Se agotó el tiempo (${timeoutMs / 1000} s) esperando ${description}. ` +
        `Último estado: ${summarize(statuses)}.`);
    }
    await delay(POLL_INTERVAL_MS);
  }
}

const allUp = (statuses) => names.every((name) => statuses.get(name) === UP);

function checkOthersUp(statuses) {
  if (!names.every((name) => name === STOPPED || statuses.get(name) === UP) || statuses.get(STOPPED) !== DOWN) {
    throw new CheckFailure(`Se esperaba solo ${STOPPED} en 0. Estado: ${summarize(statuses)}.`);
  }
}

function compose(args, operation) {
  requireSuccess(dockerCompose(args, { timeout: 60_000 }), operation);
}

async function run() {
  await waitForStatuses(allUp, ALL_UP_TIMEOUT_MS, 'todos los monitores en 1');
  console.log(`Paso 1 OK: ${names.length} monitores en 1.`);

  try {
    const start = Date.now();
    compose(['stop', STOPPED], `No se pudo detener ${STOPPED}`);
    const down = await waitForStatuses((statuses) => statuses.get(STOPPED) === DOWN,
      DOWN_TIMEOUT_MS, `${STOPPED} en 0`, start);
    checkOthersUp(down.statuses);
    // Una vuelta más de los monitores: los demás se consultaron ya con el servicio detenido.
    await delay((config.interval + 5) * 1000);
    checkOthersUp(await readStatuses());
    console.log(`Paso 2 OK: ${STOPPED} en 0 a los ${down.elapsed} y los demás en 1.`);
  } finally {
    compose(['start', STOPPED], `No se pudo volver a arrancar ${STOPPED}`);
  }

  const recovered = await waitForStatuses(allUp, ALL_UP_TIMEOUT_MS, `${STOPPED} otra vez en 1`);
  console.log(`Paso 3 OK: ${STOPPED} en 1 ${recovered.elapsed} después de arrancarlo.`);
}

try {
  await run();
  console.log('SMOKE KUMA OK');
} catch (error) {
  console.error(error instanceof CheckFailure ? error.message : 'El smoke terminó por un error inesperado.');
  process.exitCode = 1;
}
