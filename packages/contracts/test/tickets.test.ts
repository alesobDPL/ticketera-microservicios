import {
  EmailPreviewResponseSchema,
  EmailPreviewSchema,
  NotificationStatusSchema,
  TICKET_QR_PREFIX,
  TicketCodeSchema,
  TicketListResponseSchema,
  TicketQrPayloadSchema,
  TicketResponseSchema,
  TicketSchema,
  TicketVerifyRequestSchema,
  TicketVerifyResponseSchema,
  TicketVerifyResultSchema,
} from '../src';

const ticketId = '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11';
const signature = 'Ab0_-'.repeat(8) + 'Ab0';
const qrPayload = `TKT1.${ticketId}.${signature}`;
const issuedAt = '2028-01-22T23:10:00.000Z';
const ticket = {
  id: ticketId,
  reservationId: 'c427a836-9eac-4db4-9814-bf1b75dea715',
  event: {
    id: 'f348325e-6e3e-438e-94bb-b53fd9bb91a6',
    name: 'Gala de Verano',
    startsAt: '2028-01-22T20:00:00-03:00',
  },
  seat: { seatId: 'F1', label: 'F1' },
  code: 'TK-3F1C2A9E',
  qrPayload,
  qrImage: 'data:image/png;base64,AA==',
  issuedAt,
  usedAt: null,
  demoExpired: false,
};

test('acepta el formato completo del QR TKT1', () => {
  expect(TICKET_QR_PREFIX).toBe('TKT1');
  expect(TicketQrPayloadSchema.parse(qrPayload)).toBe(qrPayload);
});

test.each([
  `TKT2.${ticketId}.${signature}`,
  `TKT1.no-es-un-uuid.${signature}`,
  `TKT1.${ticketId}.${signature.slice(1)}`,
  `${qrPayload}=`,
  `${qrPayload}A`,
  `TKT1.${ticketId}.${signature.slice(1)}+`,
])('rechaza un QR con formato inválido %s', (payload) => {
  expect(TicketQrPayloadSchema.safeParse(payload).success).toBe(false);
});

test('acepta un código legible de ocho hexadecimales en mayúsculas', () => {
  expect(TicketCodeSchema.parse(ticket.code)).toBe(ticket.code);
});

test.each(['TK-3f1c2a9e', 'TK-3F1C2A9', 'TK-3F1C2A9E0', 'TK-3F1C2A9G', 'TKT-3F1C2A9E'])(
  'rechaza un código legible inválido %s',
  (code) => {
    expect(TicketCodeSchema.safeParse(code).success).toBe(false);
  },
);

test('acepta exactamente los cuatro resultados de verify', () => {
  expect(TicketVerifyResultSchema.options).toEqual([
    'valid',
    'already_used',
    'demo_expired',
    'invalid',
  ]);
  expect(TicketVerifyResultSchema.safeParse('used').success).toBe(false);
});

test.each([
  ticket,
  { ...ticket, usedAt: issuedAt },
  { ...ticket, demoExpired: true, qrPayload: null, qrImage: null },
])('acepta una entrada con demoExpired=$demoExpired y usedAt=$usedAt', (entry) => {
  const parsed = TicketSchema.parse(entry);
  expect(parsed).toEqual(entry);
  expect(parsed.qrPayload === null).toBe(parsed.demoExpired);
  expect(parsed.qrImage === null).toBe(parsed.demoExpired);
});

test('rechaza una imagen SVG como imagen del QR', () => {
  expect(
    TicketSchema.safeParse({ ...ticket, qrImage: 'data:image/svg+xml,<svg/>' }).success,
  ).toBe(false);
});

test('acepta las respuestas de listado y detalle de entradas', () => {
  expect(TicketListResponseSchema.parse({ tickets: [] })).toEqual({ tickets: [] });
  expect(TicketListResponseSchema.parse({ tickets: [ticket] })).toEqual({ tickets: [ticket] });
  expect(TicketResponseSchema.parse({ ticket })).toEqual({ ticket });
});

test('la solicitud de verify acepta texto sin validar el formato del QR, hasta 200 caracteres', () => {
  expect(TicketVerifyRequestSchema.parse({ qrPayload: 'inválido' })).toEqual({ qrPayload: 'inválido' });
  expect(TicketVerifyRequestSchema.safeParse({ qrPayload: 'x'.repeat(200) }).success).toBe(true);
  expect(TicketVerifyRequestSchema.safeParse({ qrPayload: 'x'.repeat(201) }).success).toBe(false);
});

test.each([
  { result: 'valid', usedAt: issuedAt },
  { result: 'already_used', usedAt: issuedAt },
  { result: 'demo_expired', usedAt: null },
  { result: 'invalid', usedAt: null },
])('acepta una respuesta de verify con resultado $result', (response) => {
  expect(TicketVerifyResponseSchema.parse(response)).toEqual(response);
});

test('la notificación tiene exactamente los tres estados previstos', () => {
  expect(NotificationStatusSchema.options).toEqual(['PENDING', 'SENT', 'FAILED']);
});

test.each([
  { status: 'PENDING', sentAt: null },
  { status: 'SENT', sentAt: issuedAt },
  { status: 'FAILED', sentAt: null },
])('acepta una vista previa del correo con estado $status', (notification) => {
  const email = {
    reservationId: ticket.reservationId,
    to: 'guest@demo.local',
    subject: 'Tus entradas',
    text: 'Entrada TK-3F1C2A9E',
    ...notification,
  };
  expect(EmailPreviewSchema.parse(email)).toEqual(email);
  expect(EmailPreviewResponseSchema.parse({ email })).toEqual({ email });
  expect(EmailPreviewSchema.safeParse({ ...email, to: 'correo-inválido' }).success).toBe(false);
});
