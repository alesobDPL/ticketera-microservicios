import { z } from 'zod';
import { DemoFaultSchema } from './reservations';
import { ServiceNameSchema, TraceSchema } from './trace';

export const DEMO_FAULT_TTL_SECONDS = 120;

export const DemoFaultRequestSchema = z.object({
  mode: DemoFaultSchema,
});

export const DemoFaultStateSchema = z
  .object({
    mode: DemoFaultSchema,
    secondsLeft: z.int().nonnegative(),
  })
  .refine((state) => state.mode !== 'none' || state.secondsLeft === 0, {
    path: ['secondsLeft'],
    message: 'Sin falla activa, los segundos restantes deben ser 0.',
  });

export const DemoFaultResponseSchema = z.object({
  fault: DemoFaultStateSchema,
});

export const DemoHealthSchema = z.enum(['up', 'degraded', 'down', 'unknown']);
export const DemoBreakerSchema = z.enum(['closed', 'open', 'half_open']);
export const DemoRabbitMqHealthSchema = z.enum(['up', 'down']);

export const DemoServiceStatusSchema = z.object({
  service: ServiceNameSchema,
  instanceId: z.string().min(1).nullable(),
  health: DemoHealthSchema,
  breaker: DemoBreakerSchema.nullable(),
  queueDepth: z.int().nonnegative().nullable(),
});

export const DemoRabbitMqStatusSchema = z.object({
  health: DemoRabbitMqHealthSchema,
  queueDepth: z.int().nonnegative().nullable(),
});

export const DemoStateSchema = z.object({
  services: z.array(DemoServiceStatusSchema),
  rabbitmq: DemoRabbitMqStatusSchema,
});

export const DemoTraceSchema = TraceSchema.safeExtend({
  id: z.uuid(),
});

export const DemoStreamEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('state'), state: DemoStateSchema }),
  z.object({ type: z.literal('trace'), trace: DemoTraceSchema }),
  z.object({ type: z.literal('fault'), fault: DemoFaultStateSchema }),
]);

export type DemoFaultRequest = z.infer<typeof DemoFaultRequestSchema>;
export type DemoFaultState = z.infer<typeof DemoFaultStateSchema>;
export type DemoFaultResponse = z.infer<typeof DemoFaultResponseSchema>;
export type DemoHealth = z.infer<typeof DemoHealthSchema>;
export type DemoBreaker = z.infer<typeof DemoBreakerSchema>;
export type DemoServiceStatus = z.infer<typeof DemoServiceStatusSchema>;
export type DemoRabbitMqStatus = z.infer<typeof DemoRabbitMqStatusSchema>;
export type DemoState = z.infer<typeof DemoStateSchema>;
export type DemoTrace = z.infer<typeof DemoTraceSchema>;
export type DemoStreamEvent = z.infer<typeof DemoStreamEventSchema>;
