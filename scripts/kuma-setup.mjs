// Levanta Uptime Kuma (perfil `ops`) y crea la cuenta y los monitores de infra/uptime-kuma/monitors.json.
// Uso: pnpm kuma:setup, con la pila arriba. Se puede repetir: no duplica monitores ni cambia la cuenta.
// Con 2 réplicas, el monitor de `pagos` ve la que responda el DNS: vigila el servicio, no cada réplica.
// El estado de cada réplica está en la consola de la demo.
import { CheckFailure, dockerCompose, requireSuccess } from './lib/load-stack.mjs';

const WAIT_SECONDS = 300;

function compose(args, operation, timeout) {
  const result = dockerCompose(['--profile', 'ops', ...args], { timeout });
  process.stdout.write(result.stdout ?? '');
  requireSuccess(result, operation);
}

try {
  compose(['up', '-d', '--wait', '--wait-timeout', String(WAIT_SECONDS), 'uptime-kuma'],
    'No se pudo levantar uptime-kuma y esperar a que estuviera sano', (WAIT_SECONDS + 30) * 1000);
  compose(['exec', '-T', 'uptime-kuma', 'node', '/setup/setup.cjs'],
    'No se pudo configurar Uptime Kuma', 180_000);
  console.log('KUMA SETUP OK');
} catch (error) {
  console.error(error instanceof CheckFailure ? error.message : 'La configuración terminó por un error inesperado.');
  process.exitCode = 1;
}
