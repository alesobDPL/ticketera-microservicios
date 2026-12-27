import { z } from 'zod';

const startupFlag = z
  .enum(['true', 'false'])
  .default('true')
  .transform((value) => value === 'true');

const configSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4001),
  METRICS_PORT: z.coerce.number().int().min(1).max(65535).default(9464),
  DATABASE_URL: z.string().trim().min(1),
  SEED_FILE: z.string().trim().min(1),
  // Solo para el latido de demo: ni la salud ni el catálogo dependen de RabbitMQ.
  RABBITMQ_URL: z.string().trim().min(1).optional(),
  MIGRATE_ON_START: startupFlag,
  SEED_ON_START: startupFlag,
  LOG_LEVEL: z
    .enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'])
    .default('info'),
});

export type Config = z.infer<typeof configSchema>;

export function readConfig(
  environment: NodeJS.ProcessEnv = process.env,
): Config {
  const result = configSchema.safeParse(environment);
  if (!result.success) {
    throw new Error(
      `Configuración inválida de eventos: ${z.prettifyError(result.error)}`,
    );
  }
  return result.data;
}
