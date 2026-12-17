import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const outputDir = new URL('load/k6/out/', root);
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
const loadOverrides = {
  LOAD_USERS_COUNT: '100',
  ...Object.fromEntries(rateKeys.map((key) => [key, '100000/60'])),
};
const rateDetail = rateKeys.map((key) => `${key}=${loadOverrides[key]}`).join(', ');

class CheckFailure extends Error {}

function dockerCompose(args, { timeout = 15_000, env = process.env, input } = {}) {
  return spawnSync('docker', ['compose', ...composeEnvArgs, ...args], {
    cwd: fileURLToPath(root), env, input, timeout, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
}

function requireSuccess(result, operation) {
  if (!result.error && result.status === 0) return;
  const outcome = {
    ENOENT: 'docker no está disponible en el PATH',
    ETIMEDOUT: 'Docker agotó el tiempo de espera',
    ENOBUFS: 'la salida de Docker superó el límite de lectura',
  }[result.error?.code] ?? (result.status === null ? 'Docker terminó sin código de salida' : `Docker salió con código ${result.status}`);
  throw new CheckFailure(`${operation}. ${outcome}.`);
}

function runCheck(number, name, check) {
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

function runK6(mode, password) {
  const logPath = `load/k6/out/${mode}.log`;
  const env = {
    ...process.env,
    MODE: mode,
    LOAD_USERS: loadOverrides.LOAD_USERS_COUNT,
    LOAD_USERS_PASSWORD: password,
    RATE_LIMIT_DETAIL: rateDetail,
  };
  const result = dockerCompose([
    '--profile', 'load', 'run', '--rm', '-T', '--no-deps',
    '-e', 'MODE', '-e', 'LOAD_USERS', '-e', 'LOAD_USERS_PASSWORD', '-e', 'RATE_LIMIT_DETAIL',
    'k6', 'run', '--quiet', '--log-format', 'raw', '/scripts/hold.js',
  ], { env, timeout: 600_000 });
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  writeFileSync(new URL(logPath, root), output);
  if (result.stdout) process.stdout.write(result.stdout);
  requireSuccess(result, `Falló k6 en modo ${mode}. Consulta ${logPath}`);
  return output;
}

function checkHoldOutput(output) {
  const heldSeats = new Map();
  const lines = output.split(/\r?\n/).filter((line) => line.startsWith('HOLD_OK '));
  const holds201 = Number(output.match(/^holds_201: (\d+)$/m)?.[1]);
  if (!lines.length || holds201 !== lines.length) {
    throw new CheckFailure('Se esperaba una línea HOLD_OK por cada 201 y al menos una retención exitosa.');
  }

  for (const line of lines) {
    let entry;
    try {
      entry = JSON.parse(line.slice('HOLD_OK '.length));
    } catch {
      throw new CheckFailure('Se encontró una línea HOLD_OK con JSON inválido.');
    }
    const { reservationId, seats } = entry ?? {};
    if (typeof reservationId !== 'string' || !reservationId || !Array.isArray(seats) ||
        seats.length !== 2 || new Set(seats).size !== 2 ||
        seats.some((seat) => typeof seat !== 'string' || !/^A(?:[1-9]|10)$/.test(seat))) {
      throw new CheckFailure('Se encontró una línea HOLD_OK sin una reserva y dos asientos válidos.');
    }
    for (const seat of seats) {
      if (heldSeats.has(seat)) {
        throw new CheckFailure(`El asiento ${seat} aparece en dos respuestas 201 (${heldSeats.get(seat)} y ${reservationId}).`);
      }
      heldSeats.set(seat, reservationId);
    }
  }
}

function checkDatabaseInvariant(sql) {
  const command = 'PGPASSWORD="$RESERVAS_DB_PASSWORD" psql -h localhost -U reservas -d reservas_db ' +
    '-X -qAt -v ON_ERROR_STOP=1 -c "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" -f - -c COMMIT';
  const result = dockerCompose(['exec', '-T', 'postgres', 'sh', '-c', command], { input: sql });
  requireSuccess(result, 'No se pudo ejecutar invariant.sql en reservas_db');
  const violations = result.stdout.trim();
  if (violations) {
    const rows = violations.split(/\r?\n/);
    throw new CheckFailure(`invariant.sql detectó ${rows.length} infracciones. Primera fila (${rows[0]}).`);
  }
}

function runLoad() {
  const { originalSettings, sql } = runCheck(1, 'Preparación', () => {
    const services = readComposeServices();
    const originalSettings = readGatewayEnvironment();
    checkGatewaySettings(originalSettings, services.gateway.environment ?? {},
      'La configuración del gateway en ejecución difiere de la configuración normal de Compose');
    const sql = readFileSync(new URL('load/k6/invariant.sql', root), 'utf8');
    mkdirSync(outputDir, { recursive: true });
    return { originalSettings, sql };
  });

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
    const output = runCheck(3, 'Carga con k6', () => runK6('hold', password));
    runCheck(4, 'Exclusividad en los HTTP 201', () => checkHoldOutput(output));
    runCheck(5, 'Invariante SQL', () => checkDatabaseInvariant(sql));
  } catch (error) {
    failures.push(error.message);
  } finally {
    try {
      if (password) runCheck(6, 'Liberación de retenciones', () => runK6('release', password));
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

try {
  runLoad();
  console.log('INVARIANTE OK');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
