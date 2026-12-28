import { z } from 'zod';
import { UserTypeSchema } from './auth';
import { EventSeedSchema } from './catalog';

export const MAX_SEATS_PER_HOLD = 6;
export const HOLD_MINUTES = 10;
export const IDEMPOTENCY_KEY_HEADER = 'idempotency-key';

export const IdempotencyKeySchema = z.uuid();
export const DemoFaultSchema = z.enum(['none', 'fail', 'slow']);
export const InternalPayRequestSchema = z.object({ demoFault: DemoFaultSchema });

export const ReservationStatusSchema = z.enum([
  'HELD',
  'PAYMENT_PENDING',
  'CONFIRMED',
  'CANCELLED',
  'EXPIRED',
  'DEMO_EXPIRED',
]);

export const ReservationStatusReasonSchema = z.enum([
  'released',
  'hold_expired',
  'payment_expired',
  'payment_rejected',
  'confirmed',
]);

export const PaymentRejectionReasonSchema = z.enum([
  'gateway_error',
  'timeout',
  'circuit_open',
]);

export const RefundStatusSchema = z.enum(['requested', 'done']);

export const ReservationSchema = z.object({
  id: z.uuid(),
  eventId: z.uuid(),
  status: ReservationStatusSchema,
  seats: z.array(z.object({ seatId: z.string(), label: z.string() })),
  totalClp: z.int().nonnegative(),
  expiresAt: z.iso.datetime({ offset: true }),
  secondsLeft: z.int().nonnegative(),
  statusReason: ReservationStatusReasonSchema.nullable().default(null),
  paymentRejectionReason: PaymentRejectionReasonSchema.nullable().default(null),
  refundStatus: RefundStatusSchema.nullable().default(null),
  confirmedAt: z.iso.datetime({ offset: true }).nullable().default(null),
});

export const ReservationResponseSchema = z.object({
  reservation: ReservationSchema,
});

export const CreateHoldRequestSchema = z
  .object({
    eventId: z.uuid(),
    seatIds: z.array(z.string()).min(1).max(MAX_SEATS_PER_HOLD),
  })
  .refine(({ seatIds }) => new Set(seatIds).size === seatIds.length, {
    path: ['seatIds'],
    message: 'Los asientos de la retención deben ser únicos',
  });

export const InternalCreateHoldRequestSchema =
  CreateHoldRequestSchema.safeExtend({
    buyer: z.object({
      type: UserTypeSchema,
      name: z.string(),
      email: z.email(),
    }),
    event: EventSeedSchema.pick({ name: true, startsAt: true, priceClp: true }),
    // Huella de la IP que calcula `gateway`; va en el cuerpo porque las cabeceras se registran.
    clientKey: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  });

export type ReservationStatus = z.infer<typeof ReservationStatusSchema>;
export type ReservationStatusReason = z.infer<typeof ReservationStatusReasonSchema>;
export type PaymentRejectionReason = z.infer<typeof PaymentRejectionReasonSchema>;
export type RefundStatus = z.infer<typeof RefundStatusSchema>;
export type DemoFault = z.infer<typeof DemoFaultSchema>;
export type InternalPayRequest = z.infer<typeof InternalPayRequestSchema>;
export type IdempotencyKey = z.infer<typeof IdempotencyKeySchema>;
export type Reservation = z.infer<typeof ReservationSchema>;
export type ReservationResponse = z.infer<typeof ReservationResponseSchema>;
export type CreateHoldRequest = z.infer<typeof CreateHoldRequestSchema>;
export type InternalCreateHoldRequest = z.infer<
  typeof InternalCreateHoldRequestSchema
>;
