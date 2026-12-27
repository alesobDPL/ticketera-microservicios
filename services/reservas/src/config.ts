import { z } from 'zod';

const configSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4002),
  METRICS_PORT: z.coerce.number().int().min(1).max(65535).default(9464),
  DATABASE_URL: z.string().trim().min(1),
  REDIS_URL: z.string().trim().min(1),
  RABBITMQ_URL: z.string().trim().min(1).optional(),
  SEED_FILE: z.string().trim().min(1),
  SWEEP_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  SWEEP_INTERVAL_MS: z.coerce.number().int().positive().default(5000),
  PAYMENT_WINDOW_SECONDS: z.coerce.number().int().positive().default(120),
  GUEST_PURCHASE_TTL_MIN: z.coerce.number().int().min(0).default(30),
  OUTBOX_RELAY_INTERVAL_MS: z.coerce.number().int().positive().default(500),
  OUTBOX_MAX_ATTEMPTS: z.coerce.number().int().positive().default(10),
  OUTBOX_RELAY_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  LOG_LEVEL: z
    .enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'])
    .default('info'),
});

export type ReservasConfig = z.infer<typeof configSchema>;

export function readPaymentWindowSeconds(): number {
  return configSchema.shape.PAYMENT_WINDOW_SECONDS.parse(
    process.env.PAYMENT_WINDOW_SECONDS,
  );
}

export function readConfig(
  environment: NodeJS.ProcessEnv = process.env,
): ReservasConfig {
  const result = configSchema.safeParse(environment);
  if (!result.success) {
    const field = result.error.issues[0]?.path[0];
    throw new Error(`Configuración inválida de reservas en ${String(field)}.`);
  }
  return result.data;
}
