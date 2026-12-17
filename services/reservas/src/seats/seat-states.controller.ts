import { Controller, Get, HttpException, Param } from '@nestjs/common';
import { ERROR_CODES } from '@ticketera/contracts';
import { z } from 'zod';
import { AvailabilityCache } from './availability.cache';

@Controller()
export class SeatStatesController {
  constructor(private readonly availability: AvailabilityCache) {}

  @Get('events/:eventId/seat-states')
  getSeatStates(@Param('eventId') eventId: string) {
    if (!z.uuid().safeParse(eventId).success) {
      const { status, message } = ERROR_CODES.invalid_request;
      throw new HttpException(
        { error: { code: 'invalid_request', message } },
        status,
      );
    }
    return this.availability.getSeatStates(eventId);
  }

  @Get('availability')
  getAvailability() {
    return this.availability.getAvailability();
  }
}
