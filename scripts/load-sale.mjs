// «Se abrió la venta»: mide por niveles de usuarios y escribe el informe en load/k6/out.
// Uso: pnpm load:sale [--users 100,300,500] [--runs 3]
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  CheckFailure,
  checkDatabaseInvariant,
  checkHoldOutput,
  dockerCompose,
  outputDir,
  queryReservas,
  raisedRateLimits,
  requireSuccess,
  root,
  runCheck,
  runK6,
  withLoadGateway,
} from './lib/load-stack.mjs';

const eventName = 'Festival Rock del Sur';
const eventId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a12';
const totalSeats = 112;
const metricLabels = {
  holds201: 'Respuestas 201',
  holds409: 'Respuestas 409',
  holds5xx: 'Respuestas 5xx',
  seatReads5xx: '5xx al leer asientos',
  soldSeats: `Asientos vendidos (retenidos, de ${totalSeats})`,
  p95Ms: 'p95 de POST /reservations (ms)',
  p99Ms: 'p99 de POST /reservations (ms)',
  soldOutMs: 'Duración hasta agotar (ms)',
};

function readOptions() {
  const { values } = parseArgs({
    options: { users: { type: 'string', default: '100,300,500' }, runs: { type: 'string', default: '3' } },
  });
  const levels = values.users.split(',').map(Number);
  const runs = Number(values.runs);
  if (![...levels, runs].every((value) => Number.isSafeInteger(value) && value >= 1)) {
    throw new CheckFailure('Uso: pnpm load:sale [--users 100,300,500] [--runs 3], con enteros positivos.');
  }
  return { levels, runs };
}

// Retenidos o vendidos del evento de la prueba; todos los asientos deben existir.
function readSoldSeats() {
  const [total, sold] = queryReservas(
    `SELECT count(*), count(*) FILTER (WHERE status <> 'available') FROM event_seats WHERE event_id = '${eventId}';`,
    'No se pudieron contar los asientos en reservas_db',
  ).split('|').map(Number);
  if (total !== totalSeats) throw new CheckFailure(`El evento tiene ${total} asientos y se esperaban ${totalSeats}.`);
  return sold;
}

function requireAllSeatsFree() {
  const sold = readSoldSeats();
  if (sold) throw new CheckFailure(`Hay ${sold} asientos ocupados; la prueba necesita los ${totalSeats} libres.`);
}

function outputOf(result, operation) {
  requireSuccess(result, operation);
  return result.stdout.trim();
}

function git(args) {
  const result = spawnSync('git', args, { cwd: fileURLToPath(root), encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

function osName() {
  try {
    const release = readFileSync('/etc/os-release', 'utf8').match(/^PRETTY_NAME="?(.*?)"?$/m)?.[1];
    if (release) return `${release}, ${os.type()} ${os.release()} (${os.arch()})`;
  } catch {
    // Sin /etc/os-release (Windows, macOS) basta con lo que da Node.
  }
  return `${os.version()} ${os.release()} (${os.arch()})`;
}

// Hardware y versiones, sin nombre del equipo ni del usuario.
function readEnvironmentInfo() {
  const commit = git(['rev-parse', '--short', 'HEAD']) ?? 'desconocido';
  const version = (args, operation) => outputOf(dockerCompose(args, { timeout: 60_000 }), operation);
  return {
    date: new Date().toISOString(),
    commit: git(['status', '--porcelain']) ? `${commit} (con cambios sin confirmar)` : commit,
    cpu: os.cpus()[0]?.model.trim() ?? 'desconocida',
    threads: os.cpus().length,
    ramGiB: Number((os.totalmem() / 1024 ** 3).toFixed(1)),
    system: osName(),
    docker: outputOf(spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8' }),
      'No se pudo leer la versión de Docker'),
    compose: version(['version', '--short'], 'No se pudo leer la versión de Compose'),
    k6: version(['--profile', 'load', 'run', '--rm', '-T', '--no-deps', 'k6', 'version'],
      'No se pudo leer la versión de k6'),
    nodeServices: version(['exec', '-T', 'gateway', 'node', '--version'], 'No se pudo leer la versión de Node'),
    nodeScripts: process.version,
  };
}

function release(users, password) {
  runCheck(6, 'Liberación de retenciones', () => {
    runK6({ script: 'hold.js', mode: 'release', users, password });
    requireAllSeatsFree();
  });
}

function measureRound({ users, label, password, sql }) {
  console.log(`\n== ${users} usuarios, ${label} ==`);
  runCheck(3, 'Asientos libres antes de medir', requireAllSeatsFree);
  const errors = [];
  let measurement;
  try {
    const output = runCheck(3, 'Carga con k6', () =>
      runK6({ script: 'sale.js', mode: 'sale', users, password, logName: `sale-${users}-${label.replace(' ', '-')}` }));
    const holds = runCheck(4, 'Exclusividad en los HTTP 201', () => checkHoldOutput(output));
    runCheck(5, 'Invariante SQL', () => checkDatabaseInvariant(sql));
    measurement = runCheck(5, 'Cifras de la corrida', () => {
      const summary = output.match(/^SALE_SUMMARY (.+)$/m)?.[1];
      if (!summary) throw new CheckFailure('k6 no entregó su resumen.');
      const soldSeats = readSoldSeats();
      return {
        ...JSON.parse(summary),
        soldSeats,
        seatsIn201: holds.reduce((sum, { seats }) => sum + seats.length, 0),
        // Momento, desde la partida, del último 201 cuando el evento quedó agotado.
        soldOutMs: soldSeats === totalSeats ? Math.max(...holds.map(({ atMs }) => atMs)) : null,
        invariant: 'sin filas',
      };
    });
    console.log(`201=${measurement.holds201} 409=${measurement.holds409} 5xx=${measurement.holds5xx} ` +
      `vendidos=${measurement.soldSeats} p95=${measurement.p95Ms} ms p99=${measurement.p99Ms} ms`);
  } catch (error) {
    errors.push(error.message);
  }
  try {
    release(users, password);
  } catch (error) {
    errors.push(error.message);
  }
  if (errors.length) throw new CheckFailure(errors.join('\n'));
  return measurement;
}

// Mediana y rango de las corridas que tienen el dato.
function spread(values) {
  const sorted = values.filter((value) => value !== null).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return { median: Number(median.toFixed(2)), min: sorted[0], max: sorted.at(-1), samples: sorted.length };
}

const summarize = ({ users, runs }) => ({
  users,
  runs,
  stats: Object.fromEntries(Object.keys(metricLabels).map((key) => [key, spread(runs.map((run) => run[key]))])),
});

function markdown(report) {
  const { environment: env } = report;
  const cell = (stats, runs) => {
    if (!stats) return runs ? 'no se agotó | —' : 'sin datos | —';
    const partial = stats.samples < runs ? ` (en ${stats.samples} de ${runs} corridas)` : '';
    return `${stats.median}${partial} | ${stats.min} – ${stats.max}`;
  };
  return [
    '# Se abrió la venta',
    '',
    `- Fecha: ${env.date}`,
    `- Commit: ${env.commit}`,
    `- CPU: ${env.cpu} (${env.threads} hilos)`,
    `- RAM: ${env.ramGiB} GiB`,
    `- Sistema: ${env.system}`,
    `- Docker ${env.docker}, Compose ${env.compose}`,
    `- ${env.k6}`,
    `- Node: ${env.nodeServices} en los servicios, ${env.nodeScripts} en el script`,
    `- Evento: ${eventName}, ${totalSeats} asientos`,
    `- Límites subidos para la prueba: ${Object.entries(report.rateLimits).map(([key, value]) => `${key}=${value}`).join(', ')}`,
    `- k6 corre en la misma máquina que los servicios.`,
    `- Calentamiento descartado: ${report.warmupUsers} usuarios, una corrida.`,
    '',
    `**Resultado:** ${report.failure ? 'FALLÓ (medición incompleta o inválida)' : 'INVARIANTE OK en todas las corridas'}`,
    ...(report.failure ? ['', '```', report.failure, '```'] : []),
    '',
    ...report.levels.flatMap(({ users, runs, stats }) => [
      `## ${users} usuarios (${runs.length} ${runs.length === 1 ? 'corrida' : 'corridas'})`,
      '',
      '| Medida | Mediana | Rango |',
      '| --- | --- | --- |',
      ...Object.entries(metricLabels).map(([key, label]) => `| ${label} | ${cell(stats[key], runs.length)} |`),
      '',
      `Invariante: ${runs.length ? `sin filas en ${runs.length} de ${runs.length} corridas completas.` : 'sin corridas completas.'}`,
      '',
    ]),
  ].join('\n');
}

function writeReport(report) {
  const name = `sale-${report.environment.date.slice(0, 19).replaceAll(':', '-')}`;
  writeFileSync(new URL(`${name}.json`, outputDir), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(new URL(`${name}.md`, outputDir), markdown(report));
  console.log(`Informe: load/k6/out/${name}.md y .json`);
}

function runSale() {
  const { levels, runs } = readOptions();
  const users = Math.max(...levels);
  const warmupUsers = Math.min(...levels);
  const results = levels.map((level) => ({ users: level, runs: [] }));
  let environment;

  let failure;
  try {
    withLoadGateway({
      users,
      measure: ({ password, sql }) => {
        environment = runCheck(3, 'Datos del equipo', readEnvironmentInfo);
        measureRound({ users: warmupUsers, label: 'calentamiento', password, sql });
        for (const result of results) {
          for (let run = 1; run <= runs; run++) {
            result.runs.push(measureRound({ users: result.users, label: `corrida ${run}`, password, sql }));
          }
        }
      },
    });
  } catch (error) {
    failure = error.message;
  }

  // Sin datos del equipo no se llegó a medir nada.
  if (environment) {
    writeReport({
      environment,
      event: { id: eventId, name: eventName, seats: totalSeats },
      rateLimits: raisedRateLimits,
      warmupUsers,
      failure: failure ?? null,
      levels: results.map(summarize),
    });
  }
  if (failure) throw new CheckFailure(failure);
}

try {
  runSale();
  console.log('INVARIANTE OK');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
