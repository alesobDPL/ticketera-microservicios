import { Module } from '@nestjs/common';
import { EmailPreviewController } from './email-preview.controller';
import { TicketsController } from './tickets.controller';
import { TicketsRepository } from './tickets.repository';

@Module({
  controllers: [TicketsController, EmailPreviewController],
  providers: [TicketsRepository],
})
export class TicketsModule {}
