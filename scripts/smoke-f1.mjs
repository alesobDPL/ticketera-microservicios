import { spawnSync } from 'node:child_process';

const HTTP_TIMEOUT_MS = 5_000;
const LOG_TIMEOUT_MS = 3_000;
const LOG_RETRY_MS = 500;
const LOG_SERVICES = ['gateway', 'eventos'];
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

async function fetchOk(url) {
  let response;
  try {
    response = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    });
  } catch (error) {
    throw new CheckFailure(`Se esperaba HTTP 200 de ${url} y se obtuvo ${describeHttpFailure(error)}.`);
  }
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new CheckFailure(`Se esperaba HTTP 200 de ${url} y se recibió HTTP ${response.status}.`);
  }
  return response;
}

async function checkReady(url) {
  const response = await fetchOk(url);
  await response.body?.cancel();
}

async function checkEvents() {
  const response = await fetchOk('http://localhost:4000/events');
  let body;
  try {
    body = await response.json();
  } catch (error) {
    const outcome = error instanceof SyntaxError ? 'un cuerpo sin JSON válido' : describeHttpFailure(error);
    throw new CheckFailure(`Se esperaban 4 eventos en JSON y se obtuvo ${outcome}.`);
  }
  if (!Array.isArray(body?.events)) {
    throw new CheckFailure('Se esperaba un arreglo events con 4 eventos y se recibió un cuerpo sin ese arreglo.');
  }
  if (body.events.length !== 4) {
    throw new CheckFailure(`Se esperaban 4 eventos en events y se recibieron ${body.events.length}.`);
  }

  const correlationId = response.headers.get('x-correlation-id');
  if (!UUID.test(correlationId ?? '')) {
    const outcome = correlationId === null ? 'la cabecera estaba ausente' : 'la cabecera tenía un formato inválido';
    throw new CheckFailure(`Se esperaba una cabecera x-correlation-id con forma de UUID y ${outcome}.`);
  }
  return correlationId;
}

function dockerCompose(args, timeout) {
  return spawnSync('docker', ['compose', ...args], {
    encoding: 'utf8',
    timeout,
    maxBuffer: 16 * 1024 * 1024,
  });
}

function describeDockerResult(result) {
  switch (result.error?.code) {
    case 'ENOENT': return 'docker no está disponible en el PATH';
    case 'ETIMEDOUT': return 'Docker agotó el tiempo de espera';
    case 'ENOBUFS': return 'la salida de Docker superó el límite de lectura';
  }
  if (result.error || result.status === null) return 'Docker terminó sin código de salida';
  return `Docker salió con código ${result.status}`;
}

function findLogServices(output, correlationId) {
  const found = new Set();
  for (const line of output.split(/\r?\n/)) {
    let entry;
    try {
      entry = JSON.parse(line.replace(/^[\w.-]+\s+\|\s*/, ''));
    } catch {
      continue;
    }
    if (entry?.correlationId === correlationId) found.add(entry.service);
  }
  return found;
}

async function checkLogs(correlationId) {
  const deadline = performance.now() + LOG_TIMEOUT_MS;
  let outcome = 'no se pudieron leer los logs';
  let remaining = deadline - performance.now();
  while (remaining > 0) {
    const result = dockerCompose(['logs', '--no-color', ...LOG_SERVICES], Math.ceil(remaining));
    if (!result.error && result.status === 0) {
      const found = findLogServices(result.stdout, correlationId);
      const missing = LOG_SERVICES.filter((service) => !found.has(service));
      if (missing.length === 0) return;
      outcome = `faltaron líneas coincidentes de ${missing.join(' y ')}`;
    } else {
      outcome = describeDockerResult(result);
    }

    remaining = deadline - performance.now();
    if (remaining <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(LOG_RETRY_MS, remaining)));
    remaining = deadline - performance.now();
  }
  throw new CheckFailure(`Se esperaba el correlation id ${correlationId} en los logs de gateway y eventos y ${outcome}.`);
}

function queryDatabase(database) {
  const query = `PGPASSWORD="$EVENTOS_DB_PASSWORD" psql -h localhost -U eventos -d ${database} -c "select 1"`;
  return dockerCompose(['exec', '-T', 'postgres', 'sh', '-c', query], HTTP_TIMEOUT_MS);
}

function checkDatabaseIsolation() {
  const denied = queryDatabase('gateway_db');
  const hasPermissionDenied = `${denied.stdout ?? ''}\n${denied.stderr ?? ''}`.includes('permission denied');
  if (denied.error || denied.status === null || denied.status === 0 || !hasPermissionDenied) {
    const outcome = describeDockerResult(denied);
    const missing = !denied.error && denied.status !== null && !hasPermissionDenied ? ' y la salida no contenía ese texto' : '';
    throw new CheckFailure(`Se esperaba que eventos recibiera permission denied al consultar gateway_db. ${outcome}${missing}.`);
  }

  const allowed = queryDatabase('eventos_db');
  if (allowed.error || allowed.status !== 0) {
    throw new CheckFailure(`Se esperaba que eventos pudiera consultar eventos_db con código 0. ${describeDockerResult(allowed)}.`);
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

try {
  await runCheck(1, 'Health de gateway', () => checkReady('http://localhost:4000/health/ready'));
  await runCheck(2, 'Health de eventos', () => checkReady('http://localhost:4001/health/ready'));
  const correlationId = await runCheck(3, 'Lista de eventos', checkEvents);
  await runCheck(4, 'Correlation id en los logs', () => checkLogs(correlationId));
  await runCheck(5, 'Aislamiento entre bases', checkDatabaseIsolation);
  console.log('SMOKE F1 OK');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
