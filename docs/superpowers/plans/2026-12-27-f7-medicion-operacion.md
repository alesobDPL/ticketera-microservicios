# F7 · Medición y operación · plan de implementación

[Volver al inicio](../../00-inicio.md) · [Hoja de ruta](../../hoja-de-ruta.md) · [Diseño del MVP](../specs/2026-12-15-ticketera-mvp-design.md) · [Reglas de lotes](README.md)

Estado: **Aprobado (2026-12-27)** por el propietario, junto con sus [preguntas abiertas](#preguntas-abiertas) según la recomendación y las descargas de la pregunta 4. Borrador del subagente Opus.

**Autorización adicional (2026-12-27):** Claude puede aceptar e integrar los encargos de F7 en `feat/f7-medicion-operacion` cuando su auditoría quede en verde. El merge a `main`, el push, el despliegue y los cambios de alcance siguen necesitando el sí del propietario.

> **Cómo se ejecuta:** por encargos, uno por tarea, en la rama `feat/f7-medicion-operacion`, creada desde `main` después de decidir E95 (toca `reservations.service.ts`, igual que T4). El implementador es Codex o, mientras dure la excepción de `CLAUDE.md`, el subagente Sonnet. Nadie usa `subagent-driven-development` ni `executing-plans`. Cada paso usa casillas (`- [ ]`).

**Objetivo:** medir la apertura de una venta con números reales, mostrar `pagos` con 2 réplicas, vigilar los servicios con Uptime Kuma y `/metrics`, y evitar que un visitante frene los pagos de todos.

**Arquitectura:** `packages/observability` gana un registro Prometheus por aplicación y un servidor HTTP mínimo en un **puerto interno aparte** (9464), que nunca pasa por `gateway` ni por `web`. `packages/messaging` avisa el resultado de cada mensaje con un callback, sin conocer Prometheus. Los cobros con falla de demo van a una cola propia de `pagos`, y `gateway` limita cuántos inicia cada comprador. k6 mide con usuarios de carga y un script genera el informe.

**Stack:** el actual, más `prom-client`, la imagen `louislam/uptime-kuma` y `grafana/k6` (ya declarada en `compose.yaml`).

**Spec:** §5.3, §6 (tabla), §6.1, §6.2, §9, §10, §12, §15 (puntos 6 y 10), §16 (punto 1). Hallazgos N1, N2 y N8 de la revisión final de F6 (documento privado).

## Decisiones de este plan

Las marcadas con ⚑ van como [preguntas abiertas](#preguntas-abiertas).

1. **`/metrics` en el puerto 9464, no en el puerto de la API.** `web` reenvía `/api/:path*` completo a `gateway`: una ruta `/metrics` en el puerto 4000 quedaría pública en `/api/metrics` y contradiría §9. El puerto no se publica en el host. Se consulta con `docker compose exec <servicio> wget -qO- http://127.0.0.1:9464/metrics`.
2. **`prom-client` solo en `packages/observability`.** Los servicios usan la interfaz de T1, sin importar la librería. Un registro por aplicación, nunca el global: las pruebas levantan varias en un proceso.
3. **Etiquetas acotadas.** La ruta es el patrón de Express (`/reservations/:id`), nunca la URL; lo que no calza es `unmatched`. Ningún id, correo ni `userId` en las etiquetas. No se cuentan `/health/*` ni `/demo/stream` (un stream de minutos falsearía la latencia).
4. **"Retenciones activas" se lee de la base en cada consulta,** no con un contador en memoria: el barrido, los reinicios y las réplicas lo desviarían.
5. **⚑ N1, parte A: enfriamiento por comprador.** `gateway` acepta un cobro **con falla activa** cada 30 s por usuario (`DEMO_FAULT_CHARGE_COOLDOWN_SECONDS`; 0 lo apaga). Repetir el pago de **la misma reserva** siempre pasa, para no romper el doble clic (202). Otra reserva recibe el 429 `rate_limited` que `web` ya sabe mostrar. Los pagos sin falla no se tocan.
6. **⚑ N1, parte B: cola aparte para cobros con falla** (`pagos.demo`, *bulkhead*). El enfriamiento solo no basta: 5 invitados por IP bastan para saturar la única vía (5 × 8,5 s cada 30 s). Con la cola aparte, los cobros lentos solo esperan entre sí. `prefetch` sigue en 1 en ambas, así el reparto entre réplicas se ve. El tipo del mensaje no cambia, solo su clave de ruteo.
7. **El circuito sigue compartido por réplica** (§6.2, aprobado). Consecuencia de la decisión 6: un cobro normal aprobado durante los ~7 s de un "Hacer fallar pagos" pone en cero las fallas, y ese circuito puede no abrirse. Con un solo comprador se abre como hoy. **Riesgo residual:** un invitado insistente puede mantener abierto el circuito parte del tiempo; T11 lo mide y F9 decide.
8. **⚑ N2 entra en F7** (T8): vida máxima de 15 min por stream, tope global de 200 y de 30 por IP. En local todos comparten la IP del contenedor `web`, por eso el tope por IP no es menor.
9. **⚑ Uptime Kuma local en compose,** con el perfil `ops` y configurado por script. El de Oracle no puede ver una red local; en F9 puede vigilar la URL pública desde fuera. Imagen `louislam/uptime-kuma:2.5.13-slim`. El script usa el `socket.io-client` que la imagen ya trae: el repo no suma esa dependencia.
10. **Sin limpieza de `outbox` ni `processed_messages`** (cierra el Pendiente de §5.3). El relé lee por un índice parcial de no publicados, `demo:redeliver` necesita las filas publicadas y F9 reinicia la base cada noche. El informe anota su tamaño.
11. **N8: sin índice nuevo.** Una reserva `CONFIRMED` ocupa asientos, así que hay como máximo 448 (4 eventos × 112), y el índice (`status`, `expires_at`) ya filtra por estado. T12 lo confirma con un `EXPLAIN`.
12. **Carga:** 100, 300 y 500 usuarios sobre un evento de 112 asientos, 3 corridas por nivel más un calentamiento descartado. Se publica la mediana y el rango. No hay umbral de latencia: es una medición. Los 5xx se publican, no se esconden. `load:hold` (F2) queda como prueba rápida.
13. **Orden de recorte (§16):** T11 pierde primero las 2 réplicas; luego T10 (Kuma); luego `/metrics`. T9 y T12 no se recortan.

## Restricciones globales

- Siguen las de F3 a F6: TypeScript estricto, outbox solo con la transacción abierta, ack después del commit, `pagos`, `entradas-avisos` y la pasarela sin puertos en el host.
- Medir nunca rompe: ni un error de Prometheus ni un scrape lento pueden afectar un pedido o un mensaje.
- Métricas, informes y scripts no imprimen credenciales, correos ni cookies. El informe lleva hardware y versiones, no el nombre del equipo ni del usuario.
- Kuma escucha solo en `127.0.0.1`. `.env.example`, solo valores ficticios.
- Los scripts con la pila usan los mismos puertos del host: **sus verificaciones van por turnos**, aunque el código se escriba en paralelo, con un `COMPOSE_PROJECT_NAME` propio (`ticketera-f7`) y `down -v --rmi local` al final. No tocar el volumen de la pila habitual.
- `test:int`, de a un paquete.
- Fuera de F7: credenciales de RabbitMQ (N3) y despliegue (F9); README y diagrama (F8); Grafana.

## Foco de revisión

1. **`/metrics` alcanzable desde fuera** (`/api/metrics`, `:4000/metrics`): debe dar 404. Lo fija T11.
2. **PostgreSQL caído durante un scrape:** `/metrics` responde 200 sin `ticketera_active_holds`, y no 500. Lo fijan T1 y T4.
3. **Doble clic en "Pagar" con una falla activa:** ambas respuestas son 202 y hay un solo cobro. Lo fija T6.
4. **Una compra normal con cobros lentos delante:** no espera por ellos. Lo fijan T5 y T11.
5. **Una réplica se detiene con un cobro en curso:** el mensaje se reentrega a la otra y se cobra una sola vez. Lo fija T11.

## Lote 0

### Tarea 1: métricas comunes (`packages/observability`)

**Archivos**
- Crear: `packages/observability/src/metrics.ts`, `packages/observability/src/metrics-server.ts`, `packages/observability/test/metrics.test.ts`
- Modificar: `packages/observability/src/index.ts`, `packages/observability/package.json`, `pnpm-lock.yaml`

**Interfaces que produce**

```ts
export const SERVICE_METRICS: unique symbol; // token de Nest
export type GaugeSample = { labels?: Record<string, string>; value: number };
/** Compatible con `MessageOutcome` de packages/messaging, sin importarlo. */
export type MessageObservation = { queue: string; type: string; outcome: string };

export interface ServiceMetrics {
  httpMiddleware(request: IncomingMessage, response: ServerResponse, next: () => void): void;
  onMessage(observation: MessageObservation): void;
  gauge(options: { name: string; help: string; labelNames?: string[];
    read(): GaugeSample[] | Promise<GaugeSample[]> }): void;
  render(): Promise<{ contentType: string; body: string }>;
}
export function createServiceMetrics(options: {
  service: ServiceName; ignoreRoutes?: string[]; logger?: Pick<Logger, 'warn'>;
}): ServiceMetrics;
export function startMetricsServer(options: {
  metrics: ServiceMetrics; port: number; logger: Pick<Logger, 'warn'>;
}): Promise<{ port: number; close(): Promise<void> }>;
```

| Métrica | Tipo | Etiquetas |
| --- | --- | --- |
| `http_request_duration_seconds` (su `_count` da los pedidos) | histograma: 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5 | `method`, `route`, `status_code` |
| `ticketera_messages_total` | contador | `queue`, `type`, `outcome` |
| Las de proceso de `prom-client` | — | — |

Todas llevan `service` como etiqueta por defecto.

- [ ] Escribir `metrics.test.ts` con una app Express mínima y verlo fallar. Casos: `/reservations/<uuid>` sale como `/reservations/:id`; una ruta desconocida, como `unmatched`; `/health/ready` y las de `ignoreRoutes` no aparecen; un cliente que corta antes de la respuesta cuenta una vez, con `status_code="aborted"`; dos `createServiceMetrics` no comparten valores; un `gauge` cuyo `read` falla o supera 1 s se omite, registra `warn` y el resto se entrega; el servidor responde 200 solo a `GET /metrics` y 404 a lo demás; `port: 0` funciona.
- [ ] Implementar. La duración se registra en `close` de la respuesta, con `request.baseUrl + request.route.path`. Las métricas de proceso se activan en `startMetricsServer`, no en `createServiceMetrics`, para no dejar temporizadores en las pruebas. El servidor usa `unref()`.
- [ ] `pnpm --filter @ticketera/observability test`, `typecheck` y `lint`: PASA.

**Criterios de aceptación**
- CA1.1 `prom-client` es el único cambio de dependencias del lockfile (más sus transitivas).
- CA1.2 Ninguna etiqueta contiene un UUID ni una query string.

### Tarea 2: resultado de los mensajes, clave de ruteo y varias colas (`packages/messaging`)

**Archivos**
- Modificar: `packages/messaging/src/{consumer,runtime,outbox,telemetry,index}.ts`, `packages/messaging/test/{consumer,telemetry}.test.ts`, `packages/messaging/test/outbox.int.test.ts`

**Interfaces que produce**

```ts
export type MessageOutcome = {
  queue: string; type: string; // 'unknown' si el sobre no se pudo leer
  outcome: 'processed' | 'duplicate' | 'retried' | 'dead_lettered' | 'invalid';
};
// Opcional en createIdempotentConsumer, createTwoPhaseConsumer y startMessaging:
onOutcome?: (outcome: MessageOutcome) => void;
export function writeOutbox(trx, envelope, options?: { routingKey?: string }): Promise<void>;
// createDemoTelemetry: heartbeat.queue pasa a `string | string[]`; el largo es la suma.
```

- [ ] Agregar los casos y verlos fallar: un `outcome` por entrega en cada uno de los 5 caminos; un `onOutcome` que lanza no impide el ack ni cierra el canal; `writeOutbox` sin opciones sigue usando `envelope.type`; con `routingKey` guarda esa clave y el mismo `type`; con dos colas, `queueDepth` es la suma, y `null` si falla la lectura de alguna.
- [ ] Implementar. `type` sale del contrato validado, nunca del texto recibido.
- [ ] `pnpm --filter @ticketera/messaging test:all`, `typecheck` y `lint`: PASA.

**Criterios de aceptación**
- CA2.1 Los servicios actuales compilan y pasan sin cambios: todo lo nuevo es opcional.

### Tarea 3: contrato, compose y comandos compartidos

**Archivos**
- Modificar: `packages/contracts/src/messages.ts`, `packages/contracts/test/messages.test.ts`, `compose.yaml`, `.env.example`, `package.json` (solo `scripts`)

**Interfaces que produce**
- `PAYMENTS_CHARGE_DEMO_ROUTING_KEY = 'payments.charge.demo'` en `packages/contracts`. No es un tipo de mensaje: no entra en `MESSAGE_TYPES` ni en `MessageSchemas`.
- Variables de `gateway` en `compose.yaml` y `.env.example`: `DEMO_FAULT_CHARGE_COOLDOWN_SECONDS=30`, `DEMO_STREAM_MAX_AGE_SECONDS=900`, `DEMO_STREAMS_MAX=200`, `DEMO_STREAMS_PER_IP=30`.
- Servicio `uptime-kuma`: perfil `ops`, imagen fijada en la decisión 9, `UPTIME_KUMA_DB_TYPE=sqlite`, `KUMA_USER` y `KUMA_PASSWORD` desde el entorno, puerto `127.0.0.1:${KUMA_HOST_PORT:-3001}:3001`, volumen `uptime-kuma-data` en `/app/data` e `./infra/uptime-kuma` montado de solo lectura en `/setup`.
- `scripts`: `load:sale` → `scripts/load-sale.mjs`; `kuma:setup` → `scripts/kuma-setup.mjs`; `smoke:kuma` → `scripts/smoke-kuma.mjs`; `smoke:f7` → `scripts/smoke-f7.mjs`.

- [ ] Escribir la prueba del contrato (la clave no es un `MessageType`), implementar y correr `pnpm --filter @ticketera/contracts test`: PASA.
- [ ] `docker compose --env-file .env.example config --quiet` y lo mismo con `--profile ops`: sin errores.

**Criterios de aceptación**
- CA3.1 `docker compose up` sin perfil no levanta Kuma. El puerto 9464 no aparece en ningún `ports`.

## Lote 1

**Común a T4, T5, T6 y T7:** `METRICS_PORT` en el `config.ts` del servicio (entero, por defecto 9464); proveedor `SERVICE_METRICS` en `AppModule.register`; `app.use(metrics.httpMiddleware)` antes de las rutas; `startMetricsServer` en `bootstrap()`, después de `app.listen`, **no** en `createApp`; `onOutcome: metrics.onMessage` en cada consumidor. Si el puerto de métricas falla al abrir, se registra `warn` y el servicio sigue.

### Tarea 4: `reservas`, métricas y ruteo de cobros con falla

**Archivos**
- Crear: `services/reservas/test/metrics.int.test.ts`
- Modificar: `services/reservas/src/{main,app.module,config}.ts`, `services/reservas/src/payments/messaging.module.ts`, `services/reservas/src/reservations/reservations.service.ts`, `services/reservas/test/{config,pay.int}.test.ts`

**Interfaces**
- Consume: T1, `writeOutbox` con `routingKey` (T2) y `PAYMENTS_CHARGE_DEMO_ROUTING_KEY` (T3).
- Produce: `ticketera_active_holds{status="HELD"|"PAYMENT_PENDING"}`, siempre con las dos series, aunque valgan 0.

- [ ] Cambiar `pay.int.test.ts`: con `demoFault` `fail` o `slow`, `routing_key` es `payments.charge.demo` y `type` sigue en `payments.charge`; con `none`, ambos son `payments.charge`. Verlo fallar.
- [ ] Escribir `metrics.int.test.ts`: tras una retención, `HELD` vale 1; tras pagar, 0 y `PAYMENT_PENDING` 1; tras soltar o vencer, 0; con PostgreSQL detenido, `render()` se resuelve sin esa métrica.
- [ ] Implementar y correr `pnpm --filter @ticketera/reservas test`, `test:int`, `typecheck` y `lint`: PASA.

**Criterios de aceptación**
- CA4.1 La lectura es una sola consulta agrupada que usa `reservations_status_expires_at_idx`.

### Tarea 5: `pagos`, métricas, circuito y cola de demo

**Archivos**
- Crear: `services/pagos/test/{metrics,demo-lane}.int.test.ts`
- Modificar: `services/pagos/src/{main,app.module,config,telemetry}.ts`, `services/pagos/test/config.test.ts`

**Interfaces**
- Consume: T1, T2 y T3.
- Produce: `ticketera_circuit_state{state}` (1 en el estado de `observedState()`, 0 en los otros dos) y la cola `pagos.demo`, ligada a `payments.charge.demo`, con `prefetch: 1`, el mismo `begin`/`finish` que los cobros de `pagos.commands` y la misma DLQ. Los reembolsos siguen en `pagos.commands`.

- [ ] Escribir `demo-lane.int.test.ts` y verlo fallar: con 3 cobros `slow` en `pagos.demo`, uno normal publicado después se aprueba antes de que termine el primero lento; el mismo `messageId` en ambas colas cobra una vez; un cobro `fail` agota sus 4 intentos y abre el circuito, y entonces el siguiente normal recibe `circuit_open`.
- [ ] Escribir `metrics.int.test.ts`: `ticketera_messages_total` suma `processed` y `duplicate`; el circuito pasa de `closed` a `open`, y a `half_open` al cumplirse la espera, sin un cobro nuevo.
- [ ] Implementar. El latido suma las dos colas. `pnpm --filter @ticketera/pagos test`, `test:int`, `typecheck` y `lint`: PASA.

**Criterios de aceptación**
- CA5.1 `charge.executor.ts`, `charge.handler.ts` y `circuit-breaker.ts` no cambian.

### Tarea 6: `gateway`, métricas y enfriamiento de cobros con falla

**Archivos**
- Crear: `services/gateway/test/fault-cooldown.int.test.ts`
- Modificar: `services/gateway/src/{main,app.module,config}.ts`, `services/gateway/src/demo/demo-fault.reader.ts`, `services/gateway/src/reservations/reservations.controller.ts`, `services/gateway/test/{config,events}.test.ts`, `scripts/{smoke-f4,smoke-f6}.mjs`, `apps/web/e2e/demo.e2e.ts`

**Interfaces**
- Consume: T1.
- Produce: `DemoFaultReader.claimCharge(userId: string, reservationId: string): Promise<number | undefined>`, los segundos que faltan, o `undefined` si puede pagar. Clave Redis `demo:fault-charge:<userId>` = `reservationId`, escrita con `SET … NX EX`.

- [ ] Escribir `fault-cooldown.int.test.ts` y verlo fallar: con falla activa, el pago de la reserva 1 da 202; repetirlo, con la misma clave de idempotencia u otra, llega a `reservas`; el de la reserva 2 da 429 `rate_limited` con `Retry-After` y no llega a `reservas`; tras quitar la falla, la reserva 2 da 202; otro usuario no se ve afectado; con Redis caído, el pago pasa; con el valor 0 no hay límite.
- [ ] Implementar: `pay` llama a `claimCharge` solo si la falla leída no es `none`. `ignoreRoutes: ['/demo/stream']`. En `events.test.ts`, agregar que `GET /metrics` da 404.
- [ ] Adaptar lo que paga dos veces con falla y el mismo usuario: en los smokes, `pay()` espera `Retry-After` y reintenta una vez; en `demo.e2e.ts`, borrar la clave de Redis entre pruebas.
- [ ] `pnpm --filter @ticketera/gateway test`, `test:int`, `typecheck` y `lint`; con la pila arriba y los lotes 0 y 1 integrados, `pnpm smoke:f4` y `pnpm smoke:f6`: PASA.

**Criterios de aceptación**
- CA6.1 Sin cambios en `packages/contracts` ni en los componentes de `web`.
- CA6.2 `demo.e2e.ts` compila; su ejecución depende de la pregunta 4.

**Verificación del lote 1 completo:** `pnpm build && pnpm typecheck && pnpm lint && pnpm test`; `test:int` de los tres servicios; `pnpm smoke:f3` a `pnpm smoke:f6`. T4 y T5 se integran juntas: sin la cola de T5, RabbitMQ descarta los cobros que T4 manda con la clave nueva.

## Lote 2

### Tarea 7: métricas de `eventos`, `entradas-avisos` y `pasarela-simulada`

**Archivos**
- Crear: `services/{eventos,entradas-avisos,pasarela-simulada}/test/metrics.int.test.ts`
- Modificar: `services/{eventos,entradas-avisos,pasarela-simulada}/src/{main,app.module,config}.ts`, `services/entradas-avisos/src/messaging/messaging.module.ts`, `services/{eventos,entradas-avisos,pasarela-simulada}/test/config.test.ts`

- [ ] Escribir una prueba por servicio y verla fallar: tras un pedido real aparece `http_request_duration_seconds_count` con su ruta. En `entradas-avisos`, además, un mensaje procesado y su duplicado. En la pasarela, un cobro `slow` cortado por el cliente cuenta como `aborted`.
- [ ] Implementar como indica el lote 1 y correr `test`, `test:int`, `typecheck` y `lint` de los tres paquetes: PASA.

**Criterios de aceptación**
- CA7.1 La pasarela sigue sin depender de RabbitMQ para arrancar ni para cobrar.

### Tarea 8: vida máxima y topes de los streams (`gateway`, N2)

**Archivos**
- Modificar: `services/gateway/src/demo/{demo-hub,demo-traces.runtime,demo.controller}.ts`, `services/gateway/src/config.ts`, `services/gateway/test/{demo-hub,config}.test.ts`, `services/gateway/test/demo-stream.int.test.ts`

**Interfaces**
- Consume: las variables de T3 y `clientIp(request, TRUST_PROXY)`.
- Produce: `DemoHub.subscribe({ userId, ip }, send)`; `new DemoHub({ …, maxStreams, maxStreamsPerIp })`.

- [ ] Escribir los casos y verlos fallar: el stream número `maxStreamsPerIp + 1` de una IP, con usuarios distintos, da 429 `demo_stream_limit`; el tope global da 503 `demo_unavailable`; cerrar un stream libera los tres cupos; al cumplir la edad máxima el servidor lo cierra y una reconexión con sesión válida recupera las trazas; con la sesión vencida, la reconexión da 401; el tope de 3 por usuario no cambia.
- [ ] Implementar. A la edad se le resta un azar de hasta 10 %, para que no reconecten todos juntos.
- [ ] `pnpm --filter @ticketera/gateway test`, `test:int`, `typecheck` y `lint`: PASA.

**Criterios de aceptación**
- CA8.1 Un rechazo por cualquier tope conserva su código HTTP, sin una respuesta 200 cortada.

### Tarea 9: escenario k6 "se abrió la venta" e informe

**Archivos**
- Crear: `load/k6/sale.js`, `scripts/load-sale.mjs`, `scripts/lib/load-stack.mjs`
- Modificar: `scripts/load-hold.mjs` (usa `load-stack.mjs`, sin cambiar lo que hace)

**Interfaces**
- `load-stack.mjs` recibe lo que hoy está en `load-hold.mjs`: compose, recrear y restaurar `gateway`, correr k6, revisar los `HOLD_OK` e invariante. Su revisión acepta de 1 a 6 asientos de cualquier fila.
- `pnpm load:sale [--users 100,300,500] [--runs 3]` escribe `load/k6/out/sale-<fecha>.md` y `.json` (carpeta ya ignorada por git).

**Escenario** (evento "Festival Rock del Sur", 112 asientos)
1. `setup()` inicia las sesiones, fuera de la medición.
2. Todos los usuarios parten juntos, una iteración cada uno: leen los asientos, eligen al azar de 1 a 4 libres e intentan retenerlos.
3. Con 409 `seats_unavailable`, vuelven a leer y lo intentan de nuevo, hasta 5 intentos. Terminan con un 201, sin asientos libres o al agotar los intentos.

- [ ] Extraer `load-stack.mjs`; `pnpm load:hold` termina en `INVARIANTE OK`, igual que antes.
- [ ] Escribir `sale.js` y `load-sale.mjs`. Antes de medir, exige los 112 asientos libres. Entre corridas libera con el modo `release` de `hold.js`. Restaura `gateway` siempre, también si falla.
- [ ] El informe trae, por nivel, mediana y rango de: 201, 409, 5xx, asientos vendidos, p95 y p99 de `POST /reservations`, y duración hasta agotar. Además: fecha, commit, CPU, hilos, RAM, sistema, versiones de Docker, k6 y Node, límites subidos con su valor, resultado de la invariante, y la nota de que k6 corre en la misma máquina que los servicios.
- [ ] `pnpm load:sale --users 100 --runs 1` con la pila arriba: termina en `INVARIANTE OK` y crea ambos archivos.

**Criterios de aceptación**
- CA9.1 Falla con código 1 si un asiento aparece en dos 201, si `invariant.sql` devuelve filas o si hay una respuesta distinta de 201, 409 o 5xx. Los 5xx no la hacen fallar: quedan en el informe.
- CA9.2 Al terminar no quedan retenciones de usuarios de carga y `gateway` recupera sus límites.

## Lote 3

Las dos tareas usan la pila: el código va en paralelo y las verificaciones, por turnos.

### Tarea 10: Uptime Kuma configurado por script

**Archivos**
- Crear: `infra/uptime-kuma/setup.cjs`, `infra/uptime-kuma/monitors.json`, `scripts/kuma-setup.mjs`, `scripts/smoke-kuma.mjs`

**Interfaces**
- `monitors.json`: `gateway`, `eventos`, `reservas`, `pagos` y `entradas-avisos` a su `/health/ready` por la red interna; `pasarela-simulada` a `/health/live`; `web` a `/login`. Intervalo de 20 s y ningún reintento.
- `kuma-setup.mjs` levanta el perfil `ops`, espera a que esté sano y ejecuta `setup.cjs` dentro del contenedor.
- `setup.cjs` usa los eventos `setup`, `login`, `getMonitorList` y `add` del servidor de Kuma. Es API interna, sin garantía entre versiones: por eso la imagen va fijada con su versión exacta.

- [ ] Escribir los scripts. Repetir `kuma:setup` no duplica monitores ni cambia la cuenta.
- [ ] `smoke-kuma.mjs` lee el estado en `/metrics` de Kuma (`monitor_status`, autenticación básica): todos en 1; `docker compose stop eventos` → `eventos` en 0 en 60 s o menos y los demás en 1; `start` → vuelve a 1. Siempre vuelve a arrancar `eventos`.
- [ ] `pnpm kuma:setup` dos veces y `pnpm smoke:kuma`: termina en `SMOKE KUMA OK`.

**Criterios de aceptación**
- CA10.1 Los monitores se crean sin pasos manuales, y ninguna salida muestra `KUMA_PASSWORD`.
- CA10.2 Con 2 réplicas, el monitor de `pagos` ve la que responda el DNS: vigila el servicio, no cada réplica. Un comentario en `kuma-setup.mjs` lo dice; por réplica está la consola.

### Tarea 11: `pnpm smoke:f7`

**Archivos**
- Crear: `scripts/smoke-f7.mjs`

- [ ] Escribir los pasos, y al final (también si falla) volver a `--scale pagos=1`:
  1. `up -d --scale pagos=2 --wait`: la consola (SSE) muestra dos filas de `pagos`, con `instanceId` distinto y su circuito cada una.
  2. Los 6 servicios responden `/metrics` en 9464 con sus métricas; `:4000/metrics` y `:3000/api/metrics` dan 404.
  3. 12 compras de 5 compradores, lo más juntas posible: todas `CONFIRMED`, y `ticketera_messages_total{type="payments.charge",outcome="processed"}` crece en **ambas** réplicas (`docker compose exec --index`). Imprime el reparto.
  4. "Hacer fallar pagos" y un pago: el circuito de una réplica queda `open` y el de la otra `closed`, en la consola y en `/metrics`.
  5. Con el circuito cerrado, detener una réplica durante un cobro "Lentitud": la otra lo termina, la reserva queda en un estado final y la pasarela registra un solo cobro aprobado para ella.
  6. Con 1 réplica: compra normal con 3 lentas delante, 5 veces. Imprime mediana y máximo; falla si alguna pasa de 10 s (antes, 26 a 27 s).
  7. Abuso de N1: durante 2 min, un invitado repite retener, pagar con falla y "Vencer reserva ya", primero con "Lentitud" y luego con "Hacer fallar pagos", mientras otro compra cada 10 s. Imprime cuántas compras normales se aprobaron, su espera máxima, cuántas recibieron `circuit_open` y qué parte del tiempo estuvo abierto el circuito. Con "Lentitud", todas deben aprobarse; con "Hacer fallar pagos" solo se mide.
  8. `invariant.sql` sin filas.
- [ ] `pnpm smoke:f7`: termina en `SMOKE F7 OK`.

**Criterios de aceptación**
- CA11.1 Dos corridas seguidas pasan sin limpiar la base; espera los límites de invitados como `smoke:f6`.

## Lote 4

### Tarea 12: medición final (la hace la sesión, no un implementador)

**Archivos**
- Crear: `docs/mediciones/<fecha>-se-abrio-la-venta.md`
- Modificar: spec (§5.3, §6.1, §9 y §10: decisiones 1, 5, 6, 8 y 10), `AGENTS.md` (comandos), hoja de ruta y estado

- [ ] Con la rama integrada, sin otras pruebas ni builds en marcha y el equipo enchufado: pila limpia con proyecto propio y `pnpm load:sale`.
- [ ] En esa misma base, dentro de una transacción con `ROLLBACK`: `EXPLAIN (ANALYZE, BUFFERS)` de la consulta de `DemoExpirySweeper` con 448 reservas `CONFIRMED` y 50 000 `DEMO_EXPIRED`. Si supera 50 ms, se abre un encargo con un índice parcial. Anotar también el tamaño de `outbox` y `processed_messages`.
- [ ] Copiar al documento el informe generado, el reparto y los números de los pasos 3, 6 y 7 de `smoke:f7`. Cada cifra debe estar en una salida guardada.

**Criterios de aceptación**
- CA12.1 El informe tiene fecha y hardware, y la invariante sin filas en las 9 corridas.

## Cómo se comprueba F7 completa

| Criterio "Terminada cuando" (hoja de ruta) | Prueba |
| --- | --- |
| Informe de k6 con fecha y hardware | T12, generado por `pnpm load:sale` |
| Ningún asiento en dos reservas | `invariant.sql` y revisión de los 201 en cada corrida |
| Uptime Kuma marca caído un servicio detenido | `pnpm smoke:kuma` |
| Con 2 réplicas, los cobros se reparten | `pnpm smoke:f7`, paso 3 |
| La consola muestra el circuito de cada una | `pnpm smoke:f7`, pasos 1 y 4; `BreakerBadge` y su captura ya existen (F6) |

**Verificación final:** `pnpm build && pnpm typecheck && pnpm lint && pnpm test`; todos los `test:int`, de a un paquete; `pnpm smoke:f2` a `pnpm smoke:f7` y `pnpm smoke:kuma`; `pnpm test:e2e` si hay navegadores.

## Preguntas abiertas

**Aprobadas las 5 (2026-12-27)** según la recomendación; la rama de estabilidad ya está en `main`.

1. **¿Uptime Kuma local en compose (perfil `ops`) para F7, y el de Oracle para la URL pública en F9?** Recomendación: sí. Usar ya el de Oracle exigiría exponer el equipo local.
2. **¿N1 con las dos partes: enfriamiento de 30 s por comprador y cola aparte para cobros con falla?** Recomendación: sí. Solo la primera deja el abuso con varios invitados; solo la segunda deja que uno llene la cola de demo. Si se rechaza la cola, salen de T2, T3, T4 y T5 sus partes, y el paso 6 de T11 solo mide.
3. **¿N2 (T8) en F7?** Recomendación: sí; es solo `gateway` y deja F9 para el despliegue.
4. **¿Autorizar las descargas?** `grafana/k6:0.57.0` (unos 35 MB comprimida), `louislam/uptime-kuma:2.5.13-slim` (unos 186 MB comprimida), `prom-client` 15.1.3 con sus transitivas, y Chromium de Playwright. Recomendación: las tres primeras son necesarias; Chromium es opcional, pero sin él `demo.e2e.ts` queda cambiado y sin ejecutar.
5. **¿Integrar antes la rama `fix/estabilidad-pruebas-carga` (`ef87fd1`)?** Recomendación: sí. Solo cambia pruebas y paralelismo, y toca `package.json` y paquetes de este plan.

## Lotes

| Lote | Tareas | Archivos que tocan | Pruebas existentes que cambia | Depende de |
| --- | --- | --- | --- | --- |
| 0 | T1 métricas comunes · T2 mensajería · T3 contrato, compose y comandos | T1: `packages/observability/src/{metrics,metrics-server,index}.ts`, `packages/observability/test/metrics.test.ts`, `packages/observability/package.json`, `pnpm-lock.yaml` · T2: `packages/messaging/src/{consumer,runtime,outbox,telemetry,index}.ts`, `packages/messaging/test/{consumer,telemetry,outbox.int}.test.ts` · T3: `packages/contracts/src/messages.ts`, `packages/contracts/test/messages.test.ts`, `compose.yaml`, `.env.example`, `package.json` (solo `scripts`) | `packages/messaging/test/{consumer,telemetry,outbox.int}.test.ts`, `packages/contracts/test/messages.test.ts` | E95 decidido |
| 1 | T4 `reservas` · T5 `pagos` · T6 `gateway` y enfriamiento | T4: `services/reservas/src/{main,app.module,config}.ts`, `services/reservas/src/payments/messaging.module.ts`, `services/reservas/src/reservations/reservations.service.ts`, `services/reservas/test/{metrics.int,config,pay.int}.test.ts` · T5: `services/pagos/src/{main,app.module,config,telemetry}.ts`, `services/pagos/test/{metrics.int,demo-lane.int,config}.test.ts` · T6: `services/gateway/src/{main,app.module,config}.ts`, `services/gateway/src/demo/demo-fault.reader.ts`, `services/gateway/src/reservations/reservations.controller.ts`, `services/gateway/test/{fault-cooldown.int,config,events}.test.ts`, `scripts/{smoke-f4,smoke-f6}.mjs`, `apps/web/e2e/demo.e2e.ts` | `services/reservas/test/{config,pay.int}.test.ts`, `services/pagos/test/config.test.ts`, `services/gateway/test/{config,events}.test.ts`, `apps/web/e2e/demo.e2e.ts` | Lote 0 |
| 2 | T7 métricas de los otros tres · T8 topes de streams · T9 k6 e informe | T7: `services/{eventos,entradas-avisos,pasarela-simulada}/src/{main,app.module,config}.ts`, `services/entradas-avisos/src/messaging/messaging.module.ts`, `services/{eventos,entradas-avisos,pasarela-simulada}/test/{metrics.int,config}.test.ts` · T8: `services/gateway/src/demo/{demo-hub,demo-traces.runtime,demo.controller}.ts`, `services/gateway/src/config.ts`, `services/gateway/test/{demo-hub,config,demo-stream.int}.test.ts` · T9: `load/k6/sale.js`, `scripts/{load-sale,load-hold}.mjs`, `scripts/lib/load-stack.mjs` | `services/{eventos,entradas-avisos,pasarela-simulada}/test/config.test.ts`, `services/gateway/test/{demo-hub,config,demo-stream.int}.test.ts` | Lote 1 |
| 3 | T10 Uptime Kuma · T11 `smoke:f7` | T10: `infra/uptime-kuma/{setup.cjs,monitors.json}`, `scripts/{kuma-setup,smoke-kuma}.mjs` · T11: `scripts/smoke-f7.mjs` | — | Lote 2 |
| 4 | T12 medición final (sesión) | `docs/mediciones/**`, `docs/superpowers/specs/2026-12-15-ticketera-mvp-design.md`, `docs/hoja-de-ruta.md`, `docs/00-inicio.md`, `AGENTS.md` | — | Lote 3 y revisión final |

## Dependencias nuevas

`prom-client`

Solo en `packages/observability`. `@ticketera/observability` ya es dependencia de los 6 servicios.
