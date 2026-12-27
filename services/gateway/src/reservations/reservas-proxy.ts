import { HttpException } from '@nestjs/common';
import { ERROR_CODES } from '@ticketera/contracts';
import type { PinoLogger } from 'nestjs-pino';
import { CatalogUnavailableError } from '../catalog/eventos.client';
import {
  ReservasResponseError,
  ReservasUnavailableError,
} from './reservas.client';

export function reservationError(
  code: keyof typeof ERROR_CODES,
): HttpException {
  const { status, message } = ERROR_CODES[code];
  return new HttpException({ error: { code, message } }, status);
}

// Traduce los fallos de `reservas` y del catálogo a las respuestas públicas.
export async function proxyReservas<T>(
  result: Promise<T>,
  logger: PinoLogger,
): Promise<T> {
  try {
    return await result;
  } catch (error) {
    if (error instanceof ReservasResponseError)
      throw new HttpException(error.response, error.status);
    if (error instanceof ReservasUnavailableError) {
      logger.warn({ reason: error.reason }, error.message);
      throw reservationError('reservations_unavailable');
    }
    if (error instanceof CatalogUnavailableError) {
      logger.warn({ reason: error.reason }, error.message);
      throw new HttpException(
        {
          error: { code: 'catalog_unavailable', message: error.message },
        },
        503,
      );
    }
    throw error;
  }
}
