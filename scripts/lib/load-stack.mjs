// Lo común de los escenarios de carga: Compose, gateway con límites subidos, k6 e invariante.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const root = new URL('../../', import.meta.url);
export const outputDir = new URL('load/k6/out/', root);
const composeEnvArgs = existsSync(new URL('.env', root)) || process.env.COMPOSE_ENV_FILES
  ? []
  : ['--env-file', '.env.example'];
const normalDefaults = {
  LOAD_USERS_COUNT: '0',
  RATE_LIMIT_WRITE: '30/60',
  RATE_LIMIT_READ: '300/60',
  RATE_LIMIT_GUEST: '5/600',
  RATE_LIMIT_LOGIN: '10/300',
};
const rateKeys = Object.keys(normalDefaults).filter((key) => key.startsWith('RATE_LIMIT_'));
export const raisedRateLimits = Object.fromEntries(rateKeys.map((key) => [key, '100000/60']));
const rateDetail = rateKeys.map((key) => `${key}=${raisedRateLimits[key]}`).join(', ');

export class CheckFailure extends Error {}

export function dockerCompose(args, { timeout = 15_000, env = process.env, input } = {}) {
  return spawnSync('docker', ['compose', ...composeEnvArgs, ...args], {
    cwd: fileURLToPath(root), env, input, timeout, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
}

export function requireSuccess(result, operation) {
  if (!result.error && result.status === 0) return;
  const outcome = {
    ENOENT: 'docker no está disponible en el PATH',
    ETIMEDOUT: 'Docker agotó el tiempo de espera',
    ENOBUFS: 'la salida de Docker superó el límite de lectura',
  }[result.error?.code] ?? (result.status === null ? 'Docker terminó sin código de salida' : `Docker salió con código ${result.status}`);
  throw new CheckFailure(`${operation}. ${outcome}.`);
}

export function runCheck(number, name, check) {
  try {
    return check();
  } catch (error) {
    const detail = error instanceof CheckFailure ? error.message : 'Ocurrió un error inesperado.';
    throw new CheckFailure(`Chequeo ${number} (${name}). ${detail}`);
  }
}

function readComposeServices() {
  const result = dockerCompose(['--profile', 'load', 'config', '--format', 'json']);
  requireSuccess(result, 'No se pudo leer la configuración de Compose');
  const { services } = JSON.parse(result.stdout);
  for (const service of ['k6', 'reservas']) {
    if (!services?.[service]) throw new CheckFailure(`Falta el servicio ${service} de la tarea 11 (E19) en Compose.`);
  }
  return services;
}

function readGatewayEnvironment(extraKeys = []) {
  const keys = [...Object.keys(normalDefaults), ...extraKeys];
  const readEnvironment = `console.log(JSON.stringify(Object.fromEntries(${JSON.stringify(keys)}.map(key => [key, process.env[key]]))))`;
  const result = dockerCompose(['exec', '-T', 'gateway', 'node', '-e', readEnvironment]);
  requireSuccess(result, 'No se pudo leer la configuración del gateway en ejecución');
  return JSON.parse(result.stdout);
}

function checkGatewaySettings(actual, expected, message) {
  const differences = Object.keys(normalDefaults).filter((key) =>
    (actual[key] ?? normalDefaults[key]) !== (expected[key] ?? normalDefaults[key]));
  if (differences.length) throw new CheckFailure(`${message} (${differences.join(', ')}).`);
}

function recreateGateway(env) {
  const result = dockerCompose(['up', '-d', '--build', '--wait', '--wait-timeout', '180', 'gateway'], {
    env, timeout: 600_000,
  });
  requireSuccess(result, 'No se pudo recrear gateway y esperar a que estuviera listo');
}

/** Ejecuta un script de `load/k6` y guarda su salida en `load/k6/out/<logName>.log`. */
export function runK6({ script, mode, users, password, logName = mode }) {
  const logPath = `load/k6/out/${logName}.log`;
  const env = {
    ...process.env,
    MODE: mode,
    LOAD_USERS: String(users),
    LOAD_USERS_PASSWORD: password,
    RATE_LIMIT_DETAIL: rateDetail,
  };
  const result = dockerCompose([
    '--profile', 'load', 'run', '--rm', '-T', '--no-deps',
    '-e', 'MODE', '-e', 'LOAD_USERS', '-e', 'LOAD_USERS_PASSWORD', '-e', 'RATE_LIMIT_DETAIL',
    'k6', 'run', '--quiet', '--log-format', 'raw', `/scripts/${script}`,
  ], { env, timeout: 600_000 });
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  writeFileSync(new URL(logPath, root), output);
  if (result.stdout) process.stdout.write(result.stdout);
  requireSuccess(result, `Falló k6 en modo ${mode}. Consulta ${logPath}`);
  return output;
}

/**
 * Exige una línea `HOLD_OK` por cada 201 y que ningún asiento aparezca en dos.
 * Devuelve las entradas leídas.
 */
export function checkHoldOutput(output, { minSeats = 1, maxSeats = 6, seatPattern = /^[A-Z][1-9]\d*$/ } = {}) {
  const heldSeats = new Map();
  const lines = output.split(/\r?\n/).filter((line) => line.startsWith('HOLD_OK '));
  const holds201 = Number(output.match(/^holds_201: (\d+)$/m)?.[1]);
  if (!lines.length || holds201 !== lines.length) {
    throw new CheckFailure('Se esperaba una línea HOLD_OK por cada 201 y al menos una retención exitosa.');
  }

  return lines.map((line) => {
    let entry;
    try {
      entry = JSON.parse(line.slice('HOLD_OK '.length));
    } catch {
      throw new CheckFailure('Se encontró una línea HOLD_OK con JSON inválido.');
    }
    const { reservationId, seats } = entry ?? {};
    if (typeof reservationId !== 'string' || !reservationId || !Array.isArray(seats) ||
        seats.length < minSeats || seats.length > maxSeats || new Set(seats).size !== seats.length ||
        seats.some((seat) => typeof seat !== 'string' || !seatPattern.test(seat))) {
      throw new CheckFailure('Se encontró una línea HOLD_OK sin una reserva y asientos válidos.');
    }
    for (const seat of seats) {
      if (heldSeats.has(seat)) {
        throw new CheckFailure(`El asiento ${seat} aparece en dos respuestas 201 (${heldSeats.get(seat)} y ${reservationId}).`);
      }
      heldSeats.set(seat, reservationId);
    }
    return entry;
  });
}

/** Consulta de solo lectura sobre `reservas_db`; el SQL entra por la entrada estándar. */
export function queryReservas(sql, operation) {
  const command = 'PGPASSWORD="$RESERVAS_DB_PASSWORD" psql -h localhost -U reservas -d reservas_db ' +
    '-X -qAt -v ON_ERROR_STOP=1 -c "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" -f - -c COMMIT';
  const result = dockerCompose(['exec', '-T', 'postgres', 'sh', '-c', command], { input: sql });
  requireSuccess(result, operation);
  return result.stdout.trim();
}

export function checkDatabaseInvariant(sql) {
  const violations = queryReservas(sql, 'No se pudo ejecutar invariant.sql en reservas_db');
  if (violations) {
    const rows = violations.split(/\r?\n/);
    throw new CheckFailure(`invariant.sql detectó ${rows.length} infracciones. Primera fila (${rows[0]}).`);
  }
}

/**
 * Recrea `gateway` con los límites subidos y `users` usuarios de carga, ejecuta `measure`
 * y, también si falla, ejecuta `release` y devuelve `gateway` a su configuración.
 * `measure` recibe `{ password, sql }`; `release`, `{ password }`.
 */
export function withLoadGateway({ users, measure, release }) {
  const { originalSettings, sql } = runCheck(1, 'Preparación', () => {
    const services = readComposeServices();
    const originalSettings = readGatewayEnvironment();
    checkGatewaySettings(originalSettings, services.gateway.environment ?? {},
      'La configuración del gateway en ejecución difiere de la configuración normal de Compose');
    const sql = readFileSync(new URL('load/k6/invariant.sql', root), 'utf8');
    mkdirSync(outputDir, { recursive: true });
    return { originalSettings, sql };
  });

  const loadOverrides = { LOAD_USERS_COUNT: String(users), ...raisedRateLimits };
  const failures = [];
  let password;
  try {
    password = runCheck(2, 'Configuración de carga', () => {
      recreateGateway({ ...process.env, ...loadOverrides });
      const settings = readGatewayEnvironment(['FIXED_LOGIN_ENABLED', 'LOAD_USERS_PASSWORD']);
      checkGatewaySettings(settings, loadOverrides, 'Gateway no aplicó los valores de carga');
      if (settings.FIXED_LOGIN_ENABLED !== 'true' || !settings.LOAD_USERS_PASSWORD) {
        throw new CheckFailure('Gateway requiere FIXED_LOGIN_ENABLED=true y LOAD_USERS_PASSWORD para iniciar la carga.');
      }
      return settings.LOAD_USERS_PASSWORD;
    });
    measure({ password, sql });
  } catch (error) {
    failures.push(error.message);
  } finally {
    try {
      if (password) release?.({ password });
    } catch (error) {
      failures.push(error.message);
    }
    try {
      runCheck(7, 'Restauración de gateway', () => {
        recreateGateway(process.env);
        checkGatewaySettings(readGatewayEnvironment(), originalSettings, 'Gateway no recuperó sus valores originales');
      });
      if (failures.length) failures.push('Se verificó que gateway recuperó sus valores originales.');
    } catch (error) {
      failures.push(error.message, 'Gateway puede haber quedado con los valores de carga.');
    }
  }
  if (failures.length) throw new CheckFailure(failures.join('\n'));
}
