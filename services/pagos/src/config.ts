import { z } from 'zod';

const configSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4003),
  METRICS_PORT: z.coerce.number().int().min(1).max(65535).default(9464),
  DATABASE_URL: z.string().trim().min(1),
  RABBITMQ_URL: z.string().trim().min(1),
  PASARELA_URL: z.string().trim().min(1),
  PASARELA_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  OUTBOX_RELAY_INTERVAL_MS: z.coerce.number().int().positive().default(500),
  OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().positive().default(10),
  OUTBOX_RELAY_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  CHARGE_RETRY_BASE_DELAY_MS: z.coerce.number().int().positive().default(1000),
  CIRCUIT_FAILURE_THRESHOLD: z.coerce.number().int().positive().default(4),
  CIRCUIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  CIRCUIT_OPEN_MS: z.coerce.number().int().positive().default(15_000),
  CIRCUIT_DEMO_RESET_MS: z.coerce.number().int().positive().default(60_000),
  PENDING_RECONCILE_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(30_000),
  PENDING_STALE_AFTER_MS: z.coerce.number().int().positive().default(60_000),
  PENDING_RECONCILE_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  LOG_LEVEL: z
    .enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'])
    .default('info'),
});

export type PagosConfig = z.infer<typeof configSchema>;

export function readConfig(
  environment: NodeJS.ProcessEnv = process.env,
): PagosConfig {
  const result = configSchema.safeParse(environment);
  if (!result.success) {
    const field = result.error.issues[0]?.path[0];
    throw new Error(`Configuración inválida de pagos en ${String(field)}.`);
  }
  return result.data;
}
