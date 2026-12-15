import { Controller, Get } from '@nestjs/common';
import type { CatalogEventList } from '@ticketera/contracts';
import { CatalogRepository } from './catalog.repository';

@Controller('events')
export class EventsController {
  constructor(private readonly catalog: CatalogRepository) {}

  @Get()
  listEvents(): Promise<CatalogEventList> {
    return this.catalog.listEvents();
  }
}
