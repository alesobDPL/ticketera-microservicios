# F2 · Invitado y retención de asientos · plan de implementación

[Volver al inicio](../../00-inicio.md) · [Hoja de ruta](../../hoja-de-ruta.md) · [Diseño del MVP](../specs/2026-12-15-ticketera-mvp-design.md)

Estado: **Aprobado 2026-12-16** por el propietario, en bloque, con las 5 [preguntas abiertas](#preguntas-abiertas) resueltas según la recomendación de cada una.

> **Cómo se ejecuta:** por encargos a Codex, un encargo por tarea (el lote 0 es un solo encargo). Codex no hace commits: los scripts registran su trabajo. Cada paso usa casillas (`- [ ]`) para el seguimiento.

**Objetivo:** que un visitante entre como invitado (o con un usuario fijo en local), abra el plano de un evento, retenga hasta 6 asientos durante 10 minutos, los suelte o los vea vencer, y que dos sesiones nunca retengan el mismo asiento.

**Arquitectura:** nace `reservas` (NestJS + Kysely sobre `reservas_db` y Redis), dueño del estado de los asientos, de las retenciones, de la caché de disponibilidad y del barrido. `gateway` suma usuarios, sesión con JWT en cookie y rate limit, y compone el plano con la estructura de `eventos` y los estados de `reservas`. Pasa el id del usuario a `reservas` en una cabecera interna. `web` suma sesión, login y la pantalla del plano con sondeo cada 2 s.

**Stack:** el de F1, más `@nestjs/jwt`, `cookie-parser` y `argon2` en `gateway`, y k6 en un contenedor del perfil `load`.

**Spec:** [docs/superpowers/specs/2026-12-15-ticketera-mvp-design.md](../specs/2026-12-15-ticketera-mvp-design.md), con sus ampliaciones de F2 (**Aprobado 2026-12-16**). Secciones que usa F2: §5.1, §5.5, §6.1, §7.1, §7.2, §8, §9, §10, §11.3 a §11.5, §12 y §13.

## Decisiones de este plan

Son decisiones del constructor (spec §14) o detalles que el spec deja abiertos. Se aprueban con el plan.

1. **Todas las dependencias y el lockfile cambian en el lote 0.** Es la lección de la tarea 3b de F1. Las tareas siguientes solo pueden cambiar el campo `scripts` del `package.json` de su paquete.
2. **Cabecera interna del usuario: `x-user-id`** (`INTERNAL_USER_HEADER` en `contracts`). `gateway` nunca la copia del cliente: arma cada pedido interno con solo `x-correlation-id`, `x-user-id` y `content-type`. Los datos del comprador (tipo, nombre y correo) van en el cuerpo de `POST /reservations` interno.
3. **`reservas` escucha en 4002**, publicado solo en `127.0.0.1` como los demás servicios.
4. **Sesión:** cookie `ticketera_session`, `httpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age` de 12 h y `Secure` si `COOKIE_SECURE=true`. JWT HS256 con `@nestjs/jwt` (es CommonJS, como el resto de los servicios), con `sub` (id) y `type` (`fixed` o `guest`). `JWT_SECRET` de al menos 32 caracteres.
5. **Usuarios fijos:** "Ana Demo" (`ana@demo.local`) y "Bruno Demo" (`bruno@demo.local`), como constantes en el código del seed. Sus contraseñas vienen de `FIXED_USER_1_PASSWORD` y `FIXED_USER_2_PASSWORD`. `gateway` los siembra al arrancar (upsert del hash argon2, así un cambio en `.env` se aplica). Si `FIXED_LOGIN_ENABLED=true`, las dos contraseñas son obligatorias. Ver [pregunta 2](#preguntas-abiertas).
6. **Usuarios de carga:** `load-001@demo.local` … `load-NNN@demo.local`, con `LOAD_USERS_COUNT` (por defecto 0) y una contraseña común `LOAD_USERS_PASSWORD`, hasheada una sola vez. Su tipo es `fixed` y entran por `POST /auth/login`, que el perfil de carga mantiene encendido.
7. **Invitados:** nombre al azar de dos listas fijas en español (animal y color, por ejemplo "Puma Turquesa") y correo `guest-<uuid>@demo.local`.
8. **`web` sabe si el login fijo está encendido** leyendo `FIXED_LOGIN_ENABLED` del entorno del servidor de Next en la página `/login` (componente de servidor, `dynamic = 'force-dynamic'`). No hay ruta nueva en `gateway`. Ver [pregunta 3](#preguntas-abiertas).
9. **Rate limit propio,** sin librería: `INCR` + `EXPIRE` en Redis con ventana fija, clave `rl:<categoría>:<u|ip>:<id>:<inicio de ventana>`. Cuatro categorías configurables como `máximo/segundos`: `RATE_LIMIT_GUEST=5/600`, `RATE_LIMIT_LOGIN=10/300`, `RATE_LIMIT_WRITE=30/60` y `RATE_LIMIT_READ=300/60`. `/health/*` no cuenta.
10. **Barrido con `setInterval`** dentro de `reservas` (sin `@nestjs/schedule`), arrancado en `onApplicationBootstrap` y detenido en `onModuleDestroy`. `SWEEP_ENABLED=false` lo apaga en las pruebas que no lo usan.
11. **Estados de un asiento en `event_seats`:** `available`, `held` o `sold`, con `reservation_id` solo en `held` (spec §8). El id del asiento es la etiqueta (`F7`), como en F1.
12. **Rutas internas de `reservas`:** `GET /events/:eventId/seat-states`, `GET /availability`, `POST /reservations`, `GET /reservations/active?eventId=`, `GET /reservations/:id` y `DELETE /reservations/:id`. Ninguna se publica por `gateway` tal cual: `gateway` compone y valida.
13. **Caché de disponibilidad en `reservas`:** claves `seat-states:<eventId>` y `availability`, con vida de 1 s. Después del commit de una retención, una liberación o un vencimiento se borran la del evento y `availability`.
14. **Chips:** `available == 0` → `sold_out`; `available / total < 0,15` → `few_left`; si no, `available`. Si `reservas` no responde o no trae el evento, `null`.
15. **Asiento que está en `eventos` y no en `reservas`:** `gateway` lo devuelve como `sold` (no disponible) y registra un `warn` por pedido, con la lista.
16. **Un asiento pedido que no existe en el evento:** 400 `invalid_seats`, en `gateway` (contra el plano de `eventos`) y otra vez en `reservas` (contra `event_seats`).
17. **Etiquetas de accesibilidad de `Seat`:** "Asiento F7, disponible", "Asiento F7, seleccionado", "Asiento F7, retenido por otra persona", "Asiento F7, vendido" y "Asiento F7, retenido por ti". Un `held` de la API es "retenido por otra persona" salvo que esté en la retención activa del usuario.
18. **Tiempos de la interfaz:** `HoldTimer` cuenta desde `secondsLeft` con el reloj monotónico del navegador (`performance.now()`), no con `Date`.
19. **Registro del sondeo:** `createLoggerParams` gana la opción `debugPaths` y fija el nivel por estado (5xx `error`, 4xx `warn`, el resto `info`, o `debug` si la ruta coincide con `debugPaths`).
20. **`GET /reservations/{id}`** entra en F2 en versión mínima (solo dueño; 404 en otro caso), porque la prueba de aislamiento del spec §12 pide "ver" la reserva de otro. Ver [pregunta 1](#preguntas-abiertas).

## Restricciones globales

- Todas las de F1 siguen vigentes: Node 22, NestJS 11, Next.js 15, TypeScript estricto, pnpm; interfaz en español e identificadores en inglés; `.env` fuera del repo; una base por servicio; logs JSON con `service`, `instanceId`, `correlationId`, `level` y `msg`; health en cada servicio; CLP entero; solo tokens CSS de §11.2.
- Retención de 10 min, máximo 6 asientos por compra, barrido cada 5 s (spec §6.1, §7.1).
- `lock_timeout` 1 s, `statement_timeout` 2 s e `idle_in_transaction_session_timeout` 5 s en `reservas`; `statement_timeout` 1 s en `gateway` y `eventos`; `query_timeout` del pool 2,5 s en `reservas` y 1,5 s en `gateway` y `eventos`; timeout HTTP de `gateway` a `reservas` 3 s (spec §6.1).
- Aislamiento `READ COMMITTED`. Orden de bloqueo en todo `reservas`: primero la fila de la reserva, si la hay, y después sus asientos con `ORDER BY seat_id`. La retención solo bloquea asientos (spec §7.1).
- Toda transición de una reserva bloquea su fila, revisa el estado y, si no es el esperado, no hace nada y lo registra (spec §7.2).
- Las rutas de reservas buscan siempre por id **y** por `userId`; la reserva de otro responde 404 (spec §9).
- Sin RabbitMQ, outbox, `packages/messaging`, pagos ni consola en F2 (spec §7.1, §8).
- Nunca se versionan secretos: `.env.example` solo con valores ficticios.
- Solo se instalan las librerías de [Dependencias nuevas](#dependencias-nuevas).
- Las pruebas con Docker se llaman `*.int.test.ts`. Si el sandbox de Codex no tiene Docker, Codex las marca `no_ejecutado` y Claude las corre en la auditoría.

## Foco de revisión

Cada línea tiene su prueba en la tarea indicada.

1. **Cabeceras falsificadas por el cliente** (`x-user-id` con el id de otro, `x-forwarded-for` inventado, `x-correlation-id`): `gateway` las ignora; la reserva de otro sigue en 404 y la clave del rate limit no cambia (tareas 4 y 6, y el smoke de la tarea 11).
2. **Retención vencida que el barrido aún no procesa** (`HELD` con `expiresAt <= now()`): `GET /reservations/active` responde 404, un nuevo intento recibe `active_hold_exists`, y soltarla sigue funcionando (tarea 5).
3. **JWT alterado, vencido o firmado con otra clave:** en rutas públicas se trata como anónimo y en las protegidas responde 401 `unauthorized`, nunca 500 (tarea 4).
4. **Reloj del navegador desfasado** (adelantado una hora): el temporizador sigue mostrando lo que dice `secondsLeft` del servidor (tarea 9).
5. **Un asiento elegido pasa a ocupado en el siguiente sondeo,** o la pestaña estuvo oculta: se quita de la selección con el aviso de 409, el sondeo se pausa oculto y se reanuda al volver (tarea 10). Ver [pregunta 4](#preguntas-abiertas).

---

## Estructura de archivos

```text
packages/contracts/src/
  seats.ts            SeatStatus, SeatMapResponse, CatalogEventDetail, SeatStates, AvailabilityCounts
  reservations.ts     ReservationStatus, Reservation, CreateHoldRequest, InternalCreateHoldRequest, constantes
  auth.ts             UserType, Me, LoginRequest, SESSION_COOKIE, INTERNAL_USER_HEADER
  api.ts              ApiErrorSchema suma campos opcionales
packages/observability/src/logger.ts   opción debugPaths y nivel por estado
services/eventos/src/catalog/          ruta de detalle
services/reservas/                     servicio nuevo
  src/config.ts, main.ts, app.module.ts, redis.ts
  src/db/database.ts, migrate.ts, migrations/0001_reservations.ts
  src/seats/seed.ts, seat-states.controller.ts, availability.cache.ts, seats.repository.ts
  src/reservations/reservations.controller.ts, reservations.service.ts, reservations.repository.ts, errors.ts
  src/sweep/expiry.sweeper.ts
  src/health/
  Dockerfile
services/gateway/src/
  db/database.ts, migrate.ts, migrations/0001_users.ts
  auth/ (users, sesión, invitado, login, /me)
  rate-limit/ (client-ip, limiter, guard, decorador)
  catalog/ (detalle, plano y chips)
  reservations/ (proxy validado a reservas)
apps/web/src/
  app/login/page.tsx, app/events/[id]/page.tsx
  components/ SessionProvider, LoginForm, SeatMap, Seat, SeatLegend, PurchaseSummary, HoldTimer, EventDetail
  lib/session.ts, lib/reservations.ts, lib/use-polling.ts
apps/web/e2e/  reservation.e2e.ts, visual/event.visual.ts, visual/login.visual.ts
load/k6/hold.js, load/k6/invariant.sql
scripts/smoke-f2.mjs, scripts/load-hold.mjs
```

Todos los `package.json` nuevos o con dependencias nuevas, y `pnpm-lock.yaml`, quedan listos en el lote 0.

---

## Lote 0

Un solo encargo. Deja los contratos, las dependencias y el esqueleto de `reservas` para que los lotes siguientes corran en paralelo.

### Tarea 1: contratos, dependencias y esqueleto de `reservas`

**Archivos:**
- Crear: `packages/contracts/src/{seats,reservations,auth}.ts`, `packages/contracts/test/{seats,reservations,auth}.test.ts`, `packages/observability/test/logger-levels.test.ts`, `services/reservas/{package.json,tsconfig.json,tsconfig.build.json,jest.config.js}`
- Modificar: `packages/contracts/src/{api.ts,index.ts}`, `packages/observability/src/logger.ts`, `services/gateway/package.json`, `pnpm-lock.yaml`, `package.json` (raíz, solo `scripts`), `.env.example`, `.gitignore`

**Interfaces:**
- Produce (en `@ticketera/contracts`):
  - `SESSION_COOKIE = 'ticketera_session'`, `INTERNAL_USER_HEADER = 'x-user-id'`, `MAX_SEATS_PER_HOLD = 6`, `HOLD_MINUTES = 10`, `FEW_LEFT_RATIO = 0.15`.
  - `UserTypeSchema = z.enum(['fixed','guest'])`; `MeSchema = { user: { id: uuid, name: string, type: UserType } }`; `LoginRequestSchema = { email: email, password: string min 1 max 200 }`.
  - `SeatStatusSchema = z.enum(['available','held','sold'])`.
  - `CatalogEventDetailSchema = { event: CatalogEvent, layout: { rows: string[], seatsPerRow: int, aisleAfter: int }, seats: { seatId, row, number, label }[] }` (respuesta interna de `eventos`).
  - `SeatStatesSchema = { eventId: uuid, seats: { seatId: string, status: SeatStatus }[] }` (interna de `reservas`).
  - `AvailabilityCountsSchema = { events: { eventId: uuid, total: int, available: int }[] }` (interna de `reservas`).
  - `EventDetailResponseSchema = { event: EventSummary }` y `SeatMapResponseSchema = { eventId, layout: {rows, seatsPerRow, aisleAfter}, seats: { seatId, row, number, label, status: SeatStatus }[] }` (públicas).
  - `ReservationStatusSchema = z.enum(['HELD','PAYMENT_PENDING','CONFIRMED','CANCELLED','EXPIRED','DEMO_EXPIRED'])`.
  - `ReservationSchema = { id: uuid, eventId: uuid, status, seats: { seatId, label }[], totalClp: int ≥ 0, expiresAt: ISO datetime, secondsLeft: int ≥ 0 }`; `ReservationResponseSchema = { reservation: Reservation }`.
  - `CreateHoldRequestSchema = { eventId: uuid, seatIds: string[] de 1 a 6, sin repetidos }` (pública).
  - `InternalCreateHoldRequestSchema = CreateHoldRequest & { buyer: { type: UserType, name, email }, event: { name, startsAt, priceClp } }`.
  - `ApiErrorSchema.error` suma opcionales: `seats?: string[]`, `reservationId?: uuid`, `status?: ReservationStatus`, `retryAfterSeconds?: int`.
  - `ERROR_CODES` con los códigos y mensajes exactos:

    | Código | HTTP | Mensaje |
    | --- | --- | --- |
    | `invalid_request` | 400 | "La solicitud no es válida." |
    | `invalid_seats` | 400 | "Algunos asientos no existen en este evento." |
    | `unauthorized` | 401 | "Tu sesión terminó." |
    | `invalid_credentials` | 401 | "Correo o contraseña incorrectos." |
    | `event_not_found` | 404 | "No encontramos el evento." |
    | `reservation_not_found` | 404 | "No encontramos la reserva." |
    | `not_found` | 404 | "No encontramos lo que buscas." |
    | `seats_unavailable` | 409 | "Esos asientos ya no están disponibles." |
    | `active_hold_exists` | 409 | "Ya tienes una retención activa en este evento." |
    | `reservation_not_held` | 409 | "La reserva ya no está retenida." |
    | `rate_limited` | 429 | "Demasiados intentos. Prueba de nuevo en N s." (N = `retryAfterSeconds`) |
    | `reservations_unavailable` | 503 | "Las reservas no están disponibles. Prueba de nuevo." |
- Produce (en `@ticketera/observability`): `createLoggerParams({ …, debugPaths?: RegExp[] })`.

- [ ] **Paso 1: pruebas que fallan.**
  - `seats.test.ts`: `SeatMapResponseSchema` acepta un plano con los 3 estados y rechaza `status: 'mine'`; `CatalogEventDetailSchema` acepta el detalle de Gala de Verano armado con `venueSeats()` (112 asientos).
  - `reservations.test.ts`: `CreateHoldRequestSchema` rechaza 0 y 7 asientos y `['F7','F7']`, acepta 6; `ReservationStatusSchema` acepta los 6 estados; `ReservationSchema` rechaza `totalClp: 18000.5` y `secondsLeft: -1`.
  - `auth.test.ts`: `MeSchema` rechaza `type: 'admin'`; `LoginRequestSchema` rechaza un correo inválido.
  - `api.test.ts` no cambia: sus casos siguen pasando con los campos opcionales nuevos.
  - `logger-levels.test.ts`: con `debugPaths: [/^\/events\/[^/]+\/seats$/]`, un 200 en `/events/x/seats` sale en `debug`, un 200 en `/events` en `info`, un 404 en `warn`, un 429 en `warn` y un 503 en `error`.
- [ ] **Paso 2:** `pnpm --filter @ticketera/contracts test` y `pnpm --filter @ticketera/observability test` → FALLA.
- [ ] **Paso 3: implementar.**
  - Los esquemas en sus archivos y exportados desde `index.ts`. `CreateHoldRequestSchema` usa `.refine` para los repetidos.
  - `logger.ts`: `customLogLevel(req, res, err)` de pino-http con la regla de la decisión 19.
  - `services/reservas/package.json` con las mismas dependencias de `eventos` más `ioredis`, y en desarrollo `@testcontainers/redis`. Configuración de TypeScript y Jest copiada de `eventos`. Scripts `build`, `test`, `test:int`, `lint` y `typecheck` como en `eventos`.
  - `services/gateway/package.json`: suma `kysely`, `@nestjs/jwt`, `cookie-parser`, `argon2` y, en desarrollo, `@types/cookie-parser` y `@ticketera/reservas: workspace:*` (para la prueba de aislamiento de la tarea 6). `services/reservas/package.json` declara `main: dist/main.js`, y su `main.ts` exportará `createApp(config)` como `gateway`.
  - `package.json` raíz: `"smoke:f2": "node scripts/smoke-f2.mjs"` y `"load:hold": "node scripts/load-hold.mjs"`.
  - `.env.example` suma, con valores ficticios: `JWT_SECRET=change-me-jwt-secret-of-at-least-32-chars`, `COOKIE_SECURE=false`, `FIXED_LOGIN_ENABLED=true`, `FIXED_USER_1_PASSWORD=change-me-ana`, `FIXED_USER_2_PASSWORD=change-me-bruno`, `TRUST_PROXY=false`, `RATE_LIMIT_GUEST=5/600`, `RATE_LIMIT_LOGIN=10/300`, `RATE_LIMIT_WRITE=30/60`, `RATE_LIMIT_READ=300/60`, `RESERVAS_TIMEOUT_MS=3000`, `LOAD_USERS_COUNT=0`, `LOAD_USERS_PASSWORD=change-me-load`.
  - `.gitignore` suma `load/k6/out/`.
  - `pnpm install` actualiza el lockfile.
- [ ] **Paso 4:** las dos suites → PASA.
- [ ] **Paso 5:** `pnpm install --frozen-lockfile`, `pnpm build`, `pnpm lint` y `pnpm typecheck` → sin errores (`reservas` todavía no tiene `src`; su `typecheck` y su `test` pasan vacíos con `--passWithNoTests` y un `src/main.ts` mínimo que solo exporta `{}`).

**Criterios de aceptación:**

- CA1.1: los esquemas de esta tarea son la única definición de los cuerpos de F2; ningún servicio declara su propio tipo de reserva o de plano.
- CA1.2: `pnpm install --frozen-lockfile` funciona y ninguna tarea posterior necesita tocar dependencias.
- CA1.3: `.env.example` tiene todas las variables nuevas, solo con valores ficticios.

**Verificación del lote 0 completo:** `pnpm install --frozen-lockfile && pnpm build && pnpm test && pnpm lint && pnpm typecheck` → sin errores. Las pruebas existentes de `contracts` y `observability` pasan sin cambios.

---

## Lote 1

Tres tareas en paralelo, sin archivos en común: `eventos`, la base de `reservas` y la sesión de `gateway`.

### Tarea 2: `eventos`, detalle del evento y timeouts

**Archivos:**
- Modificar: `services/eventos/src/catalog/{events.controller.ts,catalog.repository.ts}`, `services/eventos/src/db/database.ts`
- Pruebas (nuevas): `services/eventos/test/event-detail.int.test.ts`, `services/eventos/test/timeouts.int.test.ts`

**Interfaces:**
- Consume: `CatalogEventDetailSchema`, `ApiErrorSchema` (tarea 1).
- Produce: `GET /events/:id` (interna) → 200 `CatalogEventDetail` (asientos en orden de fila y número) · 404 `event_not_found` · 400 `invalid_request` si `:id` no es UUID.

- [ ] **Paso 1: pruebas que fallan** (con `postgres:17-alpine` y el seed real):
  - el detalle de Gala de Verano trae `layout` `{ rows: A–H, seatsPerRow: 14, aisleAfter: 7 }` y 112 asientos, el primero `A1` y el último `H14`, y cumple el esquema;
  - un UUID inexistente → 404 `event_not_found`; `abc` → 400;
  - `timeouts.int.test.ts`: en una conexión del pool, `SHOW statement_timeout` → `1s`; una consulta `SELECT pg_sleep(2)` falla en menos de 1,6 s.
- [ ] **Paso 2:** `pnpm --filter @ticketera/eventos test:int` → FALLA.
- [ ] **Paso 3: implementar.** `catalog.repository.getEventDetail(id): Promise<CatalogEventDetail | null>`, que lee el evento con su recinto y los asientos de la tabla `seats` del recinto. En `database.ts`, `options: '-c statement_timeout=1000'` y `query_timeout: 1500`.
- [ ] **Paso 4:** → PASA. Las pruebas existentes de `eventos` siguen pasando sin cambios.

> **Errata (Propuesta, 2026-12-16, aprobada por el propietario en la auditoría de E10):** el Paso 4 no se puede cumplir tal cual junto con el Paso 3: el `statement_timeout=1000` del servidor, exigido por el Paso 3, hace que `health.int.test.ts` (prueba "agota el tiempo de espera de una consulta que supera un segundo") falle con SQLSTATE `57014` antes de que dispare el `query_timeout` del cliente. El Paso 4 queda: → PASA, **salvo la aserción de timeout de `health.int.test.ts`, que pasa a esperar `57014`** (`rejects.toMatchObject({ code: '57014' })` en vez de `rejects.toThrow('Query read timeout')`); el resto de esa prueba y las demás de `eventos` siguen sin cambios. Detalle en `docs/privado/encargos/2026-12-16-e10-eventos-detalle-timeouts.md` § Revisión de Claude.

**Criterios de aceptación:**

- CA2.1: el detalle sale de la base de `eventos`, no del archivo de seed.
- CA2.2: los timeouts son los del spec §6.1.

### Tarea 3: `reservas`, servicio base, esquema y seed

**Archivos:**
- Crear: `services/reservas/src/{config.ts,main.ts,app.module.ts,redis.ts}`, `services/reservas/src/db/{database.ts,migrate.ts,migrations/0001_reservations.ts}`, `services/reservas/src/seats/seed.ts`, `services/reservas/src/health/`, `services/reservas/Dockerfile`
- Pruebas (nuevas): `services/reservas/test/{config.test.ts,schema.int.test.ts,seed.int.test.ts,health.int.test.ts}`

**Interfaces:**
- Consume: `SeedFileSchema`/`venueSeats()` de `contracts`, `createLoggerParams` con `correlation: 'propagate'`.
- Produce:
  - `createApp(config: ReservasConfig): Promise<NestExpressApplication>` exportada desde `main.ts`, como en `gateway`.
  - `readConfig()` con `PORT` (4002), `DATABASE_URL`, `REDIS_URL`, `SEED_FILE`, `SWEEP_ENABLED` (por defecto `true`), `SWEEP_INTERVAL_MS` (5000), `LOG_LEVEL`. Error: "Configuración inválida de reservas en X.".
  - `ReservasDatabase` (Kysely) con las tablas:
    - `event_seats(event_id uuid, seat_id text, label text, status text check in ('available','held','sold'), reservation_id uuid null references reservations, primary key (event_id, seat_id))`, con `check ((status = 'held') = (reservation_id is not null))`;
    - `reservations(id uuid pk, user_id uuid, buyer_type text check in ('fixed','guest'), buyer_name text, buyer_email text, event_id uuid, event_name text, event_starts_at timestamptz, price_clp integer, status text check in los 6 estados, expires_at timestamptz, total_clp integer, correlation_id text, created_at timestamptz default now())`, con índice único parcial `reservations_one_active_hold` sobre `(user_id, event_id) where status in ('HELD','PAYMENT_PENDING')` e índice `(status, expires_at)` para el barrido;
    - `reservation_seats(reservation_id uuid references reservations, event_id uuid, seat_id text, label text, primary key (reservation_id, seat_id))`.
  - Pool con `options: '-c statement_timeout=2000 -c lock_timeout=1000 -c idle_in_transaction_session_timeout=5000'` y `query_timeout: 2500`.
  - `seedSeats(db, seedFile): Promise<{ inserted: number }>`: `insert … on conflict do nothing`; Jazz (`seededSoldOut`) entra con todos sus asientos en `sold`.
  - `REDIS` (token de Nest) con un cliente `ioredis` (`lazyConnect`, `maxRetriesPerRequest: 1`).
  - `/health/live` y `/health/ready` (PostgreSQL y Redis).

- [ ] **Paso 1: pruebas que fallan.**
  - `config.test.ts`: sin `DATABASE_URL` → "Configuración inválida de reservas en DATABASE_URL."; los valores por defecto.
  - `schema.int.test.ts`: después de migrar, insertar dos reservas `HELD` del mismo usuario y evento → `23505`; una `HELD` y una `CANCELLED` → ok; un asiento `held` sin `reservation_id` → violación del `check`; `status: 'PAID'` → violación.
  - `seed.int.test.ts`: el seed crea 4 × 112 filas y las de Jazz en `sold`; con una retención activa (asiento `F7` en `held`), correr el seed otra vez deja `F7` en `held` con su reserva e `inserted: 0`.
  - `health.int.test.ts`: `ready` → 200 con ambos arriba; con Redis detenido → 503.
- [ ] **Paso 2:** `pnpm --filter @ticketera/reservas test` y `test:int` → FALLA.
- [ ] **Paso 3: implementar** siguiendo la forma de `eventos`: migraciones en código con el `Migrator`, migrar y sembrar antes de `listen`, seed inválido detiene el arranque. El `Dockerfile` copia el de `eventos` (con `infra/seed/catalog.json`, `EXPOSE 4002`, `USER node`, `TZ=UTC`).
- [ ] **Paso 4:** → PASA.
- [ ] **Paso 5:** `docker build -f services/reservas/Dockerfile .` → termina sin errores.

**Criterios de aceptación:**

- CA3.1: la base impide dos retenciones activas del mismo usuario en un evento y un asiento `held` sin reserva, aunque el código falle.
- CA3.2: reiniciar `reservas` nunca libera una retención (spec §8).
- CA3.3: el esquema no tiene outbox, idempotencia, `confirmedAt` ni `refundStatus` (llegan en F3).

### Tarea 4: `gateway`, usuarios, sesión y rate limit

**Archivos:**
- Crear: `services/gateway/src/db/{database.ts,migrate.ts,migrations/0001_users.ts}`, `services/gateway/src/auth/{users.repository.ts,users.seed.ts,guest-names.ts,session.service.ts,session.middleware.ts,require-session.guard.ts,current-user.decorator.ts,auth.controller.ts,me.controller.ts}`, `services/gateway/src/rate-limit/{client-ip.ts,rate-limiter.ts,rate-limit.guard.ts,rate-limit.decorator.ts}`
- Modificar: `services/gateway/src/{config.ts,app.module.ts,main.ts}`, `services/gateway/src/catalog/events.controller.ts` (solo el decorador `@RateLimit('read')`) y, solo si `argon2` lo necesita para cargar en Alpine, `services/gateway/Dockerfile`
- Pruebas: `services/gateway/test/config.test.ts` (modificar), nuevas `services/gateway/test/{client-ip.test.ts,auth.int.test.ts,rate-limit.int.test.ts,users-seed.int.test.ts}`

**Interfaces:**
- Consume: `MeSchema`, `LoginRequestSchema`, `SESSION_COOKIE`, `ERROR_CODES` (tarea 1).
- Produce:
  - Config nueva: `JWT_SECRET` (≥ 32), `COOKIE_SECURE` (false), `FIXED_LOGIN_ENABLED` (false), `FIXED_USER_1_PASSWORD`, `FIXED_USER_2_PASSWORD` (obligatorias si el login fijo está encendido), `LOAD_USERS_COUNT` (0), `LOAD_USERS_PASSWORD` (obligatoria si el conteo es > 0), `TRUST_PROXY` (false), `RATE_LIMIT_{GUEST,LOGIN,WRITE,READ}` con formato `máximo/segundos`.
  - Tabla `users(id uuid pk, type text check in ('fixed','guest'), name text, email text unique, password_hash text null, created_at timestamptz default now())`. Pool de `gateway` con `statement_timeout` 1 s y `query_timeout` 1500.
  - `SessionUser = { id: string, type: UserType }`; `request.user?: SessionUser` lo llena `SessionMiddleware` en todas las rutas si la cookie es válida; si no, queda anónimo.
  - `RequireSessionGuard` → 401 `unauthorized`; `@CurrentUser()` → `SessionUser`.
  - `clientIp(request, trustProxy: boolean): string`: con `false`, `request.socket.remoteAddress`; con `true`, la última entrada no vacía de `x-forwarded-for` (o el socket si no hay).
  - `@RateLimit('guest' | 'login' | 'write' | 'read')` y `RateLimitGuard` global: clave por `user.id` si hay sesión, si no por `clientIp`. Al pasarse, 429 `rate_limited` con `Retry-After` y `retryAfterSeconds`. Si Redis falla, deja pasar y registra `warn`.
  - Rutas: `POST /auth/guest` (`guest`) → 201 `Me` + cookie · `POST /auth/login` (`login`) → 200 `Me` + cookie, 401 `invalid_credentials`, 404 `not_found` si el login fijo está apagado · `POST /auth/logout` → 204 y borra la cookie · `GET /me` (`read`) → 200 `Me` o 401 `unauthorized`.

- [ ] **Paso 1: pruebas que fallan.**
  - `config.test.ts` (modificar): suma los casos de `JWT_SECRET` corto, login encendido sin contraseñas y `RATE_LIMIT_READ=abc` → error claro. Los casos de F1 se mantienen, con las variables nuevas obligatorias agregadas al objeto base.
  - `client-ip.test.ts`: con `trustProxy=false` y `x-forwarded-for: 1.2.3.4`, devuelve la IP del socket; con `true` y `9.9.9.9, 1.2.3.4`, devuelve `1.2.3.4`.
  - `auth.int.test.ts` (PostgreSQL y Redis): invitado → 201, `Set-Cookie` con `HttpOnly`, `SameSite=Lax`, `Path=/` y `Max-Age=43200`, y `/me` con esa cookie da `type: 'guest'` y correo `@demo.local`; login de Ana con la contraseña buena → 200, con la mala y con un correo inexistente → 401 y el mismo mensaje; con `FIXED_LOGIN_ENABLED=false` → 404; `/me` sin cookie, con un JWT firmado con otra clave, con uno vencido y con basura → 401, nunca 500; logout → la cookie queda con `Max-Age=0`.
  - `rate-limit.int.test.ts`: con `RATE_LIMIT_GUEST=2/600`, el tercer invitado → 429 con `Retry-After` entre 1 y 600 y el mensaje con ese número; un cuarto pedido con `x-forwarded-for` distinto y `TRUST_PROXY=false` → también 429; con Redis detenido → 201 y una línea `warn`; `/health/ready` no cuenta.
  - `users-seed.int.test.ts`: sembrar dos veces deja 2 usuarios fijos; cambiar la contraseña en la config y volver a sembrar hace que la nueva entre y la vieja no; con `LOAD_USERS_COUNT=3` aparecen `load-001` a `load-003@demo.local`.
- [ ] **Paso 2:** `pnpm --filter @ticketera/gateway test` y `test:int` → FALLA.
- [ ] **Paso 3: implementar.**
  - `main.ts`: `app.use(cookieParser())`; `app.set('trust proxy', false)` siempre (la IP la decide `clientIp`). Migrar y sembrar usuarios antes de `listen`.
  - Hash con `argon2.hash` (argon2id, parámetros por defecto); verificar con `argon2.verify` también cuando el correo no existe, contra un hash fijo, para no revelar existencia por tiempo.
  - `SessionMiddleware` se registra para todas las rutas en `AppModule.configure`. El JWT vive 12 h (`expiresIn: '12h'`).
  - Ventana fija: `INCR` y, si el valor es 1, `EXPIRE` con la ventana; `Retry-After` = segundos hasta el fin de la ventana (`TTL`).
- [ ] **Paso 4:** → PASA. `services/gateway/test/events.test.ts` y `health.int.test.ts` siguen pasando (solo se les agregan las variables de config nuevas si las piden).
- [ ] **Paso 5:** `docker build -f services/gateway/Dockerfile .` → termina sin errores y `argon2` carga en la imagen (`docker run --rm <imagen> node -e "require('argon2')"`).

**Criterios de aceptación:**

- CA4.1: ninguna contraseña ni JWT aparece en los logs (la cookie ya está en `redact`).
- CA4.2: la clave del rate limit con sesión es el `userId` del JWT verificado; sin sesión, `clientIp`. Ninguna cabecera del cliente cambia la clave con `TRUST_PROXY=false`.
- CA4.3: credenciales inválidas responden igual exista o no el correo.

**Verificación del lote 1 completo:** `pnpm build && pnpm test:all && pnpm lint && pnpm typecheck` → sin errores.

---

## Lote 2

Tres tareas en paralelo: retener y soltar en `reservas`, la composición de `gateway` y la sesión en `web`.

### Tarea 5: `reservas`, plano, conteos, retener, retomar y soltar

**Archivos:**
- Crear: `services/reservas/src/seats/{seats.repository.ts,availability.cache.ts,seat-states.controller.ts}`, `services/reservas/src/reservations/{reservations.controller.ts,reservations.service.ts,reservations.repository.ts,errors.ts}`
- Modificar: `services/reservas/src/app.module.ts`
- Pruebas (nuevas): `services/reservas/test/{seat-states.int.test.ts,hold.int.test.ts,hold-concurrency.int.test.ts,release.int.test.ts,total.test.ts}`

**Interfaces:**
- Consume: tablas y `REDIS` (tarea 3); `SeatStatesSchema`, `AvailabilityCountsSchema`, `InternalCreateHoldRequestSchema`, `ReservationResponseSchema`, `ERROR_CODES`, `INTERNAL_USER_HEADER` (tarea 1).
- Produce:
  - `GET /events/:eventId/seat-states` → 200 `SeatStates` (evento sin filas → `seats: []`).
  - `GET /availability` → 200 `AvailabilityCounts`.
  - `POST /reservations` (requiere `x-user-id` UUID, si no 401 `unauthorized`) → 201 `ReservationResponse` · 400 `invalid_request` / `invalid_seats` · 409 `seats_unavailable` con `seats` · 409 `active_hold_exists` con `reservationId`.
  - `GET /reservations/active?eventId=` → 200 `ReservationResponse` (solo `HELD` con `expires_at > now()`) · 404 `reservation_not_found`.
  - `GET /reservations/:id` → 200 o 404 (solo del usuario).
  - `DELETE /reservations/:id` → 204 · 404 `reservation_not_found` (no existe o es de otro) · 409 `reservation_not_held` con `status`.
  - `AvailabilityCache.invalidate(eventIds: string[]): Promise<void>` (la usa el barrido, tarea 8).
  - `releaseSeats(trx, reservationId, eventId): Promise<void>` en `seats.repository` (la usa el barrido).
  - `computeTotal(priceClp: number, seatCount: number): number`.

- [ ] **Paso 1: pruebas que fallan** (PostgreSQL y Redis reales; `SWEEP_ENABLED=false`).
  - `total.test.ts`: `computeTotal(18000, 3)` → 54000; `computeTotal(25000, 0)` lanza error.
  - `seat-states.int.test.ts`: Gala recién sembrada → 112 `available`; Jazz → 112 `sold`; `/availability` da `total` 112 y `available` 0 para Jazz; después de una retención de 2 asientos, el pedido siguiente ya ve los 2 en `held` (la caché se borró); con Redis detenido responde igual desde PostgreSQL y registra `warn`.
  - `hold.int.test.ts`: 201 con `status: 'HELD'`, etiquetas, `totalClp` = precio × cantidad, `secondsLeft` entre 595 y 600; asiento inexistente → 400 `invalid_seats`; 7 asientos → 400; un asiento `sold` → 409 `seats_unavailable` con `['A1']`; sin `x-user-id` → 401; la segunda retención del mismo usuario y evento → 409 `active_hold_exists` con el id de la primera; `active` la devuelve, y otro usuario recibe 404 en `active`, en `GET /:id` y en `DELETE /:id`.
  - **Foco 2:** una reserva `HELD` con `expires_at` en el pasado (ajustada por SQL): `active` → 404; una nueva retención del mismo usuario → 409 `active_hold_exists`; `DELETE` → 204 y sus asientos quedan `available`.
  - `hold-concurrency.int.test.ts`:
    - 20 usuarios retienen `F7` en paralelo (`Promise.all`) → exactamente un 201 y 19 × 409 `seats_unavailable`; en la base, `F7` tiene una sola fila en `reservation_seats` de una reserva `HELD`;
    - asientos cruzados: 10 pares de usuarios, uno pide `[B1,B2]` y otro `[B2,B1]` en paralelo → todas las respuestas son 201 o 409, ninguna 5xx;
    - el mismo usuario lanza dos retenciones paralelas con asientos distintos → un 201 y un 409 `active_hold_exists`, y una sola reserva `HELD`;
    - `lock_timeout`: una transacción de prueba bloquea `C3` con `FOR UPDATE` y la mantiene 1,5 s; una retención de `[C3,C4]` responde 409 `seats_unavailable` con `['C3','C4']` y ni `C3` ni `C4` quedan `held`.
  - `release.int.test.ts`: soltar → 204, la reserva en `CANCELLED` y sus asientos `available` sin `reservation_id`; soltar otra vez → 409 con `status: 'CANCELLED'`; soltar la de otro → 404.
- [ ] **Paso 2:** → FALLA.
- [ ] **Paso 3: implementar.** Toda escritura en una transacción `READ COMMITTED`. La retención, en este orden:

  ```text
  SELECT seat_id, label, status FROM event_seats
   WHERE event_id = $1 AND seat_id = ANY($2) ORDER BY seat_id FOR UPDATE
  si faltan filas → 400 invalid_seats
  si alguna no está en 'available' → 409 seats_unavailable con esas
  INSERT reservations (… status 'HELD', expires_at = now() + interval '10 minutes')
    RETURNING …, GREATEST(0, floor(extract(epoch from expires_at - now())))::int AS seconds_left
  INSERT reservation_seats …; UPDATE event_seats SET status 'held', reservation_id …
  COMMIT y después AvailabilityCache.invalidate([eventId])
  ```

  `23505` → `rollback` y buscar la reserva activa del usuario en el evento para `reservationId`. `40P01` y `55P03` → 409 `seats_unavailable` con todos los pedidos. Soltar: `SELECT … FROM reservations WHERE id AND user_id FOR UPDATE`, revisar `HELD`, después los asientos `FOR UPDATE ORDER BY seat_id`, liberarlos y pasar a `CANCELLED`. Un fallo al borrar la caché después del commit se registra en `warn` y no cambia la respuesta.
- [ ] **Paso 4:** → PASA.

**Criterios de aceptación:**

- CA5.1: la fila de la invariante (un asiento, como máximo una reserva activa, y coincide con `event_seats`) se cumple después de cada prueba de concurrencia.
- CA5.2: ninguna prueba de concurrencia termina en 5xx ni deja asientos `held` de una transacción revertida.
- CA5.3: la reserva de otro usuario responde 404 en las 3 rutas.

### Tarea 6: `gateway`, detalle, plano, chips y reservas

**Archivos:**
- Crear: `services/gateway/src/catalog/{reservas.client.ts,availability.ts,seat-map.ts}`, `services/gateway/src/reservations/reservations.controller.ts`
- Modificar: `services/gateway/src/catalog/{events.controller.ts,eventos.client.ts}`, `services/gateway/src/{config.ts,app.module.ts}`
- Pruebas: `services/gateway/test/events.test.ts` (modificar), nuevas `services/gateway/test/{availability.test.ts,seat-map.test.ts,reservations.test.ts,isolation.int.test.ts}`

**Interfaces:**
- Consume: `RequireSessionGuard`, `@CurrentUser()`, `@RateLimit()`, tabla `users` (tarea 4); esquemas de la tarea 1; rutas internas de `reservas` (tarea 5) y `GET /events/:id` de `eventos` (tarea 2).
- Produce:
  - Config: `RESERVAS_URL`, `RESERVAS_TIMEOUT_MS` (3000).
  - `toAvailability(counts?: { total: number, available: number }): Availability | null` (decisión 14).
  - `buildSeatMap(detail: CatalogEventDetail, states: SeatStates, log): SeatMapResponse` (decisión 15).
  - `GET /events` (`read`): como en F1, con `availability` desde `GET /availability`; si `reservas` falla, `null` y `warn`.
  - `GET /events/:id` (`read`) → 200 `EventDetailResponse` · 404 `event_not_found` · 503 `catalog_unavailable` (como F1).
  - `GET /events/:id/seats` (`read`) → 200 `SeatMapResponse` · 404 · 503 `reservations_unavailable` si `reservas` falla.
  - `POST /reservations` (sesión, `write`) → valida `CreateHoldRequest`, lee el detalle (404 si no existe el evento, 400 `invalid_seats` si un asiento no está en el plano), lee el nombre y correo del usuario, y llama a `reservas`. Reenvía 201, 400, 409 tal cual (validados con el esquema); timeout o 5xx → 503 `reservations_unavailable`.
  - `GET /reservations/active?eventId=` (sesión, `read`), `GET /reservations/:id` (sesión, `read`) y `DELETE /reservations/:id` (sesión, `write`) → reenvío validado.
  - `ReservasClient` arma las cabeceras internas desde cero: `x-correlation-id` propio, `x-user-id` del JWT y `content-type`. Nunca copia cabeceras del cliente.
  - `createLoggerParams` con `debugPaths` para `GET /events/:id/seats` y `GET /reservations/active`.

- [ ] **Paso 1: pruebas que fallan.**
  - `availability.test.ts`: `{112, 0}` → `sold_out`; `{112, 16}` → `few_left` (14,3 %); `{112, 17}` → `available` (15,2 %); `undefined` → `null`.
  - `seat-map.test.ts`: un asiento que `reservas` no trae sale `sold` y se registra un `warn` con su id; los demás llevan el estado de `reservas`.
  - `events.test.ts` (modificar): con un `reservas` falso que da conteos, la lista trae los chips; con `reservas` caído o lento, `availability: null` y la lista responde 200. Los casos de F1 siguen.
  - `reservations.test.ts` (con `eventos` y `reservas` falsos en puertos efímeros, y la sesión firmada en la prueba): sin cookie → 401; 7 asientos → 400 sin llamar a `reservas`; un asiento `Z99` → 400 `invalid_seats`; `reservas` tarda 3,5 s → 503 `reservations_unavailable` en menos de 3,3 s; un 409 de `reservas` llega igual al cliente; **Foco 1:** el cliente envía `x-user-id: <otro>`, `x-forwarded-for` y `x-correlation-id` propios, y el `reservas` falso recibe el `x-user-id` del JWT, un `x-correlation-id` distinto y ninguna `x-forwarded-for`.
  - `isolation.int.test.ts` (PostgreSQL y Redis; `reservas` real levantado con `createApp` de `@ticketera/reservas` en el mismo proceso, con `SWEEP_ENABLED=false`; `eventos` falso): dos invitados; el A retiene; el B recibe 404 en `GET /reservations/:id`, en `DELETE /reservations/:id` y en `GET /reservations/active` del evento, también enviando `x-user-id` con el id de A.
- [ ] **Paso 2:** → FALLA.
- [ ] **Paso 3: implementar.** `ReservasClient` con `fetch` y `AbortSignal.timeout(RESERVAS_TIMEOUT_MS)`, como `EventosClient`. Las respuestas de `reservas` y `eventos` se validan con sus esquemas; una que no cumple es 503.
- [ ] **Paso 4:** → PASA.

**Criterios de aceptación:**

- CA6.1: el cliente solo envía `eventId` y `seatIds`; el comprador y la copia del evento los pone `gateway` (spec §7.1).
- CA6.2: la lista de eventos funciona aunque `reservas` esté caído.
- CA6.3: ningún pedido interno lleva cabeceras del cliente.

### Tarea 7: `web`, sesión, login y `TopBar`

**Archivos:**
- Crear: `apps/web/src/lib/session.ts`, `apps/web/src/components/{SessionProvider.tsx,LoginForm.tsx,LoginForm.module.css,SessionProvider.test.tsx,LoginForm.test.tsx}`, `apps/web/src/app/login/{page.tsx,page.module.css}`, `apps/web/e2e/visual/login.visual.ts`
- Modificar: `apps/web/next.config.ts`, `apps/web/src/app/layout.tsx`, `apps/web/src/components/{TopBar.tsx,TopBar.module.css,InlineError.tsx}`, `apps/web/e2e/visual/home.visual.ts`, `apps/web/e2e/visual/__screenshots__/inicio-*.png`
- Pruebas: las nuevas de arriba y `apps/web/src/components/TopBar.test.tsx` (nueva)

**Interfaces:**
- Consume: `MeSchema`, `LoginRequestSchema`, `ApiErrorSchema` (tarea 1); rutas `/auth/*` y `/me` (tarea 4).
- Produce:
  - `next.config.ts`: un solo rewrite `/api/:path*` → `${GATEWAY_URL}/:path*`.
  - `lib/session.ts`: `fetchMe(): Promise<Me['user'] | null>` (401 → `null`), `enterAsGuest(): Promise<Me['user']>`, `login(email, password): Promise<Me['user']>` (lanza `ApiError` con el código), `logout(): Promise<void>`. Todas con `credentials: 'same-origin'` y `cache: 'no-store'`.
  - `SessionProvider` (cliente) y `useSession(): { user: Me['user'] | null, status: 'loading' | 'ready', refresh(), setUser(u), signOut() }`.
  - `InlineError` acepta `message?: string` y `onRetry?` (sin `message` conserva el texto de F1).
  - Página `/login?next=/events/<id>&motivo=sesion`: "Entrar como demo" siempre; el formulario (correo y contraseña con etiquetas visibles) solo si `FIXED_LOGIN_ENABLED === 'true'` en el entorno del servidor. Con `motivo=sesion`, el aviso "Tu sesión terminó". Al entrar, vuelve a `next` (solo rutas internas que empiezan con `/`; si no, `/`).
  - `TopBar`: sin sesión, enlace "Entrar" a `/login`; con sesión, el nombre y el botón "Salir".

- [ ] **Paso 1: pruebas que fallan** (Jest con jsdom y `fetch` simulado).
  - `TopBar.test.tsx`: sin sesión muestra "Entrar"; con `{ name: 'Puma Turquesa' }` muestra el nombre y "Salir", y "Salir" llama a `logout` y vuelve a "Entrar".
  - `LoginForm.test.tsx`: "Entrar como demo" muestra un spinner en el botón mientras espera; 401 `invalid_credentials` muestra "Correo o contraseña incorrectos." junto al campo; `next=https://otro.sitio` redirige a `/`.
  - `SessionProvider.test.tsx`: un `/api/me` 401 deja `user: null` sin error en pantalla.
- [ ] **Paso 2:** `pnpm --filter @ticketera/web test` → FALLA.
- [ ] **Paso 3: implementar.** `layout.tsx` envuelve con `SessionProvider`. `TopBar` pasa a componente de cliente (mantiene logo y "Eventos").
- [ ] **Paso 4:** → PASA.
- [ ] **Paso 5: capturas.**
  - `home.visual.ts` (modificar): suma el mock de `**/api/me` con 401 a los 4 estados, y un estado nuevo `inicio-con-sesion` con `/api/me` 200. Regenerar los `inicio-*.png` con `--update-snapshots`: ahora muestran "Entrar".
  - `login.visual.ts` (nuevo): `login-con-formulario` y `login-sin-formulario` (este con un segundo `webServer` o con la variable cambiada; el constructor elige y lo anota), y `login-error` (401 junto al campo), en 375×812 y 1440×900.
  - `pnpm --filter @ticketera/web test:visual` → PASA, con 10 capturas de inicio y 6 de login.

**Criterios de aceptación:**

- CA7.1: la cookie la pone y la borra `gateway`; `web` nunca lee el JWT.
- CA7.2: un `next` externo nunca redirige fuera del sitio.
- CA7.3: las capturas siguen los tokens de §11.2 y la `TopBar` de §11.4 ampliada.

**Verificación del lote 2 completo:** `pnpm build && pnpm test:all && pnpm lint && pnpm typecheck && pnpm --filter @ticketera/web test:visual` → sin errores.

---

## Lote 3

Dos tareas en paralelo: el barrido y los componentes del plano.

### Tarea 8: `reservas`, barrido de vencidas

**Archivos:**
- Crear: `services/reservas/src/sweep/expiry.sweeper.ts`
- Modificar: `services/reservas/src/app.module.ts`
- Pruebas (nueva): `services/reservas/test/sweep.int.test.ts`

**Interfaces:**
- Consume: `AvailabilityCache.invalidate`, `releaseSeats` (tarea 5); `REDIS`, `SWEEP_ENABLED`, `SWEEP_INTERVAL_MS` (tarea 3).
- Produce: `ExpirySweeper.runOnce(): Promise<{ expired: number, skipped: boolean }>`, llamado por el intervalo y por las pruebas.

- [ ] **Paso 1: pruebas que fallan.**
  - una reserva `HELD` vencida pasa a `EXPIRED`, sus asientos quedan `available` y el plano lo muestra en el pedido siguiente;
  - una `HELD` vigente no cambia; una `CANCELLED` vencida no cambia;
  - 150 reservas vencidas se procesan todas en una vuelta (dos tandas);
  - con el lock `reservas:sweep-lock` ya tomado por otro, `runOnce()` → `skipped: true` y no cambia nada;
  - **barrido y soltar en paralelo** sobre la misma reserva vencida, repetido 20 veces: la reserva termina en `EXPIRED` o en `CANCELLED` (nunca alterna) y sus asientos quedan `available`; el `DELETE` responde 204 o 409, nunca 5xx;
  - con Redis detenido, el comportamiento sigue la respuesta a la [pregunta 5](#preguntas-abiertas) (la recomendada: barre sin lock y registra `warn`).
- [ ] **Paso 2:** → FALLA.
- [ ] **Paso 3: implementar.** `SET reservas:sweep-lock <instanceId> NX PX 4500`. Tanda: `SELECT id, event_id FROM reservations WHERE status = 'HELD' AND expires_at <= now() ORDER BY expires_at LIMIT 100 FOR UPDATE SKIP LOCKED` en una transacción corta. Para cada id, su propia transacción: `SELECT … WHERE id FOR UPDATE SKIP LOCKED`; si no viene, o ya no está en `HELD`, o `expires_at > now()`, no hace nada y registra `debug`; si no, `releaseSeats` y `EXPIRED`. Repite mientras la tanda venga llena. Al final, `invalidate` de los eventos afectados. Un error en una reserva se registra y no detiene las demás.
- [ ] **Paso 4:** → PASA.

**Criterios de aceptación:**

- CA8.1: el barrido respeta el orden de bloqueo (reserva y después asientos) y nunca bloquea esperando: usa `SKIP LOCKED`.
- CA8.2: en F2 solo hace `HELD → EXPIRED` y no publica mensajes.

### Tarea 9: `web`, componentes del plano

**Archivos:**
- Crear: `apps/web/src/components/{Seat,SeatMap,SeatLegend,PurchaseSummary,HoldTimer}.tsx` con su `.module.css` y su `.test.tsx`
- Pruebas: los `.test.tsx` nuevos

**Interfaces:**
- Consume: `SeatMapResponse`, `Reservation` (tarea 1); `formatClp` de `lib/format.ts` (F1).
- Produce:
  - `type SeatView = 'available' | 'selected' | 'held' | 'sold' | 'mine'`.
  - `Seat({ label, view, disabled, onToggle })`: `button` con el `aria-label` de la decisión 17 y `aria-pressed` en `selected`; `held`, `sold` y `mine` deshabilitados; `mine` con el candado SVG; mínimo 32 px.
  - `SeatMap({ map, selected: string[], mine: string[], locked: boolean, onToggle(seatId) })`: filas A–H con el pasillo después de `aisleAfter`, navegable con flechas (roving tabindex), contenedor con desplazamiento horizontal en 375 px.
  - `SeatLegend()`: los 5 estados, con texto.
  - `HoldTimer({ secondsLeft, onExpire })`: `mm:ss`; al quedar 60 s, el texto "Queda 1 minuto" (`aria-live="polite"`); al llegar a 0, "Tu reserva venció" y llama `onExpire` una vez.
  - `PurchaseSummary({ seats, priceClp, mode, busy, onPrimary, onRelease, secondsLeft?, onExpire?, notice?, error? })`, con `mode` `'anonymous' | 'choosing' | 'held'`: botón principal "Entrar como demo y retener" o "Retener asientos" (deshabilitado sin asientos, spinner con `busy`); en `held`, `HoldTimer` y "Soltar asientos", sin botón de pago.

- [ ] **Paso 1: pruebas que fallan.**
  - `Seat`: las 5 etiquetas exactas; `mine` no llama `onToggle` y tiene el SVG con `aria-hidden`.
  - `SeatMap`: 112 botones, un hueco de pasillo entre 7 y 8; flecha derecha mueve el foco de `A1` a `A2`; con `locked` ningún asiento disponible llama `onToggle`.
  - `HoldTimer` (con temporizadores falsos de Jest): `125` → "02:05"; a 60 s aparece "Queda 1 minuto"; a 0 "Tu reserva venció" y `onExpire` una sola vez. **Foco 4:** con `Date.now` adelantado una hora, sigue mostrando "02:05" al montarse con 125.
  - `PurchaseSummary`: 3 asientos de 18000 → "$54.000"; en `held` no hay ningún botón con "Pagar".
- [ ] **Paso 2:** → FALLA.
- [ ] **Paso 3: implementar** solo con los tokens de `globals.css`; `mine` usa el mismo estilo que `selected` más el candado; sin animación con `prefers-reduced-motion`.
- [ ] **Paso 4:** → PASA.

**Criterios de aceptación:**

- CA9.1: ningún estado depende solo del color (texto o ícono en cada uno).
- CA9.2: componentes sin llamadas de red: todo entra por props.

**Verificación del lote 3 completo:** `pnpm test:all && pnpm lint && pnpm typecheck` → sin errores.

---

## Lote 4

Tres tareas en paralelo: la pantalla del plano, la pila en compose con su smoke y el script de carga.

### Tarea 10: `web`, pantalla "Evento (plano)"

**Archivos:**
- Crear: `apps/web/src/app/events/[id]/page.tsx`, `apps/web/src/components/{EventDetail.tsx,EventDetail.module.css,EventDetail.test.tsx}`, `apps/web/src/lib/{reservations.ts,reservations.test.ts,use-polling.ts,use-polling.test.ts}`, `apps/web/e2e/visual/event.visual.ts`, `apps/web/e2e/visual/__screenshots__/evento-*.png`
- Modificar: `apps/web/src/components/{EventCard.tsx,EventCard.module.css,EventCard.test.tsx}`
- Pruebas: las nuevas y `EventCard.test.tsx` (modificar)

**Interfaces:**
- Consume: componentes de la tarea 9; `useSession`, `enterAsGuest`, `InlineError` (tarea 7); rutas públicas de la tarea 6.
- Produce:
  - `lib/reservations.ts`: `fetchEvent(id)`, `fetchSeatMap(id)`, `fetchActiveHold(eventId): Promise<Reservation | null>`, `createHold(eventId, seatIds)`, `releaseHold(id)`. Los errores se lanzan como `ApiError { status, code, seats?, reservationId?, retryAfterSeconds? }`.
  - `usePolling(fn, { intervalMs: 2000, enabled })`: se pausa con `document.hidden`, consulta al volver y cuenta las fallas seguidas.
  - `EventCard` pasa a ser un enlace a `/events/<id>` (el resto igual).
  - `EventDetail({ eventId })` implementa los estados de §11.4 ampliada con estos textos exactos: "Máximo 6 asientos por compra", "Retomaste tu reserva", "Soltaste tus asientos", "Tu reserva venció", "Elegir de nuevo", "Esos asientos ya no están disponibles: F7, F8", "Demasiados intentos. Prueba de nuevo en N s", "Sin conexión. Reintentando…", y el aviso de evento agotado "Este evento está agotado".

- [ ] **Paso 1: pruebas que fallan** (jsdom, `fetch` simulado).
  - `EventCard.test.tsx` (modificar): la tarjeta es un enlace a `/events/<id>`; los casos de F1 siguen.
  - `use-polling.test.ts`: llama cada 2 s; con `document.hidden = true` no llama; al volver llama enseguida; dos fallas seguidas → `failures === 2`.
  - `EventDetail.test.tsx`:
    - con retención activa al abrir → sus asientos en "retenido por ti" y "Retomaste tu reserva";
    - el séptimo asiento no se marca y aparece "Máximo 6 asientos por compra";
    - sin sesión, "Entrar como demo y retener" crea el invitado y retiene la misma selección;
    - 409 `seats_unavailable` con `['F7','F8']` → el mensaje exacto, `F7` y `F8` salen de la selección, el resto queda y el plano se pide otra vez;
    - 409 `active_hold_exists` → pide `active` y pasa a retención activa;
    - 429 con `retryAfterSeconds: 12` → "Demasiados intentos. Prueba de nuevo en 12 s";
    - 401 en cualquier llamada → navega a `/login?motivo=sesion&next=/events/<id>`;
    - el temporizador llega a 0 y `active` responde 404 → "Tu reserva venció" y "Elegir de nuevo"; si `active` aún la devuelve, sigue en retención activa;
    - soltar → "Soltaste tus asientos" y selección vacía;
    - dos sondeos fallidos → "Sin conexión. Reintentando…" y el plano anterior sigue visible;
    - **Foco 5:** un asiento elegido aparece `held` en el siguiente sondeo → sale de la selección con "Esos asientos ya no están disponibles: F7" (según la [pregunta 4](#preguntas-abiertas)).
- [ ] **Paso 2:** → FALLA.
- [ ] **Paso 3: implementar.** `page.tsx` es de servidor y solo renderiza `<EventDetail eventId={params.id} />`. Mientras se retiene, el plano queda `locked`. Con retención activa, el plano se ve pero no se puede elegir.
- [ ] **Paso 4:** → PASA.
- [ ] **Paso 5: capturas** (`event.visual.ts`, con `page.route` para `/api/me`, `/api/events/<id>`, `/api/events/<id>/seats` y `/api/reservations*`, y `page.clock.install` para fijar el temporizador). Estados, cada uno en 375×812 y 1440×900, con el nombre `evento-<estado>-<viewport>.png`:
  `cargando`, `sin-sesion`, `eligiendo-maximo`, `reteniendo`, `con-retencion`, `soltada`, `vencio`, `conflicto`, `limite`, `sin-conexion`, `agotado`.
  `pnpm --filter @ticketera/web test:visual` → PASA con 22 capturas nuevas; en 375 px el plano se desplaza en horizontal y el resumen queda fijo abajo.

**Criterios de aceptación:**

- CA10.1: los textos son exactamente los del spec §11.4 ampliada.
- CA10.2: el sondeo es de 2 s y se pausa con la pestaña oculta.
- CA10.3: no hay botón de pago.

### Tarea 11: compose y `pnpm smoke:f2`

**Archivos:**
- Modificar: `compose.yaml`
- Crear: `scripts/smoke-f2.mjs`

**Interfaces:**
- Consume: las imágenes y la configuración de las tareas 2 a 8.
- Produce en `compose.yaml`:
  - servicio `reservas` (puerto `127.0.0.1:4002`, `DATABASE_URL` con el usuario `reservas`, `REDIS_URL`, `SEED_FILE`, healthcheck como `eventos`, depende de `postgres` y `redis` sanos);
  - `gateway` suma `RESERVAS_URL=http://reservas:4002`, `RESERVAS_TIMEOUT_MS`, `JWT_SECRET`, `COOKIE_SECURE`, `FIXED_LOGIN_ENABLED`, `FIXED_USER_1_PASSWORD`, `FIXED_USER_2_PASSWORD`, `TRUST_PROXY`, `RATE_LIMIT_*` y `LOAD_USERS_*`, todos con `${VAR:-valor por defecto}` salvo los secretos, y depende de `reservas` sano;
  - `web` suma `FIXED_LOGIN_ENABLED` en tiempo de ejecución;
  - servicio `k6` con `profiles: [load]`, imagen `grafana/k6` con una etiqueta fija, `./load/k6` montado en `/scripts` y `BASE_URL=http://gateway:4000`.
- `pnpm smoke:f2` imprime `SMOKE F2 OK` o termina con código 1 y "Chequeo N (nombre). …", como `smoke-f1.mjs`.

- [ ] **Paso 1:** con la pila abajo, `pnpm smoke:f2` → FALLA en el chequeo 1 con un mensaje claro.
- [ ] **Paso 2: implementar los chequeos**, contra `http://127.0.0.1:4000`:
  1. `/health/ready` de `gateway`, `eventos` y `reservas` → 200;
  2. login de Ana y Bruno (con las contraseñas del `.env`); si alguno tiene una retención activa en Gala, la suelta;
  3. `/events`: Jazz `sold_out`, los otros 3 con chip no nulo;
  4. un invitado → 201 y `/me` da `guest`;
  5. Ana retiene `F7` de Gala → 201; Bruno ve `F7` en `held` en `/events/<gala>/seats`; Bruno retiene `F7` → 409 `seats_unavailable`;
  6. Bruno pide `GET` y `DELETE /reservations/<id de Ana>` y `active` con `x-user-id: <id de Ana>` → 404 en los tres;
  7. Ana suelta → 204; Bruno ve `F7` `available`; Bruno retiene `F7` → 201 y la suelta.
- [ ] **Paso 3:** `docker compose down -v && docker compose up -d --build` y `pnpm smoke:f2` → `SMOKE F2 OK`. `pnpm smoke` (F1) sigue en `SMOKE F1 OK`.

**Criterios de aceptación:**

- CA11.1: `docker compose up` desde cero levanta `reservas` sano y `docker compose ps` muestra todos `healthy` o `running`.
- CA11.2: `.env.example` basta para levantar la pila en local (copiándolo a `.env`).
- CA11.3: el perfil `load` no arranca con un `docker compose up` normal.

### Tarea 12: escenario k6 de retención e invariante

**Archivos:**
- Crear: `load/k6/hold.js`, `load/k6/invariant.sql`, `scripts/load-hold.mjs`

**Interfaces:**
- Consume: `POST /auth/login`, `POST /reservations`, `GET /reservations/active`, `DELETE /reservations/:id` (tareas 4 y 6); el servicio `k6` de compose (tarea 11, solo al correrlo).
- Produce:
  - `hold.js` con `MODE=hold` (por defecto) o `MODE=release`. `setup()` hace login de `LOAD_USERS` usuarios y devuelve sus cookies. En `hold`, cada VU hace una iteración: retiene 2 asientos al azar entre `A1` y `A10` de Festival Rock, y por cada 201 escribe una línea `HOLD_OK {"reservationId":…,"seats":[…]}`. Contadores `holds_201`, `holds_409` y `holds_5xx`; umbral `holds_5xx == 0`. `handleSummary` imprime 201, 409, p95 y p99 de `POST /reservations` y la línea "Rate limit subido para la prueba: …" con los valores usados. En `release`, cada usuario suelta su retención activa.
  - `invariant.sql`: tres consultas que deben devolver 0 filas: asientos con más de una reserva en `HELD`, `PAYMENT_PENDING` o `CONFIRMED`; filas de esas reservas cuyo asiento en `event_seats` no está `held` (o `sold` si `CONFIRMED`) con esa misma reserva; asientos `held` cuya reserva no está en `HELD` ni `PAYMENT_PENDING`.
  - `pnpm load:hold`: recrea `gateway` con `LOAD_USERS_COUNT=100` y los `RATE_LIMIT_*` en `100000/60`, corre `docker compose --profile load run --rm k6 run /scripts/hold.js` guardando la salida en `load/k6/out/`, revisa que ningún asiento aparezca en dos `HOLD_OK`, corre `invariant.sql` como lo hace `smoke-f1.mjs` con `psql`, corre `MODE=release`, recrea `gateway` con los valores normales e imprime `INVARIANTE OK`.

- [ ] **Paso 1:** con la pila arriba (tarea 11), `pnpm load:hold` sin los archivos → FALLA con un mensaje claro.
- [ ] **Paso 2: implementar.**
- [ ] **Paso 3:** `pnpm load:hold` → `INVARIANTE OK`, con al menos un `holds_201`, `holds_5xx` en 0 y el resumen que dice que el rate limit se subió. Correrlo dos veces seguidas da el mismo resultado (la fase `release` deja el evento limpio).

**Criterios de aceptación:**

- CA12.1: como máximo un 201 por asiento en la salida de k6, y la invariante en 0 filas (spec §10).
- CA12.2: el informe dice que el rate limit se subió.
- CA12.3: después de la prueba, `gateway` vuelve a los límites normales.

**Verificación del lote 4 completo:** `pnpm test:all`, `pnpm lint`, `pnpm typecheck`, `pnpm --filter @ticketera/web test:visual`, `pnpm smoke`, `pnpm smoke:f2` y `pnpm load:hold` → sin errores.

---

## Lote 5

### Tarea 13: E2E de dos sesiones

**Archivos:**
- Crear: `apps/web/e2e/reservation.e2e.ts`

**Interfaces:**
- Consume: la pila completa en compose (tarea 11) y la pantalla del plano (tarea 10).

- [ ] **Paso 1: escribir la prueba** (Playwright, proyecto `e2e`, sobre compose):
  - dos contextos de navegador; Ana y Bruno entran por `/login` con las contraseñas de `.env` (variables `E2E_ANA_PASSWORD` y `E2E_BRUNO_PASSWORD`, que el comando toma de `.env`); antes, cada uno suelta su retención activa en Gala por la API;
  - se elige un asiento libre de la fila H leyendo `/api/events/<gala>/seats`;
  - ambos abren Gala; Bruno elige el asiento y corta su sondeo con `page.route('**/api/events/*/seats', r => r.abort())`;
  - Ana lo elige y retiene → "Soltar asientos" visible; se toma la hora;
  - Bruno pulsa "Retener asientos" → "Esos asientos ya no están disponibles: H<n>" (409 real de `gateway`);
  - Bruno quita el corte; su asiento tiene `aria-label` "Asiento H<n>, retenido por otra persona" en 3 s o menos desde la retención de Ana;
  - Ana suelta → "Soltaste tus asientos"; en Bruno, el asiento vuelve a "disponible" en 3 s o menos.
- [ ] **Paso 2:** `pnpm test:e2e` → PASA, incluida la prueba de F1 (`home.e2e.ts`). Correrlo 3 veces seguidas → PASA las 3.

**Criterios de aceptación:**

- CA13.1: cubre la fila F2 de la hoja de ruta: dos navegadores, ocupado en 3 s o menos, 409 y liberación.

---

## Cómo se comprueba F2 completa

Lo ejecuta Claude después de integrar el lote 5. Cubre la fila F2 de la hoja de ruta.

| Terminada cuando | Comprobación |
| --- | --- |
| En dos navegadores, uno retiene y el otro lo ve ocupado en 3 s o menos y no puede tomarlo | `pnpm test:e2e` (tarea 13) |
| Al vencer o al soltar, se libera | `sweep.int.test.ts` y `release.int.test.ts` (tareas 5 y 8); `pnpm smoke:f2`, chequeo 7 |
| N retenciones paralelas dejan exactamente 1 | `hold-concurrency.int.test.ts` (tarea 5) y `pnpm load:hold` |
| Un invitado no puede ver ni tocar la reserva de otro | `isolation.int.test.ts` (tarea 6) y `pnpm smoke:f2`, chequeo 6 |

Además: `docker compose down -v && docker compose up -d --build` con todo sano, `pnpm test:all`, `pnpm lint`, `pnpm typecheck` sin errores, y revisión visual de las capturas de las tareas 7 y 10.

## Comandos (para `AGENTS.md`)

Claude suma estos a los de F1 al aprobarse el plan.

| Acción | Comando |
| --- | --- |
| Comprobación de la pila F2 | `pnpm smoke:f2` |
| Escenario de carga y su invariante | `pnpm load:hold` |
| E2E (con la pila arriba) | `pnpm test:e2e` |

## Preguntas abiertas

1. **`GET /reservations/{id}` en F2.** El spec la describe para el pago (F3), pero la prueba de aislamiento de §12 pide que un invitado no pueda "ver" la reserva de otro. El plan la incluye en versión mínima (decisión 20).
2. **Identidad de los usuarios fijos.** El spec fija las contraseñas en `.env`, pero no los nombres ni los correos. El plan usa "Ana Demo" y "Bruno Demo" como constantes del código (decisión 5).
3. **Cómo sabe `web` si el login fijo está encendido.** El plan lee `FIXED_LOGIN_ENABLED` del entorno del servidor de Next (decisión 8), en vez de agregar una ruta de configuración a `gateway`.
4. **Un asiento elegido que el sondeo muestra ocupado.** El spec no lo dice. El plan lo quita de la selección con el mismo aviso del 409 ("Esos asientos ya no están disponibles: F7").
5. **Barrido con Redis caído.** El spec dice que sin lock no barre. Si Redis no responde, el plan barre igual y registra `warn`: `SKIP LOCKED` y la revisión del estado ya evitan el doble proceso, y no barrer dejaría las retenciones vencidas sin liberar.

## Lotes

| Lote | Tareas | Archivos que tocan | Pruebas existentes que cambia | Depende de |
| --- | --- | --- | --- | --- |
| 0 | T1 (un encargo) | `packages/contracts/`, `packages/observability/src/logger.ts`, `packages/observability/test/logger-levels.test.ts`, `services/reservas/{package.json,tsconfig.json,tsconfig.build.json,jest.config.js,src/main.ts}`, `services/gateway/package.json`, `pnpm-lock.yaml`, `package.json` (solo `scripts`), `.env.example`, `.gitignore` | — | — |
| 1 | T2 · T3 · T4 | T2: `services/eventos/src/catalog/`, `services/eventos/src/db/database.ts`, `services/eventos/test/{event-detail,timeouts}.int.test.ts` · T3: `services/reservas/` (salvo lo del lote 0; reemplaza `src/main.ts`), del `package.json` solo `scripts` · T4: `services/gateway/src/{config.ts,app.module.ts,main.ts,db/,auth/,rate-limit/}`, `services/gateway/src/catalog/events.controller.ts` (solo el decorador), `services/gateway/test/`, `services/gateway/Dockerfile` si `argon2` lo pide | `services/gateway/test/config.test.ts` | Lote 0 |
| 2 | T5 · T6 · T7 | T5: `services/reservas/src/{seats/,reservations/,app.module.ts}` (salvo `seats/seed.ts`), `services/reservas/test/` (nuevas) · T6: `services/gateway/src/{catalog/,reservations/,config.ts,app.module.ts}`, `services/gateway/test/` (nuevas y `events.test.ts`) · T7: `apps/web/next.config.ts`, `apps/web/src/{app/layout.tsx,app/login/,lib/session.ts}`, `apps/web/src/components/{TopBar,InlineError,SessionProvider,LoginForm}*`, `apps/web/e2e/visual/{home,login}.visual.ts`, `apps/web/e2e/visual/__screenshots__/{inicio,login}-*.png` | `services/gateway/test/events.test.ts`, `apps/web/e2e/visual/home.visual.ts`, `apps/web/e2e/visual/__screenshots__/inicio-*.png` | Lote 1 |
| 3 | T8 · T9 | T8: `services/reservas/src/{sweep/,app.module.ts}`, `services/reservas/test/sweep.int.test.ts` · T9: `apps/web/src/components/{Seat,SeatMap,SeatLegend,PurchaseSummary,HoldTimer}*` | — | Lote 2 |
| 4 | T10 · T11 · T12 | T10: `apps/web/src/app/events/`, `apps/web/src/components/{EventDetail,EventCard}*`, `apps/web/src/lib/{reservations,use-polling}*`, `apps/web/e2e/visual/event.visual.ts`, `apps/web/e2e/visual/__screenshots__/evento-*.png` · T11: `compose.yaml`, `scripts/smoke-f2.mjs` · T12: `load/k6/`, `scripts/load-hold.mjs` | `apps/web/src/components/EventCard.test.tsx` | Lote 3 |
| 5 | T13 | `apps/web/e2e/reservation.e2e.ts`, de `apps/web/package.json` solo `scripts` | — | Lote 4 |

**Por qué este orden:** el lote 0 fija contratos y dependencias para que nada se instale después. El lote 1 levanta las tres bases que no dependen entre sí. El lote 2 construye sobre ellas lo que las combina (retener, componer, sesión en `web`). El barrido y los componentes del plano no comparten archivos con nadie del lote 2 salvo `reservas/src/app.module.ts`, por eso van en el 3. La pantalla, compose y k6 necesitan todo lo anterior, y el E2E necesita la pila y la pantalla.

## Dependencias nuevas

`services/gateway`: `@nestjs/jwt` · `cookie-parser` · `@types/cookie-parser` · `argon2` · `kysely` · `@ticketera/reservas` (`workspace:*`, solo en desarrollo, para la prueba de aislamiento)

`services/reservas` (paquete nuevo, mismas versiones que `eventos`): `@nestjs/common` · `@nestjs/core` · `@nestjs/platform-express` · `@nestjs/terminus` · `kysely` · `pg` · `@types/pg` · `ioredis` · `nestjs-pino` · `pino` · `pino-http` · `reflect-metadata` · `rxjs` · `zod` · `@nestjs/testing` · `supertest` · `@types/supertest` · `testcontainers` · `@testcontainers/postgresql` · `@testcontainers/redis`

Imagen de contenedor: `grafana/k6` (solo en el perfil `load`).

Versiones: la última estable dentro de la versión mayor del stack (NestJS 11; `@nestjs/jwt` 11; las de `reservas`, iguales a las de `eventos` y `gateway`). Quedan fijadas en `pnpm-lock.yaml`.
