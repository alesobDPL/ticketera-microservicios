import { z } from 'zod';

const configSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),
  EVENTOS_URL: z.url(),
  EVENTOS_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .positive()
    .max(2_147_483_647)
    .default(2000),
  LOG_LEVEL: z
    .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
    .default('info'),
});

export const GATEWAY_CONFIG = Symbol('GATEWAY_CONFIG');
export type GatewayConfig = z.infer<typeof configSchema>;

export function readConfig(
  env: NodeJS.ProcessEnv = process.env,
): GatewayConfig {
  const result = configSchema.safeParse(env);
  if (!result.success) {
    const variables = result.error.issues.map((issue) => issue.path.join('.'));
    throw new Error(
      `Configuración inválida de gateway en ${variables.join(', ')}.`,
    );
  }
  return result.data;
}
