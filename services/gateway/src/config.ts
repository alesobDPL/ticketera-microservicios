import { z } from 'zod';

const flag = z
  .stringbool({ truthy: ['true'], falsy: ['false'] })
  .default(false);
function isRateLimit(value: string): boolean {
  if (value !== value.trim() || !/^[1-9]\d*\/[1-9]\d*$/.test(value))
    return false;
  return value.split('/').every((part) => Number.isSafeInteger(Number(part)));
}

const rateLimit = z.string().refine(isRateLimit);
// Tope que además se puede apagar con 0.
const cap = z
  .string()
  .refine((value) => value === '0' || isRateLimit(value))
  .default('0');

const configSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    DATABASE_URL: z.url(),
    REDIS_URL: z.url(),
    RABBITMQ_URL: z.url().optional(),
    EVENTOS_URL: z.url(),
    EVENTOS_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .positive()
      .max(2_147_483_647)
      .default(2000),
    RESERVAS_URL: z.url(),
    RESERVAS_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .positive()
      .max(2_147_483_647)
      .default(3000),
    ENTRADAS_AVISOS_URL: z.url(),
    ENTRADAS_AVISOS_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .positive()
      .max(2_147_483_647)
      .default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    JWT_SECRET: z.string().min(32),
    COOKIE_SECURE: flag,
    FIXED_LOGIN_ENABLED: flag,
    FIXED_USER_1_PASSWORD: z.string().optional(),
    FIXED_USER_2_PASSWORD: z.string().optional(),
    LOAD_USERS_COUNT: z.coerce.number().int().nonnegative().default(0),
    LOAD_USERS_PASSWORD: z.string().optional(),
    TRUST_PROXY: flag,
    RATE_LIMIT_GUEST: rateLimit.default('5/600'),
    RATE_LIMIT_LOGIN: rateLimit.default('10/300'),
    RATE_LIMIT_WRITE: rateLimit.default('30/60'),
    RATE_LIMIT_READ: rateLimit.default('300/60'),
    RATE_LIMIT_DEMO: rateLimit.default('10/60'),
    RATE_LIMIT_WRITE_GLOBAL: cap,
    RATE_LIMIT_GUEST_DAILY: cap,
    RATE_LIMIT_WRITE_IP: cap,
    // Espera entre cobros con falla de un mismo comprador; 0 la apaga.
    DEMO_FAULT_CHARGE_COOLDOWN_SECONDS: z.coerce
      .number()
      .int()
      .nonnegative()
      .max(2_147_483_647)
      .default(10),
    METRICS_PORT: z.coerce.number().int().min(1).max(65535).default(9464),
    // Máximo lo que admite un temporizador de Node, en segundos.
    DEMO_STREAM_MAX_AGE_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .max(2_147_483)
      .default(900),
    DEMO_STREAMS_MAX: z.coerce.number().int().positive().default(200),
    DEMO_STREAMS_PER_IP: z.coerce.number().int().positive().default(30),
  })
  .superRefine((config, context) => {
    const requiredPasswords: Array<
      'FIXED_USER_1_PASSWORD' | 'FIXED_USER_2_PASSWORD' | 'LOAD_USERS_PASSWORD'
    > = [];
    if (config.FIXED_LOGIN_ENABLED)
      requiredPasswords.push('FIXED_USER_1_PASSWORD', 'FIXED_USER_2_PASSWORD');
    if (config.LOAD_USERS_COUNT > 0)
      requiredPasswords.push('LOAD_USERS_PASSWORD');
    for (const variable of requiredPasswords) {
      if (!config[variable])
        context.addIssue({ code: 'custom', path: [variable] });
    }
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
