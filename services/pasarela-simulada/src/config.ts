import { z } from 'zod';

const configSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4010),
  METRICS_PORT: z.coerce.number().int().min(1).max(65535).default(9464),
  LOG_LEVEL: z
    .enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'])
    .default('info'),
  SLOW_ATTEMPT_DELAY_MS: z.coerce.number().int().positive().default(3000),
  SLOW_APPROVE_DELAY_MS: z.coerce.number().int().positive().default(1500),
  SLOW_FAILING_ATTEMPTS: z.coerce.number().int().positive().default(2),
  // Solo para el latido de demo: ni la salud ni los cobros dependen de RabbitMQ.
  RABBITMQ_URL: z.string().trim().min(1).optional(),
});

type ResolvedPasarelaConfig = z.infer<typeof configSchema>;

export type PasarelaConfig = Pick<
  ResolvedPasarelaConfig,
  'PORT' | 'LOG_LEVEL'
> &
  Partial<ResolvedPasarelaConfig>;

export function readConfig(
  environment: NodeJS.ProcessEnv = process.env,
): ResolvedPasarelaConfig {
  const result = configSchema.safeParse(environment);
  if (!result.success) {
    const field = result.error.issues[0]?.path[0];
    throw new Error(
      `Configuración inválida de pasarela-simulada en ${String(field)}.`,
    );
  }
  return result.data;
}
