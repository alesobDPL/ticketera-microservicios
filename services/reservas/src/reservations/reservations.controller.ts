import { randomUUID } from 'node:crypto';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import {
  IDEMPOTENCY_KEY_HEADER,
  INTERNAL_USER_HEADER,
  IdempotencyKeySchema,
  InternalCreateHoldRequestSchema,
  InternalPayRequestSchema,
} from '@ticketera/contracts';
import { CorrelationId } from '@ticketera/observability';
import { z } from 'zod';
import { ReservationError } from './errors';
import { ReservationsService } from './reservations.service';

const uuid = z.uuid();

function requireUser(header: unknown): string {
  const user = uuid.safeParse(header);
  if (!user.success) throw new ReservationError({ code: 'unauthorized' });
  return user.data;
}

function requireLookupId(value: unknown): string {
  const id = uuid.safeParse(value);
  if (!id.success)
    throw new ReservationError({ code: 'reservation_not_found' });
  return id.data;
}

async function respond<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof ReservationError) throw error.toHttpException();
    throw error;
  }
}

@Controller('reservations')
export class ReservationsController {
  constructor(private readonly reservations: ReservationsService) {}

  @Post()
  hold(
    @Headers(INTERNAL_USER_HEADER) header: unknown,
    @Body() body: unknown,
    @CorrelationId() correlationId: string | undefined,
  ) {
    return respond(() => {
      const userId = requireUser(header);
      const request = InternalCreateHoldRequestSchema.safeParse(body);
      if (!request.success) {
        const duplicateSeats = request.error.issues.every(
          ({ code, path }) =>
            code === 'custom' && path.length === 1 && path[0] === 'seatIds',
        );
        throw new ReservationError({
          code: duplicateSeats ? 'invalid_seats' : 'invalid_request',
        });
      }
      return this.reservations.hold(
        userId,
        request.data,
        correlationId ?? randomUUID(),
      );
    });
  }

  @Get('active')
  getActive(
    @Headers(INTERNAL_USER_HEADER) header: unknown,
    @Query('eventId') eventId: unknown,
  ) {
    return respond(() =>
      this.reservations.getActive(
        requireUser(header),
        requireLookupId(eventId),
      ),
    );
  }

  @Get(':id')
  getById(
    @Headers(INTERNAL_USER_HEADER) header: unknown,
    @Param('id') id: string,
  ) {
    return respond(() =>
      this.reservations.getById(requireUser(header), requireLookupId(id)),
    );
  }

  @Delete(':id')
  @HttpCode(204)
  release(
    @Headers(INTERNAL_USER_HEADER) header: unknown,
    @Param('id') id: string,
  ) {
    return respond(() =>
      this.reservations.release(requireUser(header), requireLookupId(id)),
    );
  }

  @Post(':id/expire')
  @HttpCode(200)
  expireNow(
    @Headers(INTERNAL_USER_HEADER) header: unknown,
    @Param('id') id: string,
  ) {
    return respond(() =>
      this.reservations.expireNow(requireUser(header), requireLookupId(id)),
    );
  }

  @Post(':id/pay')
  @HttpCode(202)
  pay(
    @Headers(INTERNAL_USER_HEADER) header: unknown,
    @Headers(IDEMPOTENCY_KEY_HEADER) keyHeader: unknown,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return respond(() => {
      const userId = requireUser(header);
      const reservationId = requireLookupId(id);
      const key = IdempotencyKeySchema.safeParse(keyHeader);
      if (!key.success) {
        throw new ReservationError({ code: 'idempotency_key_required' });
      }
      const request = InternalPayRequestSchema.safeParse(body);
      if (!request.success) {
        throw new ReservationError({ code: 'invalid_request' });
      }
      return this.reservations.pay(
        userId,
        reservationId,
        key.data,
        request.data,
      );
    });
  }
}
