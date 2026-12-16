# F1 · Esqueleto que corre · plan de implementación

[Volver al inicio](../../00-inicio.md) · [Hoja de ruta](../../hoja-de-ruta.md) · [Diseño del MVP](../specs/2026-12-15-ticketera-mvp-design.md)

Estado: **Aprobado 2026-12-15**, con sus 11 decisiones. **Corrección aprobada 2026-12-15:** nuevo lote 1 (tarea 3b, dependencias de `eventos` y `gateway`). Las tareas 4 a 6 pasan al lote 2 y las tareas 7 y 8 al lote 3. Cada tarea de los lotes 2 y 3 puede cambiar el campo `scripts` del `package.json` de su paquete.

> **Cómo se ejecuta:** por encargos a Codex, un encargo por tarea (el lote 0 es un solo encargo con las tareas 1 a 3). Codex no hace commits: los scripts registran su trabajo. Cada paso usa casillas (`- [ ]`) para el seguimiento.

**Objetivo:** que `docker compose up` levante desde cero la infraestructura, `gateway`, `eventos` y `web`, y que la página de inicio muestre los 4 eventos sembrados.

**Arquitectura:** monorepo pnpm. `packages/contracts` (esquemas zod compartidos) y `packages/observability` (logs pino con correlation id) son la base común. `eventos` siembra su catálogo desde `infra/seed/catalog.json` y lo sirve. `gateway` lo pide por HTTP, propaga el correlation id y responde a `web`. `web` llama a `gateway` por el mismo origen (`/api/*`).

**Stack:** Node 22 LTS · pnpm workspaces · TypeScript estricto · NestJS 11 · Kysely + `pg` · PostgreSQL 17 · RabbitMQ 4 · Redis 7 · Mailpit · Next.js 15 (App Router) con React 19 · zod 4 · pino (`nestjs-pino`) · `@nestjs/terminus` · Jest + Testcontainers · Playwright.

**Spec:** [docs/superpowers/specs/2026-12-15-ticketera-mvp-design.md](../specs/2026-12-15-ticketera-mvp-design.md). Secciones que usa F1: §3, §5.1, §5.3, §8, §9, §10, §11, §13.

## Decisiones de este plan

Son decisiones del constructor (spec §14) o detalles que el spec deja abiertos. Se aprueban con el plan.

1. **ORM o migrador: Kysely** con su `Migrator`, sobre `pg`. El SQL queda a la vista, y F2 lo necesita para `SELECT … FOR UPDATE`.
2. **Validación: zod 4** en `packages/contracts`. La usan los servicios y `web`.
3. **`packages/observability`:** paquete nuevo, no listado en el spec §13. Concentra la configuración de logs y del correlation id, para que los 6 servicios la compartan sin copiarla.
4. **`compose.yaml` en la raíz del repo**, para que `docker compose up` funcione desde ahí. El init de PostgreSQL y el seed siguen en `infra/`.
5. **Ids del asiento:** `A1` … `H14`, únicos dentro del recinto. Los calcula `venueSeats()` en `contracts`, que también usará `reservas` en F2.
6. **Disponibilidad en F1:** `availability` es `null`, porque `reservas` llega en F2. La interfaz no muestra el chip cuando es `null`. Ese mismo `null` sirve después si `reservas` no responde.
7. **El `gateway` siempre genera el correlation id** e ignora el del cliente. Los servicios internos aceptan el que llega de `gateway` si es un UUID válido; si no, generan uno.
8. **Mismo origen:** el navegador llama a `/api/*` en `web`, y `next.config.ts` lo reescribe hacia `GATEWAY_URL` (se fija al construir la imagen).
9. **Fuentes locales con `@fontsource`.** La construcción no depende de la red y las capturas son estables.
10. **Puertos:** `web` 3000, `gateway` 4000 y `eventos` 4001. Todos se publican solo en `127.0.0.1`. En el host, PostgreSQL usa 5433 y Redis 6380, para no chocar con instalaciones locales.
11. **Fechas del seed en enero y febrero de 2028,** con hora de Chile (`-03:00`). Para cambiarlas basta editar el archivo de seed.

## Restricciones globales

- Node 22 LTS, NestJS 11, Next.js 15 (App Router), TypeScript estricto y pnpm workspaces (spec §13).
- Interfaz en español. Identificadores de código, nombres de mensajes y rutas de la API en inglés (spec §3).
- `.env` fuera del repo. `.env.example` solo con valores ficticios (spec §9).
- Una base por servicio y un usuario por base: un servicio no puede entrar a la base de otro (spec §5.1).
- Cada línea de log es JSON y lleva `service`, `instanceId`, `correlationId`, `level` y `msg` (spec §10).
- El `correlationId` nace en `gateway` y viaja en la cabecera `x-correlation-id` (spec §5.3).
- Cada servicio expone `/health/live` y `/health/ready` (spec §10).
- Precios en CLP como entero (spec §8).
- Interfaz: solo los tokens de spec §11.2 como variables CSS. Ningún componente usa hex directos. Íconos SVG en línea, sin emojis. Sin animación con `prefers-reduced-motion`.
- Solo se instalan las librerías de [Dependencias nuevas](#dependencias-nuevas).
- Las pruebas que necesitan Docker se llaman `*.int.test.ts` y corren con `pnpm test:int`. Si el sandbox de Codex no tiene Docker, Codex las marca `no_ejecutado` y Claude las corre en la auditoría.

## Foco de revisión

Son entradas o fallas que el spec implica y que conviene fijar con pruebas. Cada una tiene su prueba en la tarea indicada.

1. **Script de init con fin de línea CRLF** (checkout en Windows): PostgreSQL no crearía las bases. `.gitattributes` fuerza LF (tarea 1) y la prueba de aislamiento corre el script real en un contenedor Linux (tarea 4).
2. **`x-correlation-id` falso o malicioso desde el cliente** (otro UUID, texto con saltos de línea, 300 caracteres): `gateway` lo ignora y genera uno nuevo. Un servicio interno solo acepta UUID válidos (tarea 3).
3. **`eventos` caído o lento:** `gateway` responde 503 `catalog_unavailable` al vencer su timeout, sin quedarse colgado. Si `eventos` devuelve datos que no cumplen el contrato, también es 503 (tarea 6). La página muestra el error y "Reintentar" (tarea 7).
4. **Seed repetido o inválido:** reiniciar `eventos` no duplica filas. Un seed inválido detiene el arranque con un error claro, en vez de servir datos a medias (tarea 5).
5. **Zona horaria:** el contenedor corre en UTC, pero un evento de las 20:00 en Chile se muestra "20:00" (tarea 7).

---

## Estructura de archivos

```text
package.json                     scripts raíz (lote 0)
pnpm-workspace.yaml · pnpm-lock.yaml · .npmrc · .nvmrc
tsconfig.base.json · jest.preset.js · eslint.config.mjs · .prettierrc.json
.gitattributes · .gitignore · .dockerignore · .env.example
compose.yaml                     toda la pila local (tarea 4)
packages/contracts/              esquemas zod: sobre, trazas, catálogo, API (tarea 2)
packages/observability/          logs pino y correlation id para NestJS (tarea 3)
infra/seed/catalog.json          recinto y 4 eventos (tarea 2)
infra/postgres/init/01-create-databases.sh   5 bases y 5 usuarios (tarea 4)
infra/test/db-isolation.int.test.ts          aislamiento entre bases (tarea 4)
services/eventos/                catálogo: migraciones, seed, GET /events, health (tarea 5)
services/gateway/                BFF: GET /events, correlation id, health (tarea 6)
apps/web/                        inicio con la lista de eventos (tarea 7)
scripts/smoke-f1.mjs             comprobación de la pila levantada (tarea 8)
```

Los `package.json` de todos los paquetes y el `pnpm-lock.yaml` se crean en el lote 0, con todas las dependencias de F1. Así ningún encargo posterior toca el lockfile y los lotes en paralelo no chocan.

---

## Lote 0

### Tarea 1: base del monorepo

**Archivos:**

- Crear: `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `.npmrc`, `.nvmrc`, `tsconfig.base.json`, `jest.preset.js`, `eslint.config.mjs`, `.prettierrc.json`, `.gitattributes`, `.dockerignore`, `.env.example`.
- Crear: `packages/contracts/package.json`, `packages/observability/package.json`, `services/eventos/package.json`, `services/gateway/package.json`, `apps/web/package.json`, `infra/package.json`.
- Modificar: `.gitignore` (agregar líneas; no quitar las existentes).

**Interfaces:**

- Produce, nombres de paquete: `@ticketera/contracts`, `@ticketera/observability`, `@ticketera/eventos`, `@ticketera/gateway`, `@ticketera/web` y `@ticketera/infra`.
- Produce, scripts en cada `package.json` de paquete: `build`, `test` (unitarias, sin Docker), `test:int` (solo `*.int.test.ts`), `lint` y `typecheck`. En `apps/web`, además `dev`, `start`, `test:visual` y `test:e2e`.
- Produce, scripts raíz:
  - `build`: primero `packages/*` y después el resto;
  - `test`, `test:int`, `lint` y `typecheck`: recorren todos los paquetes con `pnpm -r`;
  - `test:all`: `test` y después `test:int`;
  - `test:e2e`: `pnpm --filter @ticketera/web test:e2e`;
  - `smoke`: `node scripts/smoke-f1.mjs`.
- Produce: `tsconfig.base.json` con `strict: true`, salida CommonJS y `paths` de `@ticketera/*` hacia `packages/*/src`. `jest.preset.js` con `ts-jest` y `moduleNameMapper` de `@ticketera/(.*)` hacia `packages/$1/src`, así las pruebas no exigen compilar antes.

- [ ] **Paso 1:** crear los archivos raíz. Detalles:
  - `"packageManager": "pnpm@12.21.0"` y `"engines": { "node": ">=22" }`;
  - `.nvmrc` con `22`;
  - `.gitattributes` con `* text=auto eol=lf` y `*.sh text eol=lf`;
  - `.gitignore` agrega `node_modules/`, `dist/`, `.next/`, `coverage/`, `test-results/`, `playwright-report/` y `*.tsbuildinfo`;
  - `.dockerignore` excluye `node_modules`, `.next`, `dist`, `.git`, `docs`, `.env` y `*.log`.
- [ ] **Paso 2:** crear `.env.example` con estas variables y valores ficticios:

  ```dotenv
  POSTGRES_SUPERUSER_PASSWORD=change-me-postgres
  GATEWAY_DB_PASSWORD=change-me-gateway
  EVENTOS_DB_PASSWORD=change-me-eventos
  RESERVAS_DB_PASSWORD=change-me-reservas
  PAGOS_DB_PASSWORD=change-me-pagos
  ENTRADAS_DB_PASSWORD=change-me-entradas
  RABBITMQ_USER=ticketera
  RABBITMQ_PASSWORD=change-me-rabbitmq
  LOG_LEVEL=info
  POSTGRES_HOST_PORT=5433
  REDIS_HOST_PORT=6380
  EVENTOS_TIMEOUT_MS=2000
  ```

- [ ] **Paso 3:** crear los `package.json` de los 6 paquetes con sus dependencias, según [Dependencias nuevas](#dependencias-nuevas), y los scripts de la sección Interfaces. Ejecutar `pnpm install`.
- [ ] **Paso 4:** verificar.
  - `pnpm install --frozen-lockfile` → termina sin errores.
  - `pnpm -r exec node -e "1"` → corre en los 6 paquetes sin error.

**Criterios de aceptación:**

- CA1.1: `pnpm install --frozen-lockfile` funciona en un clon limpio.
- CA1.2: `.env` no queda versionado y `.env.example` solo tiene valores ficticios.
- CA1.3: `git check-attr eol infra/postgres/init/01-create-databases.sh` responde `lf`.

### Tarea 2: `packages/contracts` y el seed

**Archivos:**

- Crear: `packages/contracts/tsconfig.json`, `packages/contracts/jest.config.js`, y en `packages/contracts/src/` los archivos `index.ts`, `http.ts`, `envelope.ts`, `trace.ts`, `catalog.ts` y `api.ts`.
- Crear: `infra/seed/catalog.json`.
- Pruebas: en `packages/contracts/test/` los archivos `http.test.ts`, `envelope.test.ts`, `trace.test.ts`, `catalog.test.ts`, `api.test.ts` y `seed-file.test.ts`.

**Interfaces (produce):**

```ts
// http.ts
export const CORRELATION_HEADER = 'x-correlation-id';
export function isCorrelationId(value: unknown): value is string; // UUID canónico de 36 caracteres

// envelope.ts: sobre de todo mensaje (spec §5.3)
export const MessageEnvelopeSchema; // { messageId: uuid, correlationId: uuid, causationId: uuid, occurredAt: ISO con zona, type: string no vacío }
export function envelopeSchema<TType extends string, TPayload extends z.ZodType>(type: TType, payload: TPayload); // agrega type literal y payload
export type MessageEnvelope<TType extends string, TPayload> = { messageId: string; correlationId: string; causationId: string; occurredAt: string; type: TType; payload: TPayload };

// trace.ts: contrato de la consola (spec §10)
export const ServiceNameSchema; // 'gateway' | 'eventos' | 'reservas' | 'pagos' | 'entradas-avisos' | 'pasarela-simulada'
export const TraceStepSchema;   // 'reservas' | 'pagos' | 'entradas' | 'avisos'
export const TraceStatusSchema; // 'started' | 'ok' | 'retry' | 'failed'
export const TraceSchema;       // { kind: 'trace', correlationId, userId, service, step, status, detail (máx. 500), occurredAt }
export const HeartbeatSchema;   // { kind: 'heartbeat', service, instanceId, health: 'up'|'degraded'|'down', breaker: 'closed'|'open'|'half_open'|null, queueDepth: entero ≥ 0 | null, occurredAt }

// catalog.ts: formato del seed
export const VenueSeedSchema;   // { id: uuid, name, city, rows: string[] (una letra A-Z), seatsPerRow: 1..50, aisleAfter: 0..seatsPerRow }
export const EventSeedSchema;   // { id: uuid, name, startsAt: ISO con zona, venueId: uuid, priceClp: entero > 0, featured: boolean, seededSoldOut: boolean }
export const CatalogSeedSchema; // { venues: VenueSeed[] (≥1), events: EventSeed[] (≥1) }, con refinamientos
export type SeatSeed = { seatId: string; row: string; number: number; label: string };
export function venueSeats(venue: VenueSeed): SeatSeed[]; // fila por fila y número ascendente; seatId = label = `${row}${number}`

// api.ts: API pública e interna
export const AvailabilitySchema;        // 'available' | 'few_left' | 'sold_out'
export const VenueSummarySchema;        // { id, name, city }
export const CatalogEventSchema;        // { id, name, startsAt, venue: VenueSummary, priceClp, featured }
export const CatalogEventListSchema;    // { events: CatalogEvent[] }        (eventos → gateway)
export const EventSummarySchema;        // CatalogEvent + { availability: Availability | null }
export const EventListResponseSchema;   // { events: EventSummary[] }        (gateway → web)
export const ApiErrorSchema;            // { error: { code: string, message: string } }
// y los tipos inferidos con el mismo nombre sin "Schema"
```

Regla del sobre: el primer mensaje de una cadena usa `causationId = correlationId`. Esa regla se documenta en un comentario de `envelope.ts`. Refinamientos de `CatalogSeedSchema`: ids únicos, cada `venueId` existe y hay como máximo un evento `featured`.

- [ ] **Paso 1: pruebas que fallan.**
  - `http.test.ts`:
    - `isCorrelationId` acepta `'3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11'`;
    - rechaza `'abc'`, `''`, `undefined`, un UUID con `'\n'` al final y un texto de 300 caracteres.
  - `envelope.test.ts`:
    - un sobre válido pasa;
    - falta `causationId` → falla;
    - `occurredAt: '2028-01-22 20:00'` → falla;
    - `envelopeSchema('payments.charge', z.object({ amount: z.number() }))` rechaza `type: 'other'`.
  - `trace.test.ts`:
    - una traza válida de `pagos` con `status: 'retry'` pasa;
    - `detail` de 501 caracteres falla;
    - un heartbeat con `breaker: null` y `queueDepth: null` pasa;
    - `queueDepth: -1` falla.
  - `catalog.test.ts`:
    - `venueSeats` de un recinto con `rows: ['A','B']` y `seatsPerRow: 3` devuelve `['A1','A2','A3','B1','B2','B3']` en ese orden;
    - un seed con un `venueId` inexistente falla;
    - dos eventos con el mismo id fallan;
    - dos `featured` fallan.
  - `api.test.ts`:
    - un `EventSummary` con `availability: null` pasa, y con `'few_left'` también;
    - `priceClp: 18000.5` falla;
    - `ApiErrorSchema` acepta `{ error: { code: 'catalog_unavailable', message: '…' } }`.
  - `seed-file.test.ts`: lee `infra/seed/catalog.json` y comprueba:
    - cumple `CatalogSeedSchema`;
    - tiene 1 recinto con 8 filas `A`–`H` y 14 asientos por fila (`venueSeats` da 112);
    - tiene 4 eventos;
    - solo `Noche de Jazz en el Puerto` tiene `seededSoldOut: true`;
    - solo `Gala de Verano` tiene `featured: true`.
- [ ] **Paso 2:** `pnpm --filter @ticketera/contracts test` → FALLA (no existen los módulos).
- [ ] **Paso 3:** implementar los módulos con zod 4 y exportar todo desde `index.ts`. Crear `infra/seed/catalog.json` con estos datos exactos:

  | Entidad | id | Datos |
  | --- | --- | --- |
  | Recinto | `0b6f3c1e-5a2d-4c8e-9f1a-7d2e4b6a8c01` | Teatro Central · Santiago · filas `A`–`H` · 14 por fila · `aisleAfter: 7` |
  | Evento | `3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11` | Gala de Verano · `2028-01-22T20:00:00-03:00` · 18000 · `featured: true` |
  | Evento | `3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a12` | Festival Rock del Sur · `2028-02-12T18:00:00-03:00` · 25000 |
  | Evento | `3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a13` | Stand-up: Humor de Oficina · `2028-01-28T21:00:00-03:00` · 12000 |
  | Evento | `3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a14` | Noche de Jazz en el Puerto · `2028-02-13T20:30:00-03:00` · 15000 · `seededSoldOut: true` |

  Todos los eventos usan el mismo recinto. Los no indicados tienen `featured: false` y `seededSoldOut: false`.
- [ ] **Paso 4:** `pnpm --filter @ticketera/contracts test` → PASA. `pnpm --filter @ticketera/contracts build` → genera `dist/index.js` y `dist/index.d.ts`.

**Criterios de aceptación:**

- CA2.1: todas las pruebas de `contracts` pasan y el paquete compila.
- CA2.2: el seed tiene exactamente los datos de la tabla.

### Tarea 3: `packages/observability`

**Archivos:**

- Crear: `packages/observability/tsconfig.json`, `packages/observability/jest.config.js`, y en `packages/observability/src/` los archivos `index.ts`, `correlation.ts` y `logger.ts`.
- Pruebas: `packages/observability/test/correlation.test.ts` y `packages/observability/test/logger.test.ts`.

**Interfaces:**

- Consume: `CORRELATION_HEADER`, `isCorrelationId` y el tipo `ServiceName` de `@ticketera/contracts`.
- Produce:

```ts
export type CorrelationMode = 'origin' | 'propagate';
export function resolveCorrelationId(incoming: string | string[] | undefined, mode: CorrelationMode): string;
export function getInstanceId(): string; // process.env.INSTANCE_ID ?? os.hostname()
export function createLoggerParams(options: {
  service: ServiceName;
  correlation: CorrelationMode;
  level?: string;                    // por defecto process.env.LOG_LEVEL ?? 'info'
  destination?: pino.DestinationStream; // solo para pruebas
}): Params;                          // Params de nestjs-pino, para LoggerModule.forRoot(...)
export const CorrelationId: () => ParameterDecorator; // lee el id de la petición en curso
```

Comportamiento de `createLoggerParams`:

- usa `resolveCorrelationId` como `genReqId` y escribe el id en la cabecera de respuesta `x-correlation-id`;
- agrega `correlationId` a cada línea;
- `base` lleva `{ service, instanceId }`;
- `level` sale como texto (`"info"`), no como número;
- no registra las peticiones a `/health/live` ni a `/health/ready`.

Reglas de `resolveCorrelationId`:

- `'origin'` siempre genera un UUID nuevo con `crypto.randomUUID()`;
- `'propagate'` devuelve el valor recibido si `isCorrelationId` lo acepta (con un arreglo, toma el primero) y, si no, genera uno.

- [ ] **Paso 1: pruebas que fallan.**
  - `correlation.test.ts`:
    - en `'origin'`, con un UUID válido recibido, devuelve otro UUID distinto;
    - en `'propagate'`, con un UUID válido, devuelve el mismo;
    - en `'propagate'`, con `'abc\nlevel=error'`, con 300 caracteres o con `undefined`, devuelve un UUID nuevo.
  - `logger.test.ts`: monta una app NestJS mínima con `LoggerModule.forRoot(createLoggerParams({ service: 'gateway', correlation: 'origin', destination }))` y un controlador `GET /ping` que registra `'ping'` y devuelve el id que entrega `@CorrelationId()`. Comprobar:
    - la respuesta trae la cabecera `x-correlation-id` en formato UUID, y es distinta de la que envió la petición;
    - el cuerpo trae ese mismo id;
    - cada línea capturada es JSON con `service: 'gateway'`, `instanceId` no vacío, `correlationId` igual a la cabecera, `level: 'info'` y `msg`;
    - `GET /health/live` no deja ninguna línea.
  - Segundo caso, en `'propagate'`: con la cabecera `3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11`, la respuesta y el log traen ese mismo id.
- [ ] **Paso 2:** `pnpm --filter @ticketera/observability test` → FALLA.
- [ ] **Paso 3:** implementar con `nestjs-pino` (`pinoHttp`: `genReqId`, `customProps`, `autoLogging.ignore`, `formatters.level`).
- [ ] **Paso 4:** `pnpm --filter @ticketera/observability test` → PASA. `pnpm --filter @ticketera/observability build` → compila.

**Criterios de aceptación:**

- CA3.1: las pruebas pasan, con los dos modos y las entradas maliciosas.
- CA3.2: el paquete no depende de ningún servicio.

**Verificación del lote 0 completo:** `pnpm build`, `pnpm test`, `pnpm lint` y `pnpm typecheck` → todos terminan sin errores.

---

## Lote 1

Corrección aprobada el 2026-12-15. Depende del lote 0 y es un solo encargo. El lote 0 dejó a `eventos` y `gateway` sin `zod` ni `nestjs-pino`, que las tareas 5 y 6 importan directamente: la configuración se lee con zod, y la tarea 5 usa `LoggerModule` y `Logger`. Con el aislamiento de pnpm, un paquete no puede importar lo que no declara.

### Tarea 3b: dependencias de los servicios

**Archivos:**

- Modificar: `services/eventos/package.json` y `services/gateway/package.json`, solo el campo `dependencies`.
- Modificar: `pnpm-lock.yaml`, solo lo que regenera `pnpm install`.

**Interfaces:**

- Produce: `eventos` y `gateway` declaran `zod`, `nestjs-pino`, `pino` y `pino-http` con los mismos especificadores que ya usan `packages/contracts` (`zod`) y `packages/observability` (los otros tres). `pino` y `pino-http` son dependencias peer de `nestjs-pino`.
- No cambia nada más: ni los scripts, ni otros paquetes, ni otras versiones del lockfile.

- [ ] **Paso 1:** agregar las 4 dependencias a cada `package.json`, en orden alfabético dentro de `dependencies`.
- [ ] **Paso 2:** `pnpm install` actualiza el lockfile.
- [ ] **Paso 3:** verificar.
  - `pnpm install --frozen-lockfile` termina sin errores.
  - En `services/eventos` y en `services/gateway`, `node -e "require.resolve('zod'); require.resolve('nestjs-pino')"` termina con código 0.
  - `pnpm build`, `pnpm test`, `pnpm lint` y `pnpm typecheck` pasan.
  - `git diff --stat` muestra solo los 3 archivos.

**Criterios de aceptación:**

- CA3b.1: `eventos` y `gateway` resuelven `zod` y `nestjs-pino` desde su carpeta.
- CA3b.2: `pnpm install --frozen-lockfile` funciona en un clon limpio, y el lockfile no cambia ninguna otra versión resuelta.

## Lote 2

Depende del lote 1. Sus tres tareas van en paralelo. Ninguna toca `pnpm-lock.yaml`, las dependencias de un `package.json` ni archivos de otra tarea. Cada una puede cambiar el campo `scripts` del `package.json` de su paquete, porque el lote 0 los dejó como marcadores:

- `build`: `tsc -p tsconfig.build.json`;
- `lint`: `eslint src test`, o `eslint test` en `infra`;
- `typecheck`: `tsc -p tsconfig.json --noEmit`.

`test` y `test:int` se quedan como están. En `infra`, `build` sigue siendo un marcador porque no tiene `src`.

### Tarea 4: infraestructura en compose

**Archivos:**

- Crear: `compose.yaml`, `infra/postgres/init/01-create-databases.sh`, `infra/tsconfig.json`, `infra/jest.config.js`.
- Prueba: `infra/test/db-isolation.int.test.ts`.

**Interfaces:**

- Produce, servicios de compose: `postgres` (`postgres:17-alpine`), `rabbitmq` (`rabbitmq:4-management-alpine`), `redis` (`redis:7-alpine`), `mailpit` (`axllent/mailpit:v1`), `eventos`, `gateway` y `web`.
- Produce, bases y usuarios: `gateway_db`/`gateway`, `eventos_db`/`eventos`, `reservas_db`/`reservas`, `pagos_db`/`pagos` y `entradas_db`/`entradas`. Las contraseñas salen de las variables `*_DB_PASSWORD` de `.env`.
- Produce, contrato de las imágenes de las aplicaciones:
  - el contexto de construcción es la raíz del repo, y el Dockerfile está en `services/<nombre>/Dockerfile` o en `apps/web/Dockerfile`;
  - el puerto viene de `PORT`.
- Produce, entorno de cada aplicación:
  - `eventos`: `PORT=4001`, `DATABASE_URL=postgres://eventos:${EVENTOS_DB_PASSWORD}@postgres:5432/eventos_db`, `SEED_FILE=/app/infra/seed/catalog.json` y `LOG_LEVEL`;
  - `gateway`: `PORT=4000`, `DATABASE_URL` hacia `gateway_db` con el usuario `gateway`, `REDIS_URL=redis://redis:6379`, `EVENTOS_URL=http://eventos:4001`, `EVENTOS_TIMEOUT_MS` y `LOG_LEVEL`;
  - `web`: argumento de construcción `GATEWAY_URL=http://gateway:4000`, y `PORT=3000`.

- [ ] **Paso 1: prueba que falla.** `db-isolation.int.test.ts` levanta `postgres:17-alpine` con Testcontainers, copia el script real a `/docker-entrypoint-initdb.d/` y define las variables de contraseña. Comprueba:
  - existen las 5 bases;
  - `eventos` se conecta a `eventos_db` y puede `CREATE TABLE`;
  - `eventos` intenta conectarse a `gateway_db` → el error tiene código `42501` (sin permiso de conexión);
  - lo mismo para `gateway` → `reservas_db`.
- [ ] **Paso 2:** `pnpm --filter @ticketera/infra test:int` → FALLA (no existe el script).
- [ ] **Paso 3:** escribir el script de init en bash con `set -euo pipefail`. Para cada servicio:
  - crea el rol con `LOGIN` y su contraseña;
  - crea la base con ese rol como dueño;
  - ejecuta `REVOKE ALL ON DATABASE <base> FROM PUBLIC`.

  Fin de línea LF.
- [ ] **Paso 4:** escribir `compose.yaml`. Detalles:
  - **healthchecks:**
    - `postgres`: `pg_isready`;
    - `rabbitmq`: `rabbitmq-diagnostics -q ping`;
    - `redis`: `redis-cli ping`;
    - `eventos` y `gateway`: `wget -qO- http://localhost:$PORT/health/ready`.
  - **`depends_on` con `condition: service_healthy`:**
    - `eventos` → `postgres`;
    - `gateway` → `postgres`, `redis` y `eventos`;
    - `web` → `gateway`.
  - **puertos, solo en `127.0.0.1`:**
    - `web` 3000, `gateway` 4000 y `eventos` 4001;
    - `postgres` `${POSTGRES_HOST_PORT:-5433}:5432` y `redis` `${REDIS_HOST_PORT:-6380}:6379`;
    - `rabbitmq` 5672 y 15672;
    - `mailpit` 8025 y 1025.
  - **volúmenes:** un volumen con nombre para los datos de PostgreSQL, y el script montado en `/docker-entrypoint-initdb.d/`.
  - **RabbitMQ:** usuario y contraseña desde `RABBITMQ_USER` y `RABBITMQ_PASSWORD`.
- [ ] **Paso 5:** verificar.
  - `pnpm --filter @ticketera/infra test:int` → PASA.
  - `docker compose config --quiet` (con un `.env` copiado de `.env.example`) → sin errores.
  - `docker compose up -d postgres rabbitmq redis mailpit` y después `docker compose ps` → los 4 en `healthy` o `running`.

**Criterios de aceptación:**

- CA4.1: un usuario de servicio no puede conectarse a la base de otro servicio; lo prueba un test automático.
- CA4.2: la infraestructura levanta sana con `docker compose up -d postgres rabbitmq redis mailpit`.
- CA4.3: ningún puerto se publica fuera de `127.0.0.1`.

### Tarea 5: servicio `eventos`

**Archivos:**

- Crear: en `services/eventos/` los archivos `tsconfig.json`, `tsconfig.build.json`, `jest.config.js` y `Dockerfile`.
- Crear: en `services/eventos/src/` los archivos `main.ts`, `app.module.ts`, `config.ts`, `db/database.ts`, `db/migrate.ts`, `db/migrations/0001_catalog.ts`, `catalog/seed.ts`, `catalog/catalog.repository.ts`, `catalog/events.controller.ts` y `health/health.controller.ts`.
- Pruebas: en `services/eventos/test/` los archivos `config.test.ts`, `seed.int.test.ts`, `events.int.test.ts` y `health.int.test.ts`.

**Interfaces:**

- Consume: `CatalogSeedSchema`, `venueSeats` y `CatalogEventListSchema` de `@ticketera/contracts`; `createLoggerParams` con `{ service: 'eventos', correlation: 'propagate' }` de `@ticketera/observability`.
- Produce:
  - `GET /events` → 200 con `CatalogEventList`, ordenado por `startsAt` ascendente;
  - `GET /health/live` → 200;
  - `GET /health/ready` → 200 si `select 1` en `eventos_db` responde, y si no, 503.
- Produce, configuración leída con zod:
  - `PORT` (4001);
  - `DATABASE_URL` (obligatoria);
  - `SEED_FILE` (obligatoria);
  - `MIGRATE_ON_START` (`true`);
  - `SEED_ON_START` (`true`);
  - `LOG_LEVEL` (`info`).
- Produce: `seedCatalog(db: Kysely<Database>, seedFilePath: string): Promise<{ venues: number; events: number; seats: number }>`. Inserta o actualiza por id en una sola transacción, así que puede repetirse.
- Tablas, mínimo: `venues` (id, nombre, ciudad, `aisle_after`), `events` (id, nombre, `starts_at timestamptz`, `venue_id`, `price_clp integer`, `featured`) y `seats` (`venue_id`, `seat_id`, fila, número, etiqueta; PK `(venue_id, seat_id)`). Columnas e índices adicionales los decide Codex. `seededSoldOut` no se guarda: es dato para `reservas` en F2.
- Arranque: migraciones, después el seed y después `listen`. Si el seed es inválido, registra un error con la ruta y los problemas de zod, y el proceso termina con código 1.

- [ ] **Paso 1: pruebas que fallan.**
  - `config.test.ts`: sin `DATABASE_URL` → error que nombra la variable; los valores por defecto se aplican.
  - `seed.int.test.ts` (PostgreSQL con Testcontainers):
    - después de migrar y sembrar `infra/seed/catalog.json`, la función devuelve `{ venues: 1, events: 4, seats: 112 }` y las tablas tienen esos conteos;
    - una segunda ejecución deja los mismos conteos;
    - un archivo con `priceClp: -1` rechaza con un error que contiene la ruta del archivo, y las tablas quedan sin cambios.
  - `events.int.test.ts`:
    - `GET /events` → 200, cumple `CatalogEventListSchema` y trae los nombres en este orden: `Gala de Verano`, `Stand-up: Humor de Oficina`, `Festival Rock del Sur`, `Noche de Jazz en el Puerto`;
    - la Gala tiene `priceClp: 18000`, `featured: true` y `venue.name: 'Teatro Central'`;
    - con la cabecera `x-correlation-id: 3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11`, la respuesta devuelve ese mismo id.
  - `health.int.test.ts`:
    - `/health/live` → 200;
    - `/health/ready` → 200 con la base arriba;
    - con el contenedor de PostgreSQL detenido, `/health/ready` → 503.
- [ ] **Paso 2:** `pnpm --filter @ticketera/eventos test` y `pnpm --filter @ticketera/eventos test:int` → FALLAN.
- [ ] **Paso 3:** implementar. Kysely con `PostgresDialect` sobre un `Pool` de `pg`. Migraciones con `Migrator` y una lista de migraciones importada en código, sin leer carpetas en tiempo de ejecución, para que funcione igual compilado. Terminus con un indicador propio para PostgreSQL. `LoggerModule.forRoot(createLoggerParams(...))` y `app.useLogger(app.get(Logger))`.
- [ ] **Paso 4:** escribir el `Dockerfile` en varias etapas sobre `node:22-alpine`:
  - compila `@ticketera/eventos` con sus dependencias del workspace;
  - copia `infra/seed/catalog.json` a `/app/infra/seed/catalog.json`;
  - corre como usuario sin privilegios y con `TZ=UTC`.
- [ ] **Paso 5:** verificar.
  - `pnpm --filter @ticketera/eventos test` → PASA, y `test:int` → PASA.
  - `docker build -f services/eventos/Dockerfile .` → construye.

**Criterios de aceptación:**

- CA5.1: `GET /events` devuelve los 4 eventos del seed, en orden y con el contrato.
- CA5.2: el seed se puede repetir sin duplicar, y uno inválido detiene el arranque.
- CA5.3: `/health/ready` refleja el estado de la base.
- CA5.4: los logs llevan el correlation id que llega de `gateway`.

### Tarea 6: servicio `gateway`

**Archivos:**

- Crear: en `services/gateway/` los archivos `tsconfig.json`, `tsconfig.build.json`, `jest.config.js` y `Dockerfile`.
- Crear: en `services/gateway/src/` los archivos `main.ts`, `app.module.ts`, `config.ts`, `catalog/eventos.client.ts`, `catalog/events.controller.ts`, `health/health.controller.ts`, `health/postgres.indicator.ts` y `health/redis.indicator.ts`.
- Pruebas: en `services/gateway/test/` los archivos `config.test.ts`, `events.test.ts` y `health.int.test.ts`.

**Interfaces:**

- Consume: `CatalogEventListSchema`, `EventListResponse`, `ApiError` y `CORRELATION_HEADER` de `@ticketera/contracts`; `createLoggerParams` con `{ service: 'gateway', correlation: 'origin' }` y `CorrelationId` de `@ticketera/observability`.
- Produce, `GET /events`:
  - 200 con `EventListResponse`: los eventos de `eventos` en el mismo orden, cada uno con `availability: null`;
  - 503 con `{ error: { code: 'catalog_unavailable', message: 'El catálogo no está disponible.' } }` si `eventos` falla, tarda más de `EVENTOS_TIMEOUT_MS` o responde algo que no cumple `CatalogEventListSchema`.
- Produce: `EventosClient.listEvents(correlationId: string): Promise<CatalogEventList>`. Usa `fetch` de Node con `AbortSignal.timeout(EVENTOS_TIMEOUT_MS)`, envía `x-correlation-id` y valida la respuesta. Ante cualquier falla lanza `CatalogUnavailableError`.
- Produce, health:
  - `GET /health/live` → 200;
  - `GET /health/ready` → 200 si `gateway_db` responde a `select 1` y Redis a `PING`; si no, 503.
  - No revisa `eventos`: cada servicio revisa solo sus dependencias directas, para que una caída no se propague.
- Produce, configuración leída con zod:
  - `PORT` (4000);
  - `DATABASE_URL`, `REDIS_URL` y `EVENTOS_URL` (obligatorias);
  - `EVENTOS_TIMEOUT_MS` (2000);
  - `LOG_LEVEL` (`info`).

- [ ] **Paso 1: pruebas que fallan.**
  - `config.test.ts`: sin `EVENTOS_URL` → error que nombra la variable.
  - `events.test.ts`: `eventos` se reemplaza por un servidor `node:http` local dentro de la prueba, sin librerías nuevas. Casos:
    - **respuesta válida:** 200 con 4 eventos, todos con `availability: null` y en el orden recibido;
    - **cabecera hacia `eventos`:** el servidor falso recibió `x-correlation-id` igual a la cabecera de respuesta de `gateway`;
    - **id del cliente ignorado:** una petición con `x-correlation-id: 3f1c2a9e-8b4d-4e6f-a1c3-5d7e9f0b2a11` recibe otro id;
    - **error de `eventos`:** si responde 500 → 503 `catalog_unavailable`;
    - **timeout:** con `EVENTOS_TIMEOUT_MS=200`, si nunca responde, `gateway` contesta 503 en menos de 1 s;
    - **contrato roto:** si responde `{ events: [{ id: 'x' }] }` → 503;
    - **conexión rechazada** (puerto cerrado) → 503.
  - `health.int.test.ts` (PostgreSQL y Redis con Testcontainers):
    - `/health/live` → 200;
    - `/health/ready` → 200 con ambos arriba;
    - con Redis detenido → 503.
- [ ] **Paso 2:** `pnpm --filter @ticketera/gateway test` → FALLA.
- [ ] **Paso 3:** implementar. Redis con `ioredis` (`lazyConnect` y `maxRetriesPerRequest: 1`, para que la verificación no se cuelgue). PostgreSQL con `pg.Pool`: en F1 todavía no hay tablas en `gateway_db`. Desactivar `x-powered-by`.
- [ ] **Paso 4:** escribir el `Dockerfile` con el mismo esquema de la tarea 5, sin el seed.
- [ ] **Paso 5:** verificar.
  - `pnpm --filter @ticketera/gateway test` → PASA, y `test:int` → PASA.
  - `docker build -f services/gateway/Dockerfile .` → construye.

**Criterios de aceptación:**

- CA6.1: `GET /events` compone la respuesta pública con `availability: null`.
- CA6.2: el correlation id nace en `gateway`, se devuelve al cliente y viaja a `eventos`; el del cliente se ignora.
- CA6.3: con `eventos` caído, lento o fuera de contrato, la respuesta es 503 `catalog_unavailable` dentro del timeout.
- CA6.4: `/health/ready` refleja PostgreSQL y Redis.

---

## Lote 3

Depende del lote 2 integrado. Sus dos tareas van en paralelo. La tarea 7 puede cambiar el campo `scripts` de `apps/web/package.json`, con el mismo criterio del lote 2.

### Tarea 7: `web`, la página de inicio

**Archivos:**

- Crear: en `apps/web/` los archivos `next.config.ts`, `tsconfig.json`, `jest.config.js`, `jest.setup.ts`, `playwright.config.ts` y `Dockerfile`.
- Crear: en `apps/web/src/app/` los archivos `layout.tsx`, `page.tsx` y `globals.css`.
- Crear: en `apps/web/src/components/` los archivos `TopBar.tsx`, `EventList.tsx`, `EventCard.tsx`, `AvailabilityChip.tsx`, `Skeleton.tsx` e `InlineError.tsx`, cada uno con su `*.module.css`.
- Crear: en `apps/web/src/lib/` los archivos `api.ts` y `format.ts`.
- Pruebas:
  - `apps/web/src/**/*.test.tsx` y `apps/web/src/lib/*.test.ts`;
  - `apps/web/e2e/visual/home.visual.ts`, con sus capturas en `apps/web/e2e/visual/__screenshots__/`;
  - `apps/web/e2e/home.e2e.ts`.

**Interfaces:**

- Consume: `EventListResponseSchema`, `EventSummary` y `Availability` de `@ticketera/contracts`.
- Consume: `GET /api/events`, reescrito por `next.config.ts` hacia `${GATEWAY_URL}/events`. `GATEWAY_URL` vale por defecto `http://localhost:4000`. También `output: 'standalone'`.
- Produce, en `lib/`:
  - `fetchEvents(signal?: AbortSignal): Promise<EventSummary[]>`: lanza un error si la respuesta no es 2xx o no cumple el esquema;
  - `formatClp(amount: number): string`;
  - `formatEventDate(iso: string): string`: hora de `America/Santiago`, sin importar la zona del servidor o del navegador.
- Produce, componentes:
  - `AvailabilityChip({ availability })`;
  - `EventCard({ event, variant: 'featured' | 'default' })`;
  - `EventList()`, un componente cliente con los 4 estados;
  - `TopBar()`.

Contenido y estados (spec §11.3 y §11.4):

- **`TopBar`:** logo "Ticketera." y el enlace "Eventos". Mis entradas, Modo demo y sesión se agregan en F2, F5 y F6.
- **`EventCard`:**
  - muestra fecha, nombre, recinto con ciudad, precio final y el chip;
  - la variante `featured` es el destacado grande, con el título en Playfair Display;
  - en F1 no es un enlace (el detalle llega en F2).
- **`AvailabilityChip`:**
  - `available` → "Disponible", con `--accent`;
  - `few_left` → "Quedan pocos", con `--warning`;
  - `sold_out` → "Agotado", con `--danger`;
  - `null` → no se muestra nada;
  - siempre lleva texto, no solo color.
- **Inicio:**
  - **cargando:** `Skeleton` del destacado y de 3 tarjetas, con `aria-busy="true"`;
  - **vacío:** "No hay eventos a la venta";
  - **con datos:** el evento `featured` (si no hay, el primero) como destacado y el resto bajo el título "Próximos eventos";
  - **error:** `InlineError` con "No pudimos cargar los eventos." y el botón "Reintentar", que vuelve a pedir la lista.
- **Estilos:**
  - `globals.css` define todos los tokens de spec §11.2 como variables CSS, la escala de espaciado, los radios y el anillo de foco;
  - fuentes desde `@fontsource` (Playfair Display 600 y 700, Inter variable, JetBrains Mono variable);
  - CSS Modules, sin hex fuera de `globals.css`;
  - el brillo del skeleton se apaga con `prefers-reduced-motion`.

- [ ] **Paso 1: pruebas unitarias que fallan** (Jest con jsdom y Testing Library; `fetch` simulado).
  - `format.test.ts`:
    - `formatClp(18000) === '$18.000'`;
    - `formatEventDate('2028-01-22T20:00:00-03:00') === 'Sáb 22 ene · 20:00'`;
    - con `process.env.TZ = 'UTC'` el resultado no cambia;
    - `formatEventDate('2028-02-13T20:30:00-03:00') === 'Dom 13 feb · 20:30'`.
  - `AvailabilityChip.test.tsx`: los 3 textos exactos, y con `null` el contenedor queda vacío.
  - `EventCard.test.tsx`: muestra "Gala de Verano", "Sáb 22 ene · 20:00", "Teatro Central, Santiago" y "$18.000"; con `availability: null` no hay chip.
  - `EventList.test.tsx`:
    - mientras la petición está pendiente hay un elemento con `aria-busy="true"`;
    - con 4 eventos: "Gala de Verano" en el destacado, "Próximos eventos" y los otros 3 nombres;
    - con `{ events: [] }`: "No hay eventos a la venta";
    - con 503: "No pudimos cargar los eventos.", y al pulsar "Reintentar" con la siguiente respuesta correcta aparecen los eventos;
    - con un cuerpo fuera de contrato: el mismo estado de error.
  - `api.test.ts`: `fetchEvents` llama a `/api/events`; con 503 lanza un error; con un cuerpo válido devuelve el arreglo.
- [ ] **Paso 2:** `pnpm --filter @ticketera/web test` → FALLA.
- [ ] **Paso 3:** implementar los componentes, `lib/`, el layout (`lang="es"`) y la página.
- [ ] **Paso 4:** `pnpm --filter @ticketera/web test` → PASA.
- [ ] **Paso 5: capturas.** `home.visual.ts` corre con Playwright contra `next build` y `next start` en el puerto 3100. Simula `/api/events` con `page.route`. Cubre:
  - los estados con datos (los 4 eventos, cada uno con un chip distinto: `available`, `few_left`, `sold_out` y `null`), vacío, error y cargando (la ruta no responde);
  - los viewports 375×812 y 1440×900;
  - `toHaveScreenshot` con `animations: 'disabled'`.

  Las capturas de referencia se generan en esta máquina y van en `__screenshots__/`. Ejecutar `pnpm --filter @ticketera/web test:visual -- --update-snapshots` una vez, y después sin `--update-snapshots` → PASA.
- [ ] **Paso 6: e2e sobre compose.** `home.e2e.ts` usa `baseURL` `http://localhost:3000` y supone la pila levantada. Comprueba que la página muestra los 4 nombres del seed y ningún mensaje de error.
- [ ] **Paso 7:** escribir el `Dockerfile`: varias etapas sobre `node:22-alpine`, `ARG GATEWAY_URL`, salida standalone, usuario sin privilegios y `TZ=UTC`.
- [ ] **Paso 8:** verificar.
  - `pnpm --filter @ticketera/web lint` y `pnpm --filter @ticketera/web typecheck` → sin errores.
  - `docker compose down -v` y `docker compose up -d --build` (con `.env` copiado de `.env.example`) → todos los servicios `healthy` o `running`.
  - `pnpm test:e2e` → PASA.

**Criterios de aceptación:**

- CA7.1: la página de inicio muestra los 4 eventos del seed con la pila levantada desde cero.
- CA7.2: los 4 estados de spec §11.4 (Inicio) existen y tienen captura en 375 y 1440 px.
- CA7.3: los componentes usan solo variables de los tokens.
- CA7.4: la fecha y el precio se formatean según Chile, sin importar la zona horaria del entorno.

### Tarea 8: comprobación de la pila (`pnpm smoke`)

**Archivos:**

- Crear: `scripts/smoke-f1.mjs`.

**Interfaces:**

- Consume: los puertos publicados (`gateway` 4000, `eventos` 4001) y `docker compose` en el PATH.
- Produce: `pnpm smoke`. Sale con código 0 e imprime `SMOKE F1 OK` si pasan todos los chequeos. Si no, imprime el chequeo que falló y sale con código 1.

Solo usa Node 22 (`fetch`, `node:child_process`), sin librerías. Chequeos, en orden:

1. `GET http://localhost:4000/health/ready` → 200.
2. `GET http://localhost:4001/health/ready` → 200.
3. `GET http://localhost:4000/events` → 200, 4 eventos y una cabecera `x-correlation-id` con forma de UUID.
4. Correlation id en los logs. Hasta 3 s después, `docker compose logs --no-color gateway eventos`:
   - se interpreta cada línea JSON;
   - debe haber al menos una línea con ese `correlationId` y `service: 'gateway'`, y otra con `service: 'eventos'`.
5. Aislamiento:
   - `docker compose exec -T postgres sh -c 'PGPASSWORD="$EVENTOS_DB_PASSWORD" psql -h localhost -U eventos -d gateway_db -c "select 1"'` debe fallar, y su salida debe contener `permission denied`;
   - la misma orden contra `eventos_db` debe funcionar.

- [ ] **Paso 1:** con la pila sin levantar (`docker compose down`), `pnpm smoke` → FALLA en el chequeo 1 con un mensaje claro.
- [ ] **Paso 2:** implementar los chequeos.
- [ ] **Paso 3:** con `docker compose up -d --build gateway eventos postgres redis`, `pnpm smoke` → `SMOKE F1 OK`.

**Criterios de aceptación:**

- CA8.1: `pnpm smoke` comprueba de forma repetible tres "Terminada cuando" de F1: el health de `gateway` y `eventos`, el mismo correlation id en ambos logs y el aislamiento entre bases.

---

## Cómo se comprueba F1 completa

Lo ejecuta Claude después de integrar el lote 3. Cubre la fila F1 de la hoja de ruta.

| Terminada cuando | Comprobación |
| --- | --- |
| `docker compose up` desde cero levanta todo | `docker compose down -v`, `docker compose up -d --build` y `docker compose ps` → todos `healthy` o `running` |
| La página de inicio muestra los 4 eventos | `pnpm test:e2e` → PASA |
| `/health/ready` ok en `gateway` y `eventos` | `pnpm smoke`, chequeos 1 y 2 |
| Un mismo correlation id en los logs de ambos | `pnpm smoke`, chequeo 4 |
| Un servicio no puede entrar a la base de otro | `pnpm smoke`, chequeo 5, y `infra/test/db-isolation.int.test.ts` |

Además: `pnpm test:all`, `pnpm lint` y `pnpm typecheck` sin errores, y revisión visual de las capturas de la tarea 7.

## Comandos (para `AGENTS.md`)

Claude los copia en `AGENTS.md` al aprobarse el plan.

| Acción | Comando |
| --- | --- |
| Instalar | `pnpm install --frozen-lockfile` |
| Desarrollo | `docker compose up --build` |
| Pruebas (todas) | `pnpm test:all` |
| Pruebas (un archivo) | `pnpm --filter <paquete> exec jest <ruta>` |
| Pruebas visuales (capturas) | `pnpm --filter @ticketera/web test:visual` |
| Lint | `pnpm lint` |
| Tipos | `pnpm typecheck` |

## Lotes

| Lote | Tareas | Archivos que tocan | Pruebas existentes que cambia | Depende de |
| --- | --- | --- | --- | --- |
| 0 | T1 · T2 · T3 (un solo encargo) | `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `.npmrc`, `.nvmrc`, `tsconfig.base.json`, `jest.preset.js`, `eslint.config.mjs`, `.prettierrc.json`, `.gitattributes`, `.gitignore`, `.dockerignore`, `.env.example`, `{services/eventos,services/gateway,apps/web,infra}/package.json`, `packages/contracts/`, `packages/observability/`, `infra/seed/catalog.json` | — | — |
| 1 | T3b | `services/eventos/package.json` y `services/gateway/package.json` (solo `dependencies`), `pnpm-lock.yaml` | — | Lote 0 |
| 2 | T4 · T5 · T6 | T4: `compose.yaml`, `infra/postgres/`, `infra/test/`, `infra/tsconfig.json`, `infra/jest.config.js`, `scripts` de `infra/package.json` · T5: `services/eventos/`, del `package.json` solo `scripts` · T6: `services/gateway/`, del `package.json` solo `scripts` | — | Lote 1 |
| 3 | T7 · T8 | T7: `apps/web/`, del `package.json` solo `scripts` · T8: `scripts/smoke-f1.mjs` | — | Lote 2 |

## Dependencias nuevas

Raíz: `typescript` · `@types/node` · `jest` · `ts-jest` · `@types/jest` · `eslint` · `@eslint/js` · `typescript-eslint` · `prettier` · `eslint-config-prettier`

`packages/contracts`: `zod`

`packages/observability`: `nestjs-pino` · `pino` · `pino-http` · `@nestjs/common` · `@nestjs/core` · `@nestjs/platform-express` · `@nestjs/testing` · `supertest` · `@types/supertest` · `reflect-metadata` · `rxjs`

`services/eventos` y `services/gateway`: `zod` · `nestjs-pino` · `pino` · `pino-http` (agregadas por la tarea 3b) · `@nestjs/common` · `@nestjs/core` · `@nestjs/platform-express` · `@nestjs/terminus` · `reflect-metadata` · `rxjs` · `pg` · `@types/pg` · `@nestjs/testing` · `supertest` · `@types/supertest` · `testcontainers` · `@testcontainers/postgresql`. Solo `eventos`: `kysely`. Solo `gateway`: `ioredis` · `@testcontainers/redis`

`infra`: `testcontainers` · `@testcontainers/postgresql` · `pg` · `@types/pg`

`apps/web`: `next` · `react` · `react-dom` · `@types/react` · `@types/react-dom` · `@fontsource/playfair-display` · `@fontsource-variable/inter` · `@fontsource-variable/jetbrains-mono` · `jest-environment-jsdom` · `@testing-library/react` · `@testing-library/jest-dom` · `@playwright/test` · `@next/eslint-plugin-next`

Versiones: la última estable dentro de la versión mayor que fija el stack (NestJS 11, Next.js 15, React 19, zod 4, PostgreSQL 17 para las imágenes). Quedan fijadas en `pnpm-lock.yaml`.
