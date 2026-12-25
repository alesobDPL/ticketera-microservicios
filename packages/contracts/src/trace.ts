import { z } from 'zod';

export const ServiceNameSchema = z.enum([
  'gateway',
  'eventos',
  'reservas',
  'pagos',
  'entradas-avisos',
  'pasarela-simulada',
]);
export const TraceStepSchema = z.enum([
  'reservas',
  'pagos',
  'entradas',
  'avisos',
]);
export const TraceStatusSchema = z.enum(['started', 'ok', 'retry', 'failed']);

export const TraceSchema = z.object({
  kind: z.literal('trace'),
  correlationId: z.uuid(),
  userId: z.uuid(),
  service: ServiceNameSchema,
  step: TraceStepSchema,
  status: TraceStatusSchema,
  detail: z.string().max(500),
  occurredAt: z.iso.datetime({ offset: true }),
  reservationId: z.uuid().optional(),
});

export const HeartbeatSchema = z.object({
  kind: z.literal('heartbeat'),
  service: ServiceNameSchema,
  instanceId: z.string().min(1),
  health: z.enum(['up', 'degraded', 'down']),
  breaker: z.enum(['closed', 'open', 'half_open']).nullable(),
  queueDepth: z.int().nonnegative().nullable(),
  occurredAt: z.iso.datetime({ offset: true }),
});

export type ServiceName = z.infer<typeof ServiceNameSchema>;
export type TraceStep = z.infer<typeof TraceStepSchema>;
export type TraceStatus = z.infer<typeof TraceStatusSchema>;
export type Trace = z.infer<typeof TraceSchema>;
export type Heartbeat = z.infer<typeof HeartbeatSchema>;
