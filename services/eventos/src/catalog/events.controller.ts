import { Controller, Get, HttpException, Param } from '@nestjs/common';
import {
  ApiErrorSchema,
  CatalogEventSchema,
  ERROR_CODES,
  type CatalogEventDetail,
  type CatalogEventList,
} from '@ticketera/contracts';
import { CatalogRepository } from './catalog.repository';

function eventError(
  code: 'invalid_request' | 'event_not_found',
): HttpException {
  const { status, message } = ERROR_CODES[code];
  return new HttpException(
    ApiErrorSchema.parse({ error: { code, message } }),
    status,
  );
}

@Controller('events')
export class EventsController {
  constructor(private readonly catalog: CatalogRepository) {}

  @Get()
  listEvents(): Promise<CatalogEventList> {
    return this.catalog.listEvents();
  }

  @Get(':id')
  async getEventDetail(@Param('id') id: string): Promise<CatalogEventDetail> {
    if (!CatalogEventSchema.shape.id.safeParse(id).success) {
      throw eventError('invalid_request');
    }

    const detail = await this.catalog.getEventDetail(id);
    if (!detail) {
      throw eventError('event_not_found');
    }
    return detail;
  }
}
