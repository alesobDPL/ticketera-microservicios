import {
  ApiErrorSchema,
  CatalogEventListSchema,
  ERROR_CODES,
  EventListResponseSchema,
  EventSummarySchema,
  INTERNAL_USER_EMAIL_HEADER,
  INTERNAL_USER_HEADER,
} from '../src';

const event = {
  id: '3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11',
  name: 'Gala de Verano',
  startsAt: '2028-01-22T20:00:00-03:00',
  venue: {
    id: '0b6f3c1e-5a2d-4c8e-9f1a-7d2e4b6a8c01',
    name: 'Teatro Central',
    city: 'Santiago',
  },
  priceClp: 18000,
  featured: true,
};

test.each([null, 'few_left'])('acepta availability %s', (availability) => {
  const summary = { ...event, availability };
  expect(EventSummarySchema.parse(summary)).toEqual(summary);
  expect(EventListResponseSchema.parse({ events: [summary] })).toEqual({
    events: [summary],
  });
});

test('acepta la lista del catálogo', () => {
  expect(CatalogEventListSchema.parse({ events: [event] })).toEqual({
    events: [event],
  });
});

test('rechaza un precio en CLP con decimales', () => {
  expect(
    EventSummarySchema.safeParse({
      ...event,
      availability: null,
      priceClp: 18000.5,
    }).success,
  ).toBe(false);
});

test('acepta un error de la API', () => {
  const response = {
    error: { code: 'catalog_unavailable', message: 'Catálogo no disponible' },
  };
  expect(ApiErrorSchema.parse(response)).toEqual(response);
});

test('publica los códigos de error de entradas con su estado y mensaje', () => {
  expect(ERROR_CODES.ticket_not_found).toEqual({
    status: 404,
    message: 'No encontramos la entrada.',
  });
  expect(ERROR_CODES.tickets_unavailable).toEqual({
    status: 503,
    message: 'No pudimos cargar tus entradas. Prueba de nuevo.',
  });
});

test('exporta la cabecera interna de correo y conserva la de usuario', () => {
  expect(INTERNAL_USER_EMAIL_HEADER).toBe('x-user-email');
  expect(INTERNAL_USER_HEADER).toBe('x-user-id');
});

test('publica los códigos de error del modo demo con su estado y mensaje', () => {
  expect(ERROR_CODES.reservation_not_expirable).toEqual({
    status: 409,
    message: 'Esta reserva ya no se puede vencer.',
  });
  expect(ERROR_CODES.demo_stream_limit).toEqual({
    status: 429,
    message: 'Tienes demasiadas consolas abiertas. Cierra una pestaña.',
  });
  expect(ERROR_CODES.demo_unavailable).toEqual({
    status: 503,
    message: 'El modo demo no está disponible. Prueba de nuevo.',
  });
});

test('publica los códigos de error de los topes con su estado y mensaje', () => {
  expect(ERROR_CODES.guest_limit_reached).toEqual({
    status: 429,
    message:
      'Hoy ya entraron muchos invitados desde tu conexión. Prueba de nuevo mañana.',
  });
  expect(ERROR_CODES.ip_seat_limit).toEqual({
    status: 409,
    message:
      'Desde tu conexión ya hay muchos asientos retenidos o comprados. Suelta una retención o prueba más tarde.',
  });
  expect(ERROR_CODES.limits_unavailable).toEqual({
    status: 503,
    message: 'No podemos atender tu solicitud ahora. Prueba de nuevo.',
  });
});
