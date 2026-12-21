# F5 · Entradas y avisos · plan de implementación

[Hoja de ruta](../../hoja-de-ruta.md) · [Spec](../specs/2026-12-15-ticketera-mvp-design.md) · [Reglas de lotes](README.md)

Estado: **Propuesto** (2026-12-21). Pendiente de aprobación del propietario.

> **Cómo se ejecuta:** por encargos a Codex, lote por lote, en la rama `feat/f5-entradas-avisos`. Claude redacta los encargos desde este plan y revisa cada entrega. Nadie usa `subagent-driven-development` ni `executing-plans`.

**Objetivo:** después de pagar, el comprador ve sus entradas con QR firmado, recibe un correo en Mailpit una sola vez aunque el mensaje se reentregue, ve la vista previa de ese correo en la confirmación y puede probar la validación ("válida" y luego "ya usada").

**Arquitectura:** nuevo servicio `entradas-avisos` (NestJS 11, base `entradas_db`) que consume `reservation.confirmed` y `reservation.demo_expired` desde la cola quorum `entradas-avisos.events` con el consumidor idempotente de `packages/messaging`. En la misma transacción que registra el mensaje escribe una entrada por asiento y una notificación `PENDING`. Un despachador aparte envía las notificaciones pendientes por SMTP a Mailpit. `gateway` expone las rutas públicas y llama a `entradas-avisos` por HTTP con cabeceras internas. La web reemplaza el estado "Aprobado" de la pantalla de pago por "Confirmación" y suma "Mis entradas".

**Stack:** TypeScript estricto, Node 22, NestJS 11, Kysely y PostgreSQL 17, RabbitMQ (amqp-connection-manager), `nodemailer` y `qrcode`, Next.js 15, Jest, Testcontainers (incluido Mailpit como `GenericContainer`) y Playwright.

**Spec:** [`docs/superpowers/specs/2026-12-15-ticketera-mvp-design.md`](../specs/2026-12-15-ticketera-mvp-design.md), §4 (componentes), §5.3 y §5.4 (mensajería y catálogo), §5.5 (API), §6 (idempotencia), §7.1 paso 6, §8 (datos), §9 (dueño, secretos, correo, logs), §11.3 y §11.4 (UI), §14 y §16 (decisiones 2, 3 y 4).

## Decisiones de este plan

1. **Formato del QR (§14 lo deja al constructor).** El QR codifica el texto `TKT1.<ticketId>.<firma>`, donde `firma = base64url(HMAC-SHA256(TICKET_HMAC_SECRET, "TKT1." + ticketId))`, sin relleno y sin truncar (43 caracteres). Total: 85 caracteres, un QR pequeño con corrección M. El prefijo `TKT1` versiona el formato y permite cambiar la clave o el algoritmo sin ambigüedad. El QR no lleva datos personales, solo el id. La firma se compara con `crypto.timingSafeEqual`. La columna `signature` guarda la firma para mostrarla y auditarla, pero la verificación siempre la recalcula con la clave.
2. **Código legible:** `TK-` seguido de los 8 primeros caracteres hexadecimales del `ticketId`, en mayúsculas (ej. `TK-3F9A0C1B`). Solo sirve para mostrarlo. No es único ni sirve para validar.
3. **Imagen del QR:** `entradas-avisos` la genera al leer con `qrcode.toDataURL` (PNG, `data:image/png;base64,…`) y no la guarda. La web la muestra con un `<img>` nativo y un `alt`. No se inserta SVG ni HTML del servidor en la web. El correo adjunta el mismo PNG como imagen en línea (`cid`).
4. **Dueño de la entrada: el correo del comprador, no el `userId`.** `reservation.confirmed` no trae `userId` (§5.4, y `packages/contracts/src/messages.ts` hoy) y §7.1 paso 6 dice que `entradas-avisos` "usa solo los datos del mensaje". El correo del comprador es único por usuario (`users.email` es único en `gateway`, y el de un invitado es `guest-<id>@demo.local`). `entradas-avisos` guarda `owner_email = buyer.email`, y `gateway` envía el correo de la sesión en una cabecera interna nueva, `x-user-email`, que lee con `UsersRepository.findById`. Así F5 no toca `services/reservas/src/payments/`, que es de F4. Ver Preguntas abiertas 1.
5. **Correo exactamente una vez:** el consumidor no envía nada. En su transacción inserta las entradas (`ON CONFLICT (reservation_id, seat_id) DO NOTHING`) y la notificación (`ON CONFLICT (reservation_id) DO NOTHING`, estado `PENDING`). Un mensaje duplicado se descarta por `processed_messages`. Uno con otro `messageId` y la misma reserva choca con las claves únicas. El `NotificationDispatcher` toma una notificación `PENDING` con `FOR UPDATE SKIP LOCKED`, la envía y la marca `SENT` en la misma transacción. Si el proceso muere después del SMTP y antes del commit, se reenvía. Es el único caso de correo doble y se acepta en una demo local. Tras 5 fallas pasa a `FAILED`.
6. **Solo `@demo.local`:** el despachador se niega a enviar a cualquier otro dominio (`FAILED`, `last_error = 'recipient_not_allowed'`) aunque el mensaje lo traiga (§9, "Correo").
7. **`reservation.demo_expired`:** F5 agrega el contrato y el consumidor (marca `demo_expired = true` en las entradas de la reserva). **El emisor es de F6** (barrido `CONFIRMED → DEMO_EXPIRED`, §7.2 ampliación F3). En F5 se prueba publicando el mensaje directo. Si llega antes que las entradas, el handler lanza un error y el mensaje se reintenta hasta el límite de entrega (5) y luego cae a la DLQ.
8. **Resultado de `verify`:** siempre 200 con `{ result, usedAt }`. Los resultados son `valid`, `already_used`, `demo_expired` e `invalid` (firma o id que no coinciden). Una entrada ajena o inexistente da 404 `ticket_not_found`. El uso es atómico: `UPDATE tickets SET used_at = now() WHERE id = $1 AND owner_email = $2 AND used_at IS NULL AND NOT demo_expired RETURNING used_at`.
9. **Vista previa del correo:** `GET /reservations/{id}/email` devuelve el texto plano guardado en `notifications` (`subject`, `to`, `text`, `status`, `sentAt`). La web lo muestra como texto y nunca inyecta HTML.
10. **`pnpm demo:redeliver` es de F6.** F5 prueba la reentrega con una prueba de integración (mismo mensaje dos veces y Mailpit con un solo correo) y con `scripts/smoke-f5.mjs`, que republica la fila de `outbox` de `reservas_db` por la API de administración de RabbitMQ.
11. Todas las dependencias y el lockfile cambian en el lote 0. Las tareas siguientes solo pueden cambiar el campo `scripts` de un `package.json`.
12. Puerto de `entradas-avisos`: **4004**, sin `ports` hacia el host (como `pagos`).

## Restricciones globales

- `entradas-avisos` solo usa su base `entradas_db` con el usuario `entradas` (`ENTRADAS_DB_PASSWORD`, de F1). No lee otras bases.
- La cola es `entradas-avisos.events`, quorum, con `x-delivery-limit: 5`, DLX `entradas-avisos.dlx` y DLQ `entradas-avisos.dlq`, enlazada a `reservation.confirmed` y `reservation.demo_expired` en el exchange `ticketera`.
- Logs en `info`: solo `reservationId`, `messageId`, `type`, `ticketId` y `correlationId`. Nunca el payload, el correo del comprador, el texto del correo, el `qrPayload` ni la firma (§9, "Logs").
- `TICKET_HMAC_SECRET` tiene al menos 32 caracteres. `.env.example` lleva solo un valor de ejemplo. Nunca se versiona un valor real ni `.env`.
- `gateway` nunca reenvía cabeceras del cliente a `entradas-avisos`. Envía solo `x-correlation-id`, `x-user-id` y `x-user-email` con los valores de la sesión.
- UI: solo tokens de §11.2, sin tokens nuevos (se permiten variables de componente). Textos exactos de §11.3 y §11.4: "Mis entradas", "Probar validación", "Demo vencida", "Emitiendo entradas", "Te enviamos un correo", "Tus entradas llegarán en unos segundos", "Aún no tienes entradas". Viewports 375 y 1440; foco visible; `aria-live="polite"` en los resultados; sin animación con `prefers-reduced-motion`. Íconos SVG en línea.
- En las tareas de UI se usan `ui-ux-pro-max:ui-ux-pro-max` y `ui-ux-pro-max:design-system`.
- No se tocan `services/pagos/`, `services/reservas/` ni `packages/messaging/` (F4 trabaja ahí en paralelo).

## Foco de revisión

1. **Dos reentregas casi simultáneas en dos réplicas futuras del consumidor:** se espera una sola fila por asiento y una sola notificación. Lo fijan las claves únicas y la prueba de T6 con dos mensajes de distinto `messageId` y la misma reserva.
2. **Verificar dos veces en paralelo:** se espera exactamente un `valid` y un `already_used`. Lo fija la prueba de T7 con dos `POST` concurrentes.
3. **Correo con un destinatario fuera de `@demo.local`:** se espera que no se envíe y que quede `FAILED`. Lo fija la prueba de T8.
4. **Un `qrPayload` de otra entrada propia enviado al verificar la primera:** se espera `invalid` y que ninguna de las dos quede usada. Lo fija la prueba de T7.
5. **Mailpit caído al confirmar:** la compra y las entradas no dependen del correo. Se espera que las entradas se vean, que la notificación quede `PENDING` y que se envíe al volver Mailpit. Lo fija la prueba de T8 con el contenedor detenido y reiniciado.

## Estructura de archivos

```text
packages/contracts/src/
  messages.ts            (+ reservation.demo_expired)
  tickets.ts             (nuevo: entradas, verify, vista previa del correo)
  auth.ts                (+ INTERNAL_USER_EMAIL_HEADER)
  api.ts                 (+ ticket_not_found, tickets_unavailable)
  index.ts
services/entradas-avisos/
  package.json  tsconfig.json  tsconfig.build.json  jest.config.js  Dockerfile
  src/
    main.ts  app.module.ts  config.ts
    db/{database,migrate}.ts  db/migrations/0001_tickets.ts
    health/{health.controller,postgres.indicator,rabbitmq.indicator}.ts
    tickets/
      ticket-code.ts       firma HMAC, verificación y código legible (puro)
      qr-image.ts          data URL y PNG del QR
      tickets.module.ts  tickets.controller.ts  email-preview.controller.ts  tickets.repository.ts
    messaging/
      messaging.module.ts  confirmed.handler.ts  demo-expired.handler.ts
    notifications/
      email-template.ts    asunto, texto y HTML del correo (puro)
      notifications.module.ts  notification.dispatcher.ts  mailer.ts
  test/
services/gateway/src/tickets/{entradas.client,tickets.controller}.ts
apps/web/src/
  lib/tickets.ts
  components/{TicketCard,TicketsConfirmation,EmailPreview,TicketList}.{tsx,module.css,test.tsx}
  app/tickets/page.tsx
apps/web/e2e/tickets.e2e.ts  apps/web/e2e/visual/tickets.visual.ts
scripts/smoke-f5.mjs
```

## Lote 0

### Tarea 1: Contratos de entradas, de `demo_expired` y cabecera interna

**Archivos:**
- Crear: `packages/contracts/src/tickets.ts`, `packages/contracts/test/tickets.test.ts`
- Modificar: `packages/contracts/src/messages.ts`, `packages/contracts/src/auth.ts`, `packages/contracts/src/api.ts`, `packages/contracts/src/index.ts`, `packages/contracts/test/messages.test.ts`, `packages/contracts/test/api.test.ts`

**Interfaces:**
- Produce:
  - `MESSAGE_TYPES.RESERVATION_DEMO_EXPIRED = 'reservation.demo_expired'`, `ReservationDemoExpiredPayloadSchema = z.object({ reservationId: z.uuid() })`, `ReservationDemoExpiredSchema` y su entrada en `MessageSchemas`.
  - `INTERNAL_USER_EMAIL_HEADER = 'x-user-email'` en `auth.ts`.
  - `ERROR_CODES.ticket_not_found` (404, "No encontramos la entrada.") y `ERROR_CODES.tickets_unavailable` (503, "No pudimos cargar tus entradas. Prueba de nuevo.").
  - En `tickets.ts`:
    - `TICKET_QR_PREFIX = 'TKT1'` y `TicketQrPayloadSchema` (regex `^TKT1\.<uuid>\.[A-Za-z0-9_-]{43}$`).
    - `TicketCodeSchema` (regex `^TK-[0-9A-F]{8}$`).
    - `TicketVerifyResultSchema = z.enum(['valid', 'already_used', 'demo_expired', 'invalid'])`.
    - `TicketSchema = { id: uuid, reservationId: uuid, event: { id, name, startsAt }, seat: { seatId, label }, code: TicketCode, qrPayload: TicketQrPayload | null, qrImage: string (empieza con 'data:image/png;base64,') | null, issuedAt: datetime, usedAt: datetime | null, demoExpired: boolean }`. `qrPayload` y `qrImage` son `null` si `demoExpired`.
    - `TicketListResponseSchema = { tickets: Ticket[] }`, `TicketResponseSchema = { ticket: Ticket }`.
    - `TicketVerifyRequestSchema = { qrPayload: z.string().max(200) }`, `TicketVerifyResponseSchema = { result: TicketVerifyResult, usedAt: datetime | null }`.
    - `NotificationStatusSchema = z.enum(['PENDING', 'SENT', 'FAILED'])`.
    - `EmailPreviewSchema = { reservationId: uuid, to: email, subject: string, text: string, status: NotificationStatus, sentAt: datetime | null }`, `EmailPreviewResponseSchema = { email: EmailPreview }`.
    - Tipos `Ticket`, `TicketVerifyResult`, `EmailPreview` y los demás inferidos.

- [ ] **Paso 1: Escribir las pruebas que fallan**
  - `tickets.test.ts`: `TicketQrPayloadSchema` acepta `TKT1.<uuid>.<43 caracteres base64url>` y rechaza `TKT2.…`, una firma de 42 caracteres y una con `=`. `TicketSchema` acepta una entrada vencida con `qrPayload: null` y `qrImage: null` y rechaza `qrImage: 'data:image/svg+xml,…'`. `TicketVerifyResultSchema` rechaza `'used'`.
  - `messages.test.ts` (cambia): `MessageSchemas['reservation.demo_expired']` valida un sobre con `{ reservationId }` y rechaza uno sin él.
  - `api.test.ts` (cambia): los dos códigos nuevos existen con su estado y su mensaje.
- [ ] **Paso 2:** `pnpm --filter @ticketera/contracts test` → FALLA.
- [ ] **Paso 3:** Implementar en los archivos indicados y exportar desde `index.ts`.
- [ ] **Paso 4:** `pnpm --filter @ticketera/contracts test && pnpm --filter @ticketera/contracts build` → PASA.

**Criterios de aceptación:**
- CA1.1 Los contratos nuevos se exportan desde `@ticketera/contracts` y los existentes no cambian de forma.
- CA1.2 `reservation.confirmed` queda igual (sin `userId`).

### Tarea 2: Esqueleto de `entradas-avisos` y dependencias

**Archivos:**
- Crear: `services/entradas-avisos/package.json`, `services/entradas-avisos/tsconfig.json`, `services/entradas-avisos/tsconfig.build.json`, `services/entradas-avisos/jest.config.js`, `services/entradas-avisos/src/main.ts`
- Modificar: `pnpm-lock.yaml`, `.env.example`

**Interfaces:**
- Produce: paquete `@ticketera/entradas-avisos` con los mismos scripts que `services/reservas/package.json` (`build`, `test`, `test:int`, `lint`, `typecheck`) y las dependencias de "Dependencias nuevas". `src/main.ts` mínimo que arranca un `NestFactory` vacío, para que `build` y `typecheck` pasen. `.env.example` suma `TICKET_HMAC_SECRET=change-me-ticket-hmac-secret-at-least-32-chars` y `ENTRADAS_AVISOS_TIMEOUT_MS=3000`.

- [ ] **Paso 1:** Copiar la forma de `services/reservas` (tsconfig y jest) y crear los archivos.
- [ ] **Paso 2:** `pnpm install` (cambia el lockfile).
- [ ] **Paso 3:** `pnpm --filter @ticketera/entradas-avisos build && pnpm --filter @ticketera/entradas-avisos typecheck && pnpm --filter @ticketera/entradas-avisos lint` → PASA.

**Criterios de aceptación:**
- CA2.1 `pnpm install --frozen-lockfile` pasa en limpio.
- CA2.2 `.env.example` no trae valores reales. `TICKET_HMAC_SECRET` tiene 32 caracteres o más.

**Verificación del lote 0 completo:** `pnpm install --frozen-lockfile && pnpm build && pnpm typecheck && pnpm test` → PASA.

## Lote 1

### Tarea 3: Base, configuración, salud y Dockerfile de `entradas-avisos`

**Archivos:**
- Crear: `services/entradas-avisos/src/{app.module,config}.ts`, `src/db/{database,migrate}.ts`, `src/db/migrations/0001_tickets.ts`, `src/health/{health.controller,postgres.indicator}.ts`, `src/tickets/tickets.module.ts`, `src/messaging/messaging.module.ts`, `src/notifications/notifications.module.ts` (los tres módulos vacíos y registrados en `AppModule`), `services/entradas-avisos/Dockerfile`, `test/{config.test,migrations.int.test,health.int.test}.ts`
- Modificar: `services/entradas-avisos/src/main.ts`

**Interfaces:**
- Consume: `createMessagingTables`, `dropMessagingTables` y `MessagingDatabase` de `@ticketera/messaging`; `createLogger` y el middleware de correlación de `@ticketera/observability`, igual que `reservas`.
- Produce:
  - `readConfig(env): EntradasConfig` y `ENTRADAS_CONFIG`. Variables: `PORT` (4004), `DATABASE_URL`, `RABBITMQ_URL`, `SMTP_URL` (url), `MAIL_FROM` (por defecto `Ticketera <entradas@demo.local>`), `TICKET_HMAC_SECRET` (mín. 32), `NOTIFY_INTERVAL_MS` (500), `LOG_LEVEL`. Un error nombra solo las variables, nunca sus valores.
  - `Database extends MessagingDatabase` con:
    - `tickets`: `id uuid pk`, `reservation_id uuid`, `seat_id text`, `seat_label text`, `owner_email text`, `event_id uuid`, `event_name text`, `event_starts_at timestamptz`, `code text`, `signature text`, `issued_at timestamptz default now()`, `used_at timestamptz null`, `demo_expired boolean default false`, `demo_expired_at timestamptz null`; único `(reservation_id, seat_id)`; índice `(owner_email, issued_at)`.
    - `notifications`: `id uuid pk`, `reservation_id uuid unique`, `recipient text`, `subject text`, `body_text text`, `body_html text`, `status text check in ('PENDING','SENT','FAILED') default 'PENDING'`, `attempts int default 0`, `last_error text null`, `created_at timestamptz default now()`, `sent_at timestamptz null`; índice parcial `(created_at) where status = 'PENDING'`.
  - `GET /health/live` y `GET /health/ready` (ready: postgres). Las migraciones corren al arrancar, como en `reservas`.
  - `Dockerfile` igual que `services/pagos/Dockerfile`, con `@ticketera/entradas-avisos`, `EXPOSE 4004`.

- [ ] **Paso 1: Pruebas que fallan**
  - `config.test.ts`: falta `TICKET_HMAC_SECRET` → error que nombra `TICKET_HMAC_SECRET` y no contiene el resto del entorno; un secreto de 31 caracteres falla; los valores por defecto son 4004, 500 y `Ticketera <entradas@demo.local>`.
  - `migrations.int.test.ts` (PostgreSQL de Testcontainers): insertar dos veces `(reservation_id, seat_id)` falla por la clave única; insertar dos notificaciones de la misma reserva falla; `status = 'SENDING'` falla por el `check`; existen `outbox` y `processed_messages`.
  - `health.int.test.ts`: `ready` da 200 con PostgreSQL arriba y 503 con PostgreSQL detenido.
- [ ] **Paso 2:** `pnpm --filter @ticketera/entradas-avisos test && pnpm --filter @ticketera/entradas-avisos test:int` → FALLA.
- [ ] **Paso 3:** Implementar.
- [ ] **Paso 4:** Las mismas pruebas → PASA. `docker build -f services/entradas-avisos/Dockerfile .` → PASA.

**Criterios de aceptación:**
- CA3.1 El servicio arranca, migra y responde `/health/ready` sin RabbitMQ (RabbitMQ entra en T6).
- CA3.2 El esquema cumple §8: tickets (reserva, asiento, código, firma, `usedAt`, `demoExpired`) y notifications (reserva, contenido, estado del envío).

### Tarea 4: Firma del QR, imagen y plantilla del correo (módulos puros)

**Archivos:**
- Crear: `services/entradas-avisos/src/tickets/ticket-code.ts`, `src/tickets/qr-image.ts`, `src/notifications/email-template.ts`, `test/{ticket-code,qr-image,email-template}.test.ts`

**Interfaces:**
- Consume: `TICKET_QR_PREFIX`, `TicketQrPayloadSchema` y `TicketCodeSchema` de T1.
- Produce:
  - `signTicket(secret: string, ticketId: string): { signature: string; qrPayload: string }`
  - `verifyTicketPayload(secret: string, qrPayload: string): { ticketId: string } | null`: `null` si el formato o la firma no son válidos; compara con `timingSafeEqual` y largos iguales.
  - `readableCode(ticketId: string): string` (`TK-` + 8 hex en mayúsculas)
  - `qrDataUrl(qrPayload: string): Promise<string>` y `qrPng(qrPayload: string): Promise<Buffer>` (`qrcode`, corrección `M`, margen 2, 256 px)
  - `buildTicketEmail(input: { buyerName: string; event: { name: string; startsAt: string }; tickets: Array<{ seatLabel: string; code: string; cid: string }>; reservationId: string }): { subject: string; text: string; html: string }`. Asunto: `Tus entradas para <evento>`. El texto lista asiento y código por línea, la fecha en `es-CL` y `America/Santiago`, y el código de compra (8 primeros caracteres del `reservationId`). El HTML escapa todo lo que viene del mensaje y referencia cada QR con `cid:`.

- [ ] **Paso 1: Pruebas que fallan**
  - `ticket-code.test.ts`: con el secreto `'s'.repeat(32)` y el id `00000000-0000-4000-8000-000000000001`, `signTicket` produce un `qrPayload` que pasa `TicketQrPayloadSchema` y la firma tiene 43 caracteres; `verifyTicketPayload` devuelve el id; cambiar un carácter de la firma, cambiar el id o usar otro secreto da `null`; `'TKT1.x.y'` da `null` sin lanzar; `readableCode` da `TK-00000000`.
  - `qr-image.test.ts`: `qrDataUrl` empieza con `data:image/png;base64,`; `qrPng` empieza con la firma PNG `89 50 4E 47`.
  - `email-template.test.ts`: un nombre de evento `<script>` aparece escapado en `html` y literal en `text`; con dos asientos, el texto tiene dos líneas `Asiento F7 · TK-…`; el asunto es exacto.
- [ ] **Paso 2:** `pnpm --filter @ticketera/entradas-avisos test` → FALLA.
- [ ] **Paso 3:** Implementar.
- [ ] **Paso 4:** La misma prueba → PASA.

**Criterios de aceptación:**
- CA4.1 La firma no se puede falsificar sin la clave y la verificación no depende del tiempo de comparación.
- CA4.2 Ningún dato del mensaje llega sin escapar al HTML del correo.

### Tarea 5: Proxy de entradas en `gateway`

**Archivos:**
- Crear: `services/gateway/src/tickets/entradas.client.ts`, `services/gateway/src/tickets/tickets.controller.ts`, `services/gateway/test/tickets-proxy.int.test.ts`
- Modificar: `services/gateway/src/config.ts`, `services/gateway/src/app.module.ts`, `services/gateway/test/config.test.ts`, `services/gateway/test/isolation.int.test.ts`

**Interfaces:**
- Consume: los esquemas de T1; `RequireSessionGuard`, `CurrentUser`, `CorrelationId`, `RateLimit` y `UsersRepository.findById` (el correo de la sesión) como en `ReservationsController`.
- Produce:
  - Config: `ENTRADAS_AVISOS_URL` (url, requerida) y `ENTRADAS_AVISOS_TIMEOUT_MS` (3000).
  - `EntradasClient` con `listTickets(ctx, reservationId?)`, `getTicket(ctx, id)`, `verifyTicket(ctx, id, body)`, `getEmailPreview(ctx, reservationId)`, donde `ctx = { correlationId, userId, userEmail }`. Valida cada respuesta con su esquema. Un tiempo agotado, la red, un 5xx o un contrato roto dan `EntradasUnavailableError` → 503 `tickets_unavailable`. Un 404 se propaga como `ticket_not_found` (o `reservation_not_found` en la vista previa).
  - Rutas públicas (con sesión): `GET /tickets?reservationId=` (read), `GET /tickets/:id` (read), `POST /tickets/:id/verify` (write), `GET /reservations/:id/email` (read). Un `id` que no es uuid da 400 `invalid_request` sin llamar a `entradas-avisos`. La última ruta vive en `TicketsController` para no tocar `ReservationsController`.
  - `GET /tickets` con 200 se registra en `debug`, porque la web lo sondea: se agrega a `debugPaths` en `app.module.ts`.

- [ ] **Paso 1: Pruebas que fallan** (`tickets-proxy.int.test.ts`, con un servidor HTTP falso de `entradas-avisos`, como `hold-proxy.int.test.ts`)
  - Sin sesión → 401 en las 4 rutas.
  - Con sesión, el falso recibe `x-user-id` y `x-user-email` de la sesión y `x-correlation-id`. Si el cliente envía `x-user-email: otro@demo.local`, el falso igual recibe el correo de la sesión.
  - El falso responde 404 → 404 `ticket_not_found`; tarda más que el timeout → 503 `tickets_unavailable`; responde JSON que no cumple `TicketListResponseSchema` → 503.
  - `GET /tickets/no-uuid` → 400 sin llamada al falso.
  - `config.test.ts` (cambia): falta `ENTRADAS_AVISOS_URL` → error que la nombra.
  - `isolation.int.test.ts` (cambia): agrega las 4 rutas nuevas a la lista que se prueba sin sesión y con la sesión de otro usuario.
- [ ] **Paso 2:** `pnpm --filter @ticketera/gateway test && pnpm --filter @ticketera/gateway test:int` → FALLA.
- [ ] **Paso 3:** Implementar.
- [ ] **Paso 4:** Las mismas pruebas → PASA.

**Criterios de aceptación:**
- CA5.1 `gateway` nunca reenvía cabeceras del cliente y siempre manda el correo de la sesión.
- CA5.2 Las fallas de `entradas-avisos` dan 503 con el mensaje de `ERROR_CODES`, sin detalle interno.

**Verificación del lote 1 completo:** `pnpm build && pnpm typecheck && pnpm lint && pnpm test && pnpm --filter @ticketera/entradas-avisos test:int && pnpm --filter @ticketera/gateway test:int` → PASA.

## Lote 2

### Tarea 6: Consumidor de `reservation.confirmed` y `reservation.demo_expired`

**Archivos:**
- Crear: `services/entradas-avisos/src/messaging/{confirmed.handler,demo-expired.handler}.ts`, `src/health/rabbitmq.indicator.ts`, `test/consumer.int.test.ts`
- Modificar: `src/messaging/messaging.module.ts`, `src/health/health.controller.ts`

**Interfaces:**
- Consume: `createAmqpConnection`, `assertTopology` y `createIdempotentConsumer` de `@ticketera/messaging`; `signTicket` y `readableCode` (T4); `buildTicketEmail` (T4); `Database` (T3).
- Produce:
  - `ConfirmedHandler.handle(trx, envelope)`: por asiento, `randomUUID()` como `ticketId`, `signTicket` e insert con `ON CONFLICT (reservation_id, seat_id) DO NOTHING`; `owner_email = buyer.email`. Luego inserta la notificación (`recipient = buyer.email`, `subject`, `body_text`, `body_html` de `buildTicketEmail` con `cid = ticketId`) con `ON CONFLICT (reservation_id) DO NOTHING`. Log `info`: `Entradas emitidas` con `reservationId`, `messageId` y la cantidad.
  - `DemoExpiredHandler.handle(trx, envelope)`: `UPDATE tickets SET demo_expired = true, demo_expired_at = now() WHERE reservation_id = $1 AND NOT demo_expired`. Si la reserva no tiene entradas, lanza `TicketsNotIssuedYetError` (se reintenta).
  - `MessagingModule`: declara la cola `entradas-avisos.events` con `prefetch` 10 y las dos claves de ruteo, y despacha por `envelope.type`. Provee `AMQP_CONNECTION`. `ready` suma `rabbitmq`.

- [ ] **Paso 1: Pruebas que fallan** (`consumer.int.test.ts`, con PostgreSQL y RabbitMQ de Testcontainers, publicando en `ticketera`)
  - Un `reservation.confirmed` con 2 asientos crea 2 entradas con `code` y `signature` válidos y una notificación `PENDING` con el destinatario del mensaje.
  - El **mismo** mensaje publicado dos veces deja 2 entradas, 1 notificación, 1 fila en `processed_messages` y un log `duplicado ignorado`.
  - Otro `messageId` para la misma reserva deja 2 entradas y 1 notificación.
  - Un `reservation.demo_expired` después de confirmar marca las 2 entradas. Antes de confirmar, el mensaje termina en `entradas-avisos.dlq` tras el límite de entrega.
  - Un mensaje que no cumple el esquema termina en la DLQ y no crea filas.
  - Los logs capturados en `info` no contienen el correo del comprador ni `TKT1.`.
- [ ] **Paso 2:** `pnpm --filter @ticketera/entradas-avisos test:int` → FALLA.
- [ ] **Paso 3:** Implementar.
- [ ] **Paso 4:** La misma prueba → PASA.

**Criterios de aceptación:**
- CA6.1 Idempotente por mensaje y por reserva (§6 y §7.1 paso 6), usando solo los datos del mensaje.
- CA6.2 El consumidor no hace ninguna llamada de red fuera de PostgreSQL y RabbitMQ.

### Tarea 7: Rutas internas de entradas y vista previa del correo

**Archivos:**
- Crear: `services/entradas-avisos/src/tickets/{tickets.controller,email-preview.controller,tickets.repository}.ts`, `test/tickets-api.int.test.ts`
- Modificar: `src/tickets/tickets.module.ts`

**Interfaces:**
- Consume: `verifyTicketPayload`, `signTicket`, `qrDataUrl` (T4); esquemas de T1; `INTERNAL_USER_EMAIL_HEADER`.
- Produce (internas, sin prefijo `/api`; todas exigen `x-user-email` con un correo válido, si no 400 `invalid_request`):
  - `GET /tickets?reservationId=` → `TicketListResponse`, del dueño, ordenadas por `issued_at` y luego por etiqueta de asiento. Arma `qrPayload` con `signTicket` y `qrImage` con `qrDataUrl`, o los deja en `null` si `demo_expired`.
  - `GET /tickets/:id` → `TicketResponse` o 404 `ticket_not_found` (también si es de otro dueño).
  - `POST /tickets/:id/verify` con `TicketVerifyRequest` → `TicketVerifyResponse`, en este orden: entrada del dueño o 404; `verifyTicketPayload` nulo o con otro id → `invalid`; `demo_expired` → `demo_expired`; el `UPDATE` atómico de la decisión 8 devuelve una fila → `valid`, si no `already_used` con el `usedAt` guardado.
  - `GET /reservations/:id/email` → `EmailPreviewResponse` si `notifications.recipient` es el correo de la cabecera; si no, 404 `reservation_not_found`.

- [ ] **Paso 1: Pruebas que fallan** (`tickets-api.int.test.ts`, con PostgreSQL de Testcontainers y filas sembradas por `ConfirmedHandler` dentro de una transacción)
  - El dueño lista sus 2 entradas, con `qrImage` PNG. Otro correo recibe una lista vacía y 404 en `GET /tickets/:id`.
  - `verify` con el `qrPayload` propio: primero `valid` con `usedAt`, después `already_used` con el mismo `usedAt`.
  - Dos `verify` concurrentes: exactamente un `valid` y un `already_used`.
  - `verify` de la entrada A con el `qrPayload` de la B (las dos propias) → `invalid`, y ninguna queda usada.
  - Entrada vencida: `qrPayload` y `qrImage` son `null`, y `verify` da `demo_expired` sin marcarla usada.
  - Vista previa: el dueño recibe `subject`, `text` y `status: 'PENDING'`; otro correo, 404.
  - Sin `x-user-email` → 400.
- [ ] **Paso 2:** `pnpm --filter @ticketera/entradas-avisos test:int` → FALLA.
- [ ] **Paso 3:** Implementar.
- [ ] **Paso 4:** La misma prueba → PASA.

**Criterios de aceptación:**
- CA7.1 "Probar validación" da "válida" y después "ya usada" (§16, decisión 4).
- CA7.2 Nadie ve ni usa una entrada ajena (§9, "Dueño").

### Tarea 8: Despachador de correos a Mailpit

**Archivos:**
- Crear: `services/entradas-avisos/src/notifications/{notification.dispatcher,mailer}.ts`, `test/dispatcher.int.test.ts`
- Modificar: `src/notifications/notifications.module.ts`

**Interfaces:**
- Consume: `Database` (T3); `qrPng` y `signTicket` (T4); `SMTP_URL`, `MAIL_FROM` y `NOTIFY_INTERVAL_MS` (T3).
- Produce:
  - `Mailer.send({ to, subject, text, html, attachments: Array<{ cid: string; content: Buffer }> }): Promise<void>` sobre `nodemailer` (`createTransport(SMTP_URL)`).
  - `NotificationDispatcher.runOnce(): Promise<number>`: procesa las `PENDING` de a una (`FOR UPDATE SKIP LOCKED`, orden `created_at`). Si el destinatario no termina en `@demo.local`, pasa a `FAILED` con `recipient_not_allowed` sin enviar. Si no, arma un PNG por entrada de la reserva (`cid = ticketId`), envía, marca `SENT` y `sent_at` y hace commit. Si falla, suma `attempts`, guarda `last_error` (código del error, sin el mensaje SMTP completo) y pasa a `FAILED` al llegar a 5. Devuelve cuántas procesó. Con `onApplicationBootstrap` corre cada `NOTIFY_INTERVAL_MS` y se detiene en `onModuleDestroy`. Log `info`: `Correo enviado` con `reservationId`.

- [ ] **Paso 1: Pruebas que fallan** (`dispatcher.int.test.ts`, con PostgreSQL y `GenericContainer('axllent/mailpit:v1')` con los puertos 1025 y 8025)
  - Una notificación `PENDING` → `runOnce()` da 1 y Mailpit (`GET /api/v1/messages`) tiene 1 mensaje con el asunto y 2 adjuntos en línea. Un segundo `runOnce()` da 0 y Mailpit sigue con 1.
  - Dos despachadores llamando `runOnce()` a la vez sobre 1 notificación → 1 correo en Mailpit.
  - Destinatario `alguien@ejemplo.com` → `FAILED`, `recipient_not_allowed` y 0 correos.
  - Mailpit detenido → sigue `PENDING` con `attempts = 1`. Mailpit reiniciado → `SENT` y 1 correo.
  - Fallas sucesivas con Mailpit detenido → `FAILED` en el quinto intento.
- [ ] **Paso 2:** `pnpm --filter @ticketera/entradas-avisos test:int` → FALLA.
- [ ] **Paso 3:** Implementar.
- [ ] **Paso 4:** La misma prueba → PASA.

**Criterios de aceptación:**
- CA8.1 Un correo por compra en Mailpit, también con reentregas (con T6).
- CA8.2 Mailpit caído no afecta a la compra ni a las entradas.

**Verificación del lote 2 completo:** `pnpm build && pnpm typecheck && pnpm lint && pnpm test && pnpm --filter @ticketera/entradas-avisos test:int` → PASA.

## Lote 3

### Tarea 9: `entradas-avisos` en compose y prueba de humo de F5

**Archivos:**
- Crear: `scripts/smoke-f5.mjs`
- Modificar: `compose.yaml`, `package.json` (solo `scripts`: `"smoke:f5": "node scripts/smoke-f5.mjs"`)

**Interfaces:**
- Consume: todo `entradas-avisos` (T3, T6, T7 y T8) y el proxy de `gateway` (T5).
- Produce:
  - Servicio `entradas-avisos` en compose con build desde su `Dockerfile`, `PORT: "4004"`, `DATABASE_URL` con `entradas:${ENTRADAS_DB_PASSWORD}@postgres:5432/entradas_db`, `RABBITMQ_URL`, `SMTP_URL: smtp://mailpit:1025`, `TICKET_HMAC_SECRET: ${TICKET_HMAC_SECRET}` y `LOG_LEVEL`; `depends_on` postgres, rabbitmq y mailpit; healthcheck `wget -qO- http://127.0.0.1:$$PORT/health/ready`; sin `ports`.
  - En `gateway`: `ENTRADAS_AVISOS_URL: http://entradas-avisos:4004`, `ENTRADAS_AVISOS_TIMEOUT_MS: ${ENTRADAS_AVISOS_TIMEOUT_MS:-3000}` y `depends_on` `entradas-avisos` sano.
  - `smoke-f5.mjs` (Node sin dependencias, con la forma de `smoke-f3.mjs`):
    1. Entra como demo, retiene 2 asientos y paga con resultado aprobado (los mismos pasos que `smoke-f3.mjs`, copiados).
    2. Sondea `GET /api/tickets?reservationId=` hasta ver 2 entradas (90 s como máximo).
    3. `POST /tickets/{id}/verify` con su `qrPayload`: `valid` y después `already_used`.
    4. `GET /reservations/{id}/email` con `status` `SENT` (sondeo de 30 s).
    5. Mailpit `GET http://127.0.0.1:8025/api/v1/search?query=to:<correo>` → 1 mensaje.
    6. Lee de `reservas_db` el sobre de `reservation.confirmed` de esa reserva (`outbox.payload` e `id`, con `docker compose exec -T postgres psql`) y lo republica dos veces con `POST http://127.0.0.1:15672/api/exchanges/%2F/ticketera/publish` (`routing_key` igual al `type`; `properties.message_id`; credenciales `RABBITMQ_USER` y `RABBITMQ_PASSWORD` de `.env` o `.env.example`).
    7. Espera 5 s: siguen 2 entradas y 1 correo en Mailpit.
    - Imprime un `OK` por paso. Si falla, nombra el paso y termina con código 1. No imprime el correo del comprador ni el `qrPayload`.

- [ ] **Paso 1:** Escribir `smoke-f5.mjs` y correrlo sin el servicio en compose → FALLA en el paso 2.
- [ ] **Paso 2:** Modificar `compose.yaml` y `package.json`.
- [ ] **Paso 3:** `docker compose up -d --build --wait && pnpm smoke && pnpm smoke:f2 && pnpm smoke:f3 && pnpm smoke:f5` → PASA.

**Criterios de aceptación:**
- CA9.1 El correo aparece una vez en Mailpit aunque el mensaje se reentregue (hoja de ruta, F5).
- CA9.2 Las pruebas de humo anteriores siguen pasando.

### Tarea 10: `lib/tickets.ts` y `TicketCard`

**Archivos:**
- Crear: `apps/web/src/lib/tickets.ts`, `apps/web/src/lib/tickets.test.ts`, `apps/web/src/components/TicketCard.tsx`, `TicketCard.module.css`, `TicketCard.test.tsx`

**Interfaces:**
- Consume: esquemas de T1. El mismo `request` y el mismo manejo de errores que `lib/reservations.ts` (copiado; no se modifica ese archivo).
- Produce:
  - `fetchTickets(reservationId?: string): Promise<Ticket[]>`, `verifyTicket(id: string, qrPayload: string): Promise<TicketVerifyResponse>`, `fetchEmailPreview(reservationId: string): Promise<EmailPreview | null>` (`null` con 404).
  - `<TicketCard ticket={Ticket} />`: nombre y fecha del evento, asiento, imagen del QR (`alt` "QR de la entrada, asiento F7") y código en JetBrains Mono. El botón "Probar validación" muestra el resultado en una región `aria-live="polite"`: "Entrada válida", "Esta entrada ya se usó", "Demo vencida: esta entrada ya no vale" o "El código no es válido". Si `demoExpired`, chip "Demo vencida", sin QR y sin botón. Mientras valida, el botón queda deshabilitado con `aria-busy`. Un error de red muestra `InlineError`.

- [ ] **Paso 1: Pruebas que fallan**
  - `tickets.test.ts`: `fetchTickets('r1')` pide `/api/tickets?reservationId=r1` con `credentials: 'same-origin'`; una respuesta que no cumple el esquema lanza; `fetchEmailPreview` da `null` con 404.
  - `TicketCard.test.tsx`: muestra el asiento, el código y una `img` con su `alt`; al pulsar, llama `verifyTicket` con el `qrPayload` y muestra "Entrada válida"; la segunda vez, "Esta entrada ya se usó"; una vencida muestra "Demo vencida" y no tiene `img` ni botón.
- [ ] **Paso 2:** `pnpm --filter @ticketera/web test` → FALLA.
- [ ] **Paso 3:** Implementar con `ui-ux-pro-max:ui-ux-pro-max` y `ui-ux-pro-max:design-system`. Tarjeta `--surface`, radio 16 px, chip con radio 999 px; el QR sobre un fondo claro con margen, para que se pueda leer.
- [ ] **Paso 4:** `pnpm --filter @ticketera/web test && pnpm --filter @ticketera/web lint && pnpm --filter @ticketera/web typecheck` → PASA.

**Criterios de aceptación:**
- CA10.1 `TicketCard` cumple §11.3 y el resultado no depende solo del color (texto e ícono).

**Verificación del lote 3 completo:** el paso 3 de T9 y `pnpm --filter @ticketera/web test` → PASA.

## Lote 4

### Tarea 11: Pantalla "Confirmación"

**Archivos:**
- Crear: `apps/web/src/components/TicketsConfirmation.{tsx,module.css,test.tsx}`, `apps/web/src/components/EmailPreview.{tsx,module.css,test.tsx}`
- Modificar: `apps/web/src/components/PaymentPage.tsx`, `apps/web/src/components/PaymentPage.test.tsx`

**Interfaces:**
- Consume: `fetchTickets`, `fetchEmailPreview` y `TicketCard` (T10); `usePolling`, `Skeleton` e `InlineError`.
- Produce:
  - `<TicketsConfirmation reservation={Reservation} />`: título "Pago aprobado" (recibe el foco una vez, como en F3), "Tus asientos F7, F8 ya son tuyos.", el código de compra y "Volver a eventos". Debajo, por estado:
    - **Cargando**, sin entradas y antes de 10 s: "Emitiendo entradas" con un Skeleton por asiento.
    - **Error**, sin entradas a los 10 s o tras 2 fallas seguidas: "Tus entradas llegarán en unos segundos", y sigue sondeando.
    - **Con datos**, cuando llegan tantas entradas como asientos: la lista de `TicketCard`, "Te enviamos un correo" y `EmailPreview`. El sondeo de entradas se detiene ahí. La vista previa se sondea cada 2 s hasta `status` distinto de `PENDING`, con 30 s como máximo.
  - `<EmailPreview email={EmailPreview} />`: "Para", "Asunto" y el texto en un bloque de solo lectura (texto plano, `white-space: pre-wrap`). Con `PENDING`, "Enviando…"; con `FAILED`, "No pudimos enviar el correo; tus entradas siguen aquí".
  - `PaymentPage`: con `CONFIRMED`, renderiza `TicketsConfirmation` en lugar de `PaymentStatus` y del resumen. Los demás estados no cambian. No se toca `PaymentStatus.tsx`.
  - Intervalo de sondeo de entradas: 1000 ms.

- [ ] **Paso 1: Pruebas que fallan**
  - `TicketsConfirmation.test.tsx` (temporizadores falsos): sin entradas muestra "Emitiendo entradas"; a los 10 s, "Tus entradas llegarán en unos segundos"; con 2 entradas de 2 asientos, dos `TicketCard`, "Te enviamos un correo" y el asunto de la vista previa; deja de pedir entradas.
  - `EmailPreview.test.tsx`: un texto con `<b>` se muestra literal; `FAILED` muestra su mensaje.
  - `PaymentPage.test.tsx` (cambia): con `CONFIRMED`, "Pago aprobado" y "Emitiendo entradas"; ya no muestra el resumen "Total pagado" de F3.
- [ ] **Paso 2:** `pnpm --filter @ticketera/web test` → FALLA.
- [ ] **Paso 3:** Implementar con `ui-ux-pro-max:ui-ux-pro-max` y `ui-ux-pro-max:design-system`. Una columna de 480 px como máximo; en 1440 px las entradas van en una grilla de 2 columnas dentro de un contenedor de 960 px como máximo.
- [ ] **Paso 4:** `pnpm --filter @ticketera/web test && pnpm --filter @ticketera/web lint && pnpm --filter @ticketera/web typecheck` → PASA.

**Criterios de aceptación:**
- CA11.1 La confirmación muestra las entradas con QR, "Te enviamos un correo" y la vista previa (§11.4 y decisión 3).
- CA11.2 "Pago aprobado" y "Volver a eventos" se conservan, así que `payment.e2e.ts` no cambia.

### Tarea 12: "Mis entradas" y enlace en `TopBar`

**Archivos:**
- Crear: `apps/web/src/app/tickets/page.tsx`, `apps/web/src/components/TicketList.{tsx,module.css,test.tsx}`
- Modificar: `apps/web/src/components/TopBar.tsx`, `apps/web/src/components/TopBar.module.css`, `apps/web/src/components/TopBar.test.tsx`

**Interfaces:**
- Consume: `fetchTickets` y `TicketCard` (T10); `Skeleton` e `InlineError`; `useSession`.
- Produce:
  - `/tickets` → `<TicketList />` con título "Mis entradas": Skeleton al cargar; "Aún no tienes entradas" con el enlace "Ver eventos" si está vacía; la lista de `TicketCard`, más reciente primero, agrupada por evento; si hay error, `InlineError` con "Reintentar". Un 401 lleva a `/login?motivo=sesion&next=/tickets`.
  - `TopBar`: con sesión, enlace "Mis entradas" a `/tickets`. `aria-current="page"` según `usePathname()` (hoy está fijo en "Eventos").

- [ ] **Paso 1: Pruebas que fallan**
  - `TicketList.test.tsx`: vacía → "Aún no tienes entradas"; error → mensaje y "Reintentar", y al pulsar vuelve a pedir; 2 entradas de dos eventos → 2 encabezados de evento; 401 → `push` al login con `next=/tickets`.
  - `TopBar.test.tsx` (cambia): con sesión aparece "Mis entradas"; sin sesión no; en `/tickets`, `aria-current` está en "Mis entradas" y no en "Eventos".
- [ ] **Paso 2:** `pnpm --filter @ticketera/web test` → FALLA.
- [ ] **Paso 3:** Implementar con `ui-ux-pro-max:ui-ux-pro-max` y `ui-ux-pro-max:design-system`. En 375 px, el enlace cabe sin cortar el nombre del usuario (el nombre se trunca con elipsis).
- [ ] **Paso 4:** `pnpm --filter @ticketera/web test && pnpm --filter @ticketera/web lint && pnpm --filter @ticketera/web typecheck && pnpm --filter @ticketera/web build` → PASA.

**Criterios de aceptación:**
- CA12.1 "Mis entradas" cumple los 4 estados de §11.4.

**Verificación del lote 4 completo:** `pnpm build && pnpm typecheck && pnpm lint && pnpm test` → PASA.

## Lote 5

### Tarea 13: Pruebas visuales de entradas

**Archivos:**
- Crear: `apps/web/e2e/visual/tickets.visual.ts`, sus capturas en `apps/web/e2e/visual/__screenshots__/`
- Modificar: `apps/web/e2e/visual/payment.visual.ts` y su captura `aprobado` (ahora con rutas falsas de entradas y correo)

**Interfaces:**
- Consume: las pantallas de T11 y T12, con `page.route` y el reloj fijo, como `payment.visual.ts`.

- [ ] **Paso 1:** Escribir los estados en 375×812 y 1440×900 con `reducedMotion: 'reduce'`: confirmación `emitiendo`, `llegaran`, `con-entradas` (con vista previa `SENT`) y `correo-fallido`; mis entradas `vacia`, `cargando`, `lista` (una válida, una usada y una "Demo vencida") y `error`; `TicketCard` después de "Probar validación" (`valida` y `ya-usada`).
- [ ] **Paso 2:** `pnpm --filter @ticketera/web test:visual --update-snapshots`, revisar cada captura a mano contra §11.2 y §11.4, y después `pnpm --filter @ticketera/web test:visual` → PASA.

**Criterios de aceptación:**
- CA13.1 Sin desbordes en 375 px. El foco es visible en "Probar validación" y en "Mis entradas".

### Tarea 14: Prueba e2e de la compra con entradas

**Archivos:**
- Crear: `apps/web/e2e/tickets.e2e.ts`

**Interfaces:**
- Consume: compose completo (T9) y la web (T11 y T12).

- [ ] **Paso 1:** Escribir `tickets.e2e.ts`: entrar como demo, retener 2 asientos, pagar con resultado aprobado y esperar "Te enviamos un correo" y 2 QR en la confirmación. Comprobar que la vista previa tiene el asunto `Tus entradas para <evento>`. "Probar validación" en la primera entrada da "Entrada válida" y luego "Esta entrada ya se usó". Ir a "Mis entradas" desde `TopBar` y ver 2 entradas, con la primera usada. Un segundo invitado, en otro contexto, ve "Aún no tienes entradas" y recibe 404 al abrir `/api/tickets/<id del primero>`.
- [ ] **Paso 2:** `docker compose up -d --build --wait && pnpm test:e2e` → PASA, incluidas las e2e de F2 y F3.

**Criterios de aceptación:**
- CA14.1 Cubre los 4 criterios de la hoja de ruta desde el navegador (el de Mailpit lo cubre T9).

**Verificación del lote 5 completo:** `pnpm test:all && pnpm --filter @ticketera/web test:visual && pnpm test:e2e && pnpm smoke:f5` → PASA.

## Cómo se comprueba F5 completa

| Criterio (hoja de ruta) | Prueba |
| --- | --- |
| Después de pagar, el comprador ve sus entradas con QR | `tickets.e2e.ts`; `TicketsConfirmation.test.tsx`; `smoke-f5.mjs` paso 2 |
| El correo aparece en Mailpit una vez, aunque el mensaje se reentregue | `consumer.int.test.ts` y `dispatcher.int.test.ts`; `smoke-f5.mjs` pasos 5 a 7 |
| La confirmación muestra la vista previa del correo | `tickets.e2e.ts`; `EmailPreview.test.tsx`; `tickets.visual.ts` |
| "Probar validación" responde "válida" y luego "ya usada" | `tickets-api.int.test.ts` (incluida la concurrencia); `TicketCard.test.tsx`; `tickets.e2e.ts`; `smoke-f5.mjs` paso 3 |
| Cada invitado ve solo sus entradas (§9) | `tickets-proxy.int.test.ts`; `isolation.int.test.ts`; `tickets-api.int.test.ts`; `tickets.e2e.ts` |

## Comandos (para `AGENTS.md`)

- `pnpm --filter @ticketera/entradas-avisos test` · `… test:int`
- `pnpm smoke:f5` (con compose arriba)
- `pnpm --filter @ticketera/web test:visual`

## Preguntas abiertas

1. **Dueño por correo (decisión 4).** Es correcto hoy porque el correo es único e inmutable por usuario. Si el propietario prefiere el `userId`, hay que sumarlo al payload de `reservation.confirmed` y a `services/reservas/src/payments/payment-result.handler.ts`, que también toca F4. Propuesta: dejar el correo en F5 y evaluar el cambio después del merge de F4.
2. **Choques posibles con F4 en paralelo:** `packages/contracts/src/{messages,api}.ts` (si F4 suma `payments.refund` o códigos de error), `compose.yaml`, `services/gateway/src/{config,app.module}.ts`, `.env.example`, `pnpm-lock.yaml` y `apps/web/src/components/PaymentPage.tsx` (si F4 cambia la pantalla de pago para "Venció; el cobro fue reembolsado"). Son agregados en zonas distintas. Se resuelven al integrar la segunda rama. F5 no toca `PaymentStatus.tsx`.
3. **Emisor de `reservation.demo_expired`:** queda para F6, junto con `GUEST_PURCHASE_TTL_MIN`. Hasta entonces, "Demo vencida" solo se ve en las pruebas.
4. **Correo doble si el proceso muere entre el SMTP y el commit (decisión 5).** Se acepta en local. ¿Basta con documentarlo?

## Lotes

| Lote | Tareas | Archivos que tocan | Pruebas existentes que cambia | Depende de |
| --- | --- | --- | --- | --- |
| 0 | T1 contratos de entradas, `demo_expired` y `x-user-email`; T2 esqueleto de `entradas-avisos` y dependencias | T1: `packages/contracts/src/{tickets,messages,auth,api,index}.ts`, `packages/contracts/test/tickets.test.ts`. T2: `services/entradas-avisos/{package.json,tsconfig.json,tsconfig.build.json,jest.config.js,src/main.ts}`, `pnpm-lock.yaml`, `.env.example` | `packages/contracts/test/messages.test.ts`, `packages/contracts/test/api.test.ts` | — |
| 1 | T3 base, config, salud y Dockerfile; T4 firma, QR y plantilla del correo; T5 proxy en `gateway` | T3: `services/entradas-avisos/src/{app.module,config,main}.ts`, `src/db/**`, `src/health/{health.controller,postgres.indicator}.ts`, `src/{tickets/tickets,messaging/messaging,notifications/notifications}.module.ts`, `Dockerfile`, `test/{config,migrations.int,health.int}.test.ts`. T4: `src/tickets/{ticket-code,qr-image}.ts`, `src/notifications/email-template.ts`, `test/{ticket-code,qr-image,email-template}.test.ts`. T5: `services/gateway/src/tickets/{entradas.client,tickets.controller}.ts`, `services/gateway/src/{config,app.module}.ts`, `services/gateway/test/tickets-proxy.int.test.ts` | `services/gateway/test/config.test.ts`, `services/gateway/test/isolation.int.test.ts` | 0 |
| 2 | T6 consumidor; T7 rutas internas y vista previa; T8 despachador de correos | T6: `src/messaging/{messaging.module,confirmed.handler,demo-expired.handler}.ts`, `src/health/{rabbitmq.indicator,health.controller}.ts`, `test/consumer.int.test.ts`. T7: `src/tickets/{tickets.module,tickets.controller,email-preview.controller,tickets.repository}.ts`, `test/tickets-api.int.test.ts`. T8: `src/notifications/{notifications.module,notification.dispatcher,mailer}.ts`, `test/dispatcher.int.test.ts` (todo bajo `services/entradas-avisos/`) | `services/entradas-avisos/test/health.int.test.ts` (T6 suma rabbitmq a `ready`) | 1 |
| 3 | T9 compose y `smoke-f5`; T10 `lib/tickets.ts` y `TicketCard` | T9: `compose.yaml`, `scripts/smoke-f5.mjs`, `package.json` (scripts). T10: `apps/web/src/lib/tickets{,.test}.ts`, `apps/web/src/components/TicketCard.{tsx,module.css,test.tsx}` | — | 2 |
| 4 | T11 Confirmación; T12 Mis entradas y `TopBar` | T11: `apps/web/src/components/{TicketsConfirmation,EmailPreview}.{tsx,module.css,test.tsx}`, `apps/web/src/components/PaymentPage.tsx`. T12: `apps/web/src/app/tickets/page.tsx`, `apps/web/src/components/TicketList.{tsx,module.css,test.tsx}`, `apps/web/src/components/TopBar.{tsx,module.css}` | `apps/web/src/components/PaymentPage.test.tsx`, `apps/web/src/components/TopBar.test.tsx` | 3 |
| 5 | T13 pruebas visuales; T14 e2e | T13: `apps/web/e2e/visual/tickets.visual.ts`, `apps/web/e2e/visual/__screenshots__/**`. T14: `apps/web/e2e/tickets.e2e.ts` | `apps/web/e2e/visual/payment.visual.ts` | 4 |

**Por qué este orden:** los contratos y el lockfile van primero porque todos los usan. Las piezas puras del servicio y el proxy de `gateway` no dependen entre sí y validan sus bordes antes del consumidor. El consumidor, las rutas y el despachador comparten solo el esquema de T3, así que van juntos en el lote 2. La web de entradas espera a que exista el servicio para que T9 pruebe todo con compose. Las capturas y la e2e cierran cuando las pantallas ya no cambian. T6 modifica `health.controller.ts` de T3 en un lote posterior, y por eso no comparte archivos dentro del lote 2.

## Dependencias nuevas

- `@ticketera/entradas-avisos` (dependencias): `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express`, `@nestjs/terminus`, `@ticketera/contracts`, `@ticketera/messaging`, `@ticketera/observability`, `amqp-connection-manager`, `amqplib`, `kysely`, `nestjs-pino`, `pg`, `pino`, `pino-http`, `reflect-metadata`, `rxjs`, `zod` (las mismas versiones que `services/reservas`), más `nodemailer` y `qrcode`.
- `@ticketera/entradas-avisos` (desarrollo): `@nestjs/testing`, `@testcontainers/postgresql`, `@testcontainers/rabbitmq`, `testcontainers`, `@types/amqplib`, `@types/pg`, `@types/supertest`, `supertest` (las mismas versiones que `services/reservas`), más `@types/nodemailer` y `@types/qrcode`.
- `@ticketera/gateway`, `@ticketera/web` y `packages/*`: ninguna.
