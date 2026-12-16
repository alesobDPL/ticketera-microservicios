import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  AvailabilityCountsSchema,
  SeatStatesSchema,
} from '@ticketera/contracts';
import type Redis from 'ioredis';
import type { ZodType } from 'zod';
import { REDIS } from '../redis';
import { SeatsRepository } from './seats.repository';

const TTL_SECONDS = 1;
const AVAILABILITY_KEY = 'availability';

function seatStatesKey(eventId: string): string {
  return `seat-states:${eventId.toLowerCase()}`;
}

@Injectable()
export class AvailabilityCache {
  private readonly logger = new Logger(AvailabilityCache.name);

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly seats: SeatsRepository,
  ) {}

  getSeatStates(eventId: string) {
    return this.getOrLoad(seatStatesKey(eventId), SeatStatesSchema, () =>
      this.seats.getSeatStates(eventId.toLowerCase()),
    );
  }

  getAvailability() {
    return this.getOrLoad(AVAILABILITY_KEY, AvailabilityCountsSchema, () =>
      this.seats.getAvailability(),
    );
  }

  async invalidate(eventIds: string[]): Promise<void> {
    try {
      await this.redis.del(AVAILABILITY_KEY, ...eventIds.map(seatStatesKey));
    } catch (err) {
      this.logger.warn({
        err,
        eventIds,
        msg: 'Falló la invalidación de la caché de disponibilidad',
      });
    }
  }

  private async getOrLoad<T>(
    key: string,
    schema: ZodType<T>,
    load: () => Promise<T>,
  ): Promise<T> {
    try {
      const cached = await this.redis.get(key);
      if (cached !== null) return schema.parse(JSON.parse(cached));
    } catch (err) {
      this.logger.warn({
        err,
        key,
        msg: 'Falló la lectura de la caché de disponibilidad',
      });
      return load();
    }

    const value = await load();
    try {
      await this.redis.set(key, JSON.stringify(value), 'EX', TTL_SECONDS);
    } catch (err) {
      this.logger.warn({
        err,
        key,
        msg: 'Falló la escritura de la caché de disponibilidad',
      });
    }
    return value;
  }
}
