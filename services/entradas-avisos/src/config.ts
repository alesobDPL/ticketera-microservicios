import { z } from 'zod';

const configSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4004),
  METRICS_PORT: z.coerce.number().int().min(1).max(65535).default(9464),
  DATABASE_URL: z.string().trim().min(1),
  RABBITMQ_URL: z.string().trim().min(1),
  SMTP_URL: z.string().trim().url(),
  MAIL_FROM: z.string().trim().min(1).default('Ticketera <entradas@demo.local>'),
  TICKET_HMAC_SECRET: z.string().min(32),
  NOTIFY_INTERVAL_MS: z.coerce.number().int().positive().default(500),
  LOG_LEVEL: z
    .enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent'])
    .default('info'),
});

export type EntradasConfig = z.infer<typeof configSchema>;
export const ENTRADAS_CONFIG = Symbol('ENTRADAS_CONFIG');

export function readConfig(
  environment: NodeJS.ProcessEnv = process.env,
): EntradasConfig {
  const result = configSchema.safeParse(environment);
  if (!result.success) {
    const field = result.error.issues[0]?.path[0];
    throw new Error(`Configuración inválida de entradas-avisos en ${String(field)}.`);
  }
  return result.data;
}
