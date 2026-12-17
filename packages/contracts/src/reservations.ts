import { z } from 'zod';
import { UserTypeSchema } from './auth';
import { EventSeedSchema } from './catalog';

export const MAX_SEATS_PER_HOLD = 6;
export const HOLD_MINUTES = 10;

export const ReservationStatusSchema = z.enum([
  'HELD',
  'PAYMENT_PENDING',
  'CONFIRMED',
  'CANCELLED',
  'EXPIRED',
  'DEMO_EXPIRED',
]);

export const ReservationSchema = z.object({
  id: z.uuid(),
  eventId: z.uuid(),
  status: ReservationStatusSchema,
  seats: z.array(z.object({ seatId: z.string(), label: z.string() })),
  totalClp: z.int().nonnegative(),
  expiresAt: z.iso.datetime({ offset: true }),
  secondsLeft: z.int().nonnegative(),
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
  });

export type ReservationStatus = z.infer<typeof ReservationStatusSchema>;
export type Reservation = z.infer<typeof ReservationSchema>;
export type ReservationResponse = z.infer<typeof ReservationResponseSchema>;
export type CreateHoldRequest = z.infer<typeof CreateHoldRequestSchema>;
export type InternalCreateHoldRequest = z.infer<
  typeof InternalCreateHoldRequestSchema
>;
