import 'reflect-metadata';
import { Controller, Get } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { LoggerModule, PinoLogger } from 'nestjs-pino';
import request from 'supertest';
import {
  CorrelationId,
  createLoggerParams,
  type CorrelationMode,
} from '../src';

export const incomingId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';

@Controller()
class ProbeController {
  constructor(private readonly logger: PinoLogger) {}

  @Get('ping')
  ping(@CorrelationId() correlationId: string) {
    this.logger.info('ping');
    return { correlationId };
  }

  @Get(['health/live', 'health/ready'])
  health() {
    return { status: 'up' };
  }
}

export async function createLoggerApp(correlation: CorrelationMode) {
  const logLines: string[] = [];
  const module = await Test.createTestingModule({
    imports: [
      LoggerModule.forRoot(
        createLoggerParams({
          service: 'gateway',
          correlation,
          level: 'info',
          destination: {
            write(line: string) {
              logLines.push(line);
            },
          },
        }),
      ),
    ],
    controllers: [ProbeController],
  }).compile();

  const app = module.createNestApplication({ logger: false });
  return { app, client: request(app.getHttpServer()), logLines };
}

export function expectRequestLogs(logLines: string[], correlationId: string) {
  expect(logLines.length).toBeGreaterThanOrEqual(2);
  const logs = logLines.map((line) => JSON.parse(line) as unknown);
  expect(logs).toContainEqual(expect.objectContaining({ msg: 'ping' }));

  for (const log of logs) {
    expect(log).toEqual(
      expect.objectContaining({
        service: 'gateway',
        instanceId: expect.stringMatching(/\S/),
        correlationId,
        level: 'info',
        msg: expect.any(String),
      }),
    );
  }
}
