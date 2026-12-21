# F4 · Resiliencia de pagos · plan de implementación

[Volver al inicio](../../00-inicio.md) · [Hoja de ruta](../../hoja-de-ruta.md) · [Diseño del MVP](../specs/2026-12-15-ticketera-mvp-design.md)

Estado: **Propuesto** (2026-12-21). Borrador del subagente Opus; espera la revisión y el sí del propietario, con las [preguntas abiertas](#preguntas-abiertas).

> **Cómo se ejecuta:** por encargos a Codex, un encargo por tarea (las tareas de un mismo lote no comparten archivos y van en paralelo). Codex no hace commits: los scripts registran su trabajo. Cada paso usa casillas (`- [ ]`) para el seguimiento.

**Objetivo:** que un pago sobreviva a una pasarela lenta o caída: reintentos con backoff y jitter, circuit breaker por réplica, anulación cuando el resultado es incierto, retoma de cobros en `PENDING` (reinicio, reentrega o DLQ) y reembolso, una sola vez, del pago que llega después del plazo. Antes, pagar la deuda técnica H1–H3 de F3 en `packages/messaging`.

**Arquitectura:** `packages/messaging` gana el efecto *después del commit* en los consumidores, el log de publicación en el relé, un relé que publica la tanda en paralelo con un tope de intentos, y un arranque común (`startMessaging`) que reemplaza los dos `MessagingRuntime` duplicados. `pagos` envuelve la llamada a la pasarela en un ejecutor con reintentos (1, 2 y 4 s ±20 %), circuit breaker en memoria y anulación por clave; suma el comando `payments.refund` y un reconciliador de cobros y reembolsos colgados. `pasarela-simulada` suma el modo `slow` real, la anulación y el reembolso. `reservas` aplica las dos filas de F4 de la tabla 7.2. `web` muestra "Venció; el cobro fue reembolsado".

**Stack:** el de F3. Sin dependencias nuevas: el breaker y la política de reintentos son código propio (pocas líneas, con reloj y azar inyectables para probarlos).

**Spec:** [docs/superpowers/specs/2026-12-15-ticketera-mvp-design.md](../specs/2026-12-15-ticketera-mvp-design.md) (diseño **Aprobado**; F4 no agrega brainstorming). Secciones que usa F4: §5.3, §5.4, §5.5, §6, §6.1, §6.2, §7.1 (paso 4), §7.2, §8, §11.3, §11.4, §12, §14 y las decisiones 2 y 3 del propietario de F3. Deuda técnica de F3: H1–H3 (obligatorias, decisión del propietario del 2026-12-21), H8 y H9 (opcionales).

## Decisiones de este plan

Son decisiones del constructor (spec §14) o detalles que el spec deja abiertos. Se aprueban con el plan. Las marcadas con ⚑ van al propietario como [preguntas abiertas](#preguntas-abiertas).

1. **Sin dependencias nuevas ni cambios de lockfile.** Las tareas solo pueden cambiar el campo `scripts` de un `package.json`. El breaker y los reintentos son propios porque el spec pide "4 fallas en 60 s" absolutas, y las librerías conocidas (por ejemplo `opossum`) cuentan porcentajes.
2. **H1 · Efecto después del commit, de primera clase.** `handle` (consumidor idempotente) y `finish` (dos fases) devuelven `Promise<void | AfterCommit>`, con `type AfterCommit = () => Promise<void>`. El consumidor hace commit, ack y después corre el efecto; si el efecto lanza, deja un `warn` y no reentrega (el commit ya ocurrió). Devolver `void` sigue valiendo, así un consumidor nuevo de F5 escrito contra la firma de F3 compila igual. Se retira `consumerDatabase()` (el `WeakMap` sobre `transaction`) de `reservas`.
3. **H1 · Log de publicación en el relé.** `OutboxRelay` registra `info` "Mensaje publicado" con `messageId`, `type`, `correlationId` y, si el payload trae un `reservationId` de texto, también ese campo. Vale para los dos servicios (`pagos` gana el log que hoy no tiene). Se retira el `Proxy` `relayConnection()` de `reservas`. Sin *hook* configurable (YAGNI); la métrica es de F7.
4. **H2 · Arranque común.** `packages/messaging` exporta `startMessaging(options): Promise<MessagingHandle>` (consumidores + relé + cierre ordenado: consumidores, relé y conexión). Cada servicio conserva un proveedor Nest de unas 15 líneas que lo llama en `onApplicationBootstrap` y cierra en `onModuleDestroy`. El paquete no depende de Nest.
5. **⚑ H3 · Relé: opciones (a) y (c), sin (b) como cambio de esquema.** La tanda se publica **en paralelo** y se esperan todos los confirms juntos (`Promise.allSettled`), así la transacción que sostiene los `FOR UPDATE SKIP LOCKED` dura como mucho un `publishTimeout` (5 s) y no N × 5 s; las filas confirmadas se marcan con un solo `UPDATE … WHERE id IN (…)`. Una vuelta sin conexión **no** suma intentos (un solo `warn` y nada más), y una fila cuyo publish falla **con** conexión suma `attempts`; al llegar a `OUTBOX_MAX_ATTEMPTS` (10) se aparta: el relé deja de elegirla (`attempts < max`) y registra `error` "Mensaje del outbox apartado" con `messageId` y `type`. No se borra; se recupera con `update outbox set attempts = 0 where id = …`. Lo que acorta la transacción es el paralelismo; un arrendamiento con columna nueva (`locked_until`, la opción b) obligaría a migrar `outbox` en los dos servicios y no aporta más en la demo. Tanda de **100**, como dice §6.1 (hoy el código usa 50).
6. **⚑ Clasificación de F4 (reemplaza la de F3, §7.1 ampliación F3, paso 3).** Cuatro resultados: `approved` (2xx válido); `declined` (4xx: la pasarela no cobró esa clave y reintentar no cambia nada); `failed` (5xx, `ECONNREFUSED` y `UND_ERR_CONNECT_TIMEOUT`: seguro que no cobró, pero vale reintentar); `uncertain` (timeout después de enviar, `ETIMEDOUT`, `ECONNRESET`, `UND_ERR_SOCKET`, 2xx ilegible u otro error de red). Se reintenta `failed` e `uncertain`. El 5xx deja de ser rechazo inmediato porque §6.1 dice que en "Hacer fallar pagos" *todos los intentos* reciben 503 y §6 que el circuito se abre con 4 fallas. **H8 entra en F4** dentro de este cambio: `UND_ERR_CONNECT_TIMEOUT` pasa a `failed` (el pedido no salió).
7. **Motivo del rechazo final** (`payment.rejected.reason`): `circuit_open` si el breaker cortó el ciclo; `timeout` si hubo al menos un intento `uncertain` (y entonces se anula antes de publicar); `gateway_error` si todos fueron `failed` o uno fue `declined` (no hace falta anular: ninguna llamada cobró).
8. **⚑ Circuit breaker.** Uno por proceso de `pagos`, en memoria, compartido por todos los compradores (§6.2). Cerrado: cuenta `failed` e `uncertain`; con 4 dentro de 60 s se abre; **un `approved` o `declined` en cerrado borra la cuenta** (así dos compras seguidas con "Lentitud", que fallan 2 veces cada una y aprueban, no abren el circuito, y "Hacer fallar pagos" lo abre en su cuarto 503). Abierto: rechaza sin llamar durante 15 s. Semiabierto: deja pasar **una** prueba; las demás reciben `circuit_open` mientras esa prueba no termina; si aprueba (o `declined`) se cierra, si falla se abre otros 15 s. Anular y reembolsar **no** pasan por el breaker ni le suman fallas (§6.2: siempre funcionan). Los cambios de estado dejan `warn` "Circuito abierto" e `info` "Circuito semiabierto" / "Circuito cerrado" (la consola de F6 los usará).
9. **Reintentos en proceso, dentro de `begin`.** 4 intentos como máximo (3 reintentos), esperas base 1, 2 y 4 s con jitter ±20 % (`base × (0,8 + 0,4 × random())`), timeout de 2 s por intento. `begin` consulta el breaker antes de cada intento. Cada intento suma `attempts` y guarda `last_error` (y `updated_at`) en `charges`, fuera de transacción, como F3. `CHARGE_RETRY_BASE_DELAY_MS` (1000) escala las tres esperas para que las pruebas corran rápido; el resto de los valores de §6.1 quedan como constantes salvo los del breaker, configurables solo para pruebas.
10. **Anulación con marca previa.** Antes de llamar a `POST /charges/{key}/void`, `pagos` marca `void_requested_at` en el cobro (solo si sigue `PENDING`). Desde ahí, **ningún** camino puede terminar ese cobro como `APPROVED`: `finish` convierte un `approved` que llega con la marca en `rejected` + `timeout` (con `warn` "Aprobación descartada: el cobro ya se anuló"), y un `begin` que encuentra la marca solo reintenta la anulación. La pasarela guarda la clave anulada como lápida: un cobro posterior con esa clave recibe 409 (`declined`). Si la anulación falla tras sus 4 intentos, el cobro queda `PENDING` con la marca y `begin` devuelve `{ retry }`; la siguiente entrega, o el reconciliador (decisión 12), la retoma. Una anulación lograda pone `voided_at`.
11. **⚑ `charges` no suma estados.** Un cobro anulado es `REJECTED` con `rejection_reason` (`timeout` o `circuit_open`) y `voided_at`. `void_requested_at` y `voided_at` (ambos `timestamptz` nulos) cubren lo que §8 deja abierto ("F4 suma los que necesite la anulación"). El CHECK de estados no cambia.
12. **Reconciliador de colgados (cierra el riesgo de la decisión 2 de F3: cobro `PENDING` cuyo mensaje terminó en la DLQ).** `PendingReconciler` en `pagos`, cada `PENDING_RECONCILE_INTERVAL_MS` (30 s): elige cobros `PENDING` con `updated_at < now() - PENDING_STALE_AFTER_MS` (60 s, más que el peor ciclo de `begin`, unos 17 s más la anulación) y los reclama uno a uno con un `UPDATE … SET void_requested_at = coalesce(void_requested_at, now()), updated_at = now() WHERE id = $1 AND status = 'PENDING' AND updated_at < …` sobre una selección `FOR UPDATE SKIP LOCKED` (dos réplicas no reclaman el mismo). Fuera de transacción anula; en una transacción termina el cobro como `REJECTED` + `timeout` + `voided_at` y escribe `payment.rejected` al outbox (causación = `correlationId`, porque el mensaje original no está). Si la anulación falla, la fila queda para la vuelta siguiente. El mismo reconciliador retoma reembolsos `REQUESTED` colgados (decisión 14). No lee la DLQ: la verdad está en `charges`.
13. **⚑ Pasarela sin persistencia** (resuelve el "Pendiente" de §8). Sigue en memoria. Si se reinicia: una anulación de clave desconocida deja la lápida y responde 200; un reembolso de clave desconocida responde 404, y `pagos` lo da por hecho (`DONE`, `provider_refund_id` nulo, `warn` "La pasarela no conoce el cobro; nada que devolver"), porque una pasarela simulada reiniciada no retiene dinero.
14. **Reembolso.** `reservas`, ante `payment.approved` sobre `EXPIRED` con `refund_status` nulo, pone `requested` y escribe `payments.refund` (`reservationId`). Con `requested` o `done` ya puestos es "cualquier otra combinación" (sin efecto): un aprobado repetido no pide otro reembolso. `pagos` consume `payments.refund` en la misma cola `pagos.commands` (§5.3) con el mismo consumidor de dos fases, que despacha por `type`: busca el cobro por `reservation_id`; si es `APPROVED`, crea (o lee) la fila de `refunds` (única por `charge_id`), llama `POST /charges/{chargeId}/refund` con los reintentos de la decisión 9 y sin cabecera de falla, y en la transacción 2 pasa el reembolso a `DONE` y escribe `payment.refunded` (`reservationId`, `refundId`). Si el reembolso ya está `DONE`, repite `payment.refunded` (como el cobro repite su resultado). Cobro `PENDING` → `{ retry }`; cobro `REJECTED` o inexistente → `warn` y fin sin evento.
15. **Modo `slow` real** (`pasarela-simulada`, §6.1). La pasarela cuenta los intentos por clave. Intentos 1 y 2 de una clave con `slow`: esperan `SLOW_ATTEMPT_DELAY_MS` (3000); intento 3 en adelante: `SLOW_APPROVE_DELAY_MS` (1500) y aprueba. En cualquier intento lento, si el cliente cortó la conexión antes de terminar la espera (evento `close` de la respuesta sin haber respondido), **no cobra** y registra `warn` "Cobro descartado: el cliente cortó". Una clave ya aprobada responde enseguida, con cualquier modo.
16. **Reserva en la API:** `refundStatus` (`requested`, `done` o `null`) entra en `ReservationSchema` como `nullable().default(null)`, igual que los campos de F3 (decisión 3 de F3). La tarea 1 hace que `reservas` lo mande ya (la columna existe desde la migración 0002) y suma `refundStatus: null` a los fixtures tipados, para no repetir la corrección 1 de F3.
17. **⚑ Pantalla "Pago" con pago tardío.** El sondeo no se detiene en `EXPIRED` + `payment_expired` mientras `refundStatus` no sea `done`, durante `LATE_PAYMENT_WATCH_MS` (60 s) desde que la página vio el vencimiento, porque el pago tardío llega después. Con `refundStatus = requested` se muestra la variante en curso, y con `done` la final. Textos propuestos en la [pregunta 4](#preguntas-abiertas). El "paso actual" de Procesando sigue **Pendiente** para F6 (lo dan las trazas; `reservas` no conoce los intentos).
18. **Sin cambios en `gateway`.** `refundStatus` pasa con el contrato; `POST /demo/faults` y los botones "Lentitud", "Hacer fallar pagos" y "Vencer reserva ya" son de F6. Las pruebas de F4 escriben `demo:fault:{userId}` en Redis o ponen `demoFault` en el comando, como F3 (decisión 4 del propietario de F3).
19. **Comando nuevo `pnpm smoke:f4`** (`scripts/smoke-f4.mjs`), como `smoke:f3`: "Lentitud" aprobada, "Hacer fallar pagos" que abre el circuito para otro comprador, pago tardío reembolsado y reinicio de `pagos` a mitad de un cobro.

## Restricciones globales

- Las de F3 siguen todas (TypeScript estricto, `READ COMMITTED`, orden de bloqueo reserva → asientos, outbox solo con la transacción abierta, ack después del commit, logs sin payload con correo, `pagos` y la pasarela sin puertos en el host).
- La llamada a la pasarela (cobro, anulación, reembolso) **nunca** dentro de una transacción de base de datos.
- La clave ante la pasarela es siempre el `chargeId`, en el cobro, la anulación y el reembolso.
- Las fallas de demo solo afectan a `POST /charges`; anular y reembolsar ignoran `x-demo-fault` y el breaker (§6.2).
- Valores de §6.1 exactos: timeout 2 s; 4 intentos con esperas 1, 2 y 4 s ±20 %; breaker 4 fallas en 60 s, abierto 15 s, semiabierto con 1 prueba; `slow` 3 s, 3 s y 1,5 s.
- La tabla 7.2 no cambia (§14). `reservas` no escribe nada fuera de las dos filas de F4 más las de F3.
- Sin trazas a `demo.traces`, heartbeat, consola ni `/metrics` (F6 y F7).
- Interfaz: sin tokens nuevos; textos aprobados por el propietario; `aria-live="polite"` en `PaymentStatus`; foco en el título al cambiar a un estado final.

## Foco de revisión

1. Ningún camino cobra dos veces ni deja dinero retenido: misma clave en cada reintento; anulación antes de publicar un rechazo incierto; un `approved` con `void_requested_at` no confirma la reserva.
2. El relé (H3): la transacción no sostiene bloqueos más de un `publishTimeout`; una vuelta sin RabbitMQ no suma intentos; una fila apartada queda con `error` y sin borrar.
3. El breaker: un solo intento en semiabierto aunque lleguen varios cobros a la vez; anular y reembolsar no lo tocan.
4. Reembolso exactamente una vez: `refunds.charge_id` único, `payments.refund` repetido o duplicado no llama dos veces a la pasarela ni crea dos filas.
5. Barrido y `payment.approved` en paralelo: si gana el barrido, hay un `payments.refund`; si gana el pago, la reserva queda `CONFIRMED` y no hay reembolso.
6. El reconciliador no le quita un cobro a un `begin` que todavía trabaja (umbral de 60 s y `updated_at` en cada intento) y dos réplicas no reclaman el mismo.
7. Cambio de firma de `packages/messaging` compatible con F5, que corre en paralelo (ver [pregunta 5](#preguntas-abiertas)).

## Estructura de archivos

```
packages/contracts/src/
  messages.ts            (modifica: payments.refund, payment.refunded)
  reservations.ts        (modifica: RefundStatus, refundStatus)
  payments.ts            (modifica: respuestas de anulación y reembolso)
packages/messaging/src/
  consumer.ts            (modifica: AfterCommit)
  relay.ts               (modifica: tanda en paralelo, tope de intentos, log de publicación)
  runtime.ts             (nuevo: startMessaging)
  index.ts
services/pasarela-simulada/src/
  charges/{charges.controller,charges.store}.ts, config.ts
services/pagos/src/
  charges/{retry-policy,circuit-breaker,classify}.ts          (políticas puras)
  charges/{charge.executor,charge.handler,charges.repository,pasarela.client}.ts
  refunds/{refund.handler,refunds.repository}.ts              (nuevo)
  reconcile/pending.reconciler.ts                             (nuevo)
  messaging.runtime.ts   (nuevo: proveedor Nest de startMessaging)
  db/migrations/0002_resilience.ts, db/{migrate,database}.ts
  app.module.ts, config.ts
services/reservas/src/
  payments/{result-rules,payment-result.handler,messaging.module}.ts
  reservations/reservations.repository.ts
apps/web/src/components/{PaymentStatus,PaymentPage}.*
apps/web/e2e/visual/payment.visual.ts
compose.yaml, .env.example, scripts/smoke-f4.mjs
```

## Lote 0

Fija los contratos y la mensajería compartida (deuda H1–H3). Dos encargos en paralelo (no comparten archivos).

### Tarea 1: contratos de F4

**Archivos**
- Modificar: `packages/contracts/src/{messages.ts,reservations.ts,payments.ts,index.ts}`, `packages/contracts/test/{messages.test.ts,reservations.test.ts,payments.test.ts}`
- Modificar: `services/reservas/src/reservations/reservations.repository.ts` (suma `refund_status as refundStatus` a las columnas que lee; decisión 16)
- Modificar pruebas (solo los fixtures de reserva suman `refundStatus: null`, sin cambiar ninguna aserción): `services/gateway/test/{hold-proxy.int.test.ts,pay-proxy.int.test.ts}`, `services/reservas/test/{hold.int.test.ts,pay.int.test.ts,release.int.test.ts}` (solo donde comparan la reserva completa), `apps/web/src/lib/reservations.test.ts`, `apps/web/src/components/{EventDetail,PaymentPage,PaymentStatus}.test.tsx`, `apps/web/e2e/visual/{event,payment}.visual.ts`

**Interfaces**
- Produce:
  - `MESSAGE_TYPES.PAYMENTS_REFUND = 'payments.refund'` y `MESSAGE_TYPES.PAYMENT_REFUNDED = 'payment.refunded'`; `PaymentsRefundPayloadSchema` `{ reservationId }`, `PaymentRefundedPayloadSchema` `{ reservationId, refundId }` (ambos `z.uuid()`); sobres `PaymentsRefundSchema`, `PaymentRefundedSchema` en `MessageSchemas`. El tipo `F3Message` conserva su nombre (cubre todos los tipos del mapa).
  - `RefundStatusSchema` (`requested`, `done`); `ReservationSchema.refundStatus` `nullable().default(null)`; tipo `RefundStatus`.
  - `payments.ts`: `GatewayVoidResponseSchema` `{ status: 'voided' }`; `GatewayRefundResponseSchema` `{ providerRefundId: z.uuid(), status: 'refunded' }`.

- [ ] Ampliar las pruebas de `contracts`: los dos sobres nuevos parsean; `refundId` no UUID o payload sin `reservationId` fallan; una reserva sin `refundStatus` parsea con `null`; `refundStatus: 'pending'` falla; las dos respuestas nuevas de la pasarela parsean y un `status` distinto falla. Correr `pnpm --filter @ticketera/contracts test`: FALLA.
- [ ] Implementar y exportar en `index.ts`. Sumar la columna en `reservations.repository.ts`.
- [ ] Sumar `refundStatus: null` a los fixtures listados.
- [ ] `pnpm --filter @ticketera/contracts test`, `pnpm typecheck`, `pnpm test`: PASAN. `pnpm --filter @ticketera/reservas test:int` y `pnpm --filter @ticketera/gateway test:int`: PASAN.

**Criterios de aceptación**
- CA1.1 Los mensajes de §5.4 que faltaban (`payments.refund`, `payment.refunded`) están en `contracts` con los nombres de esta tarea.
- CA1.2 `GET /reservations/{id}` de `reservas` trae `refundStatus` (hoy siempre `null`); nada más cambia en ejecución.
- CA1.3 `pnpm typecheck` pasa en todo el repo sin rellenos provisionales.

### Tarea 2: `packages/messaging`, deuda H1–H3

**Archivos**
- Crear: `packages/messaging/src/runtime.ts`, `packages/messaging/test/runtime.int.test.ts`
- Modificar: `packages/messaging/src/{consumer.ts,relay.ts,index.ts}`, `packages/messaging/test/{consumer.int.test.ts,relay.int.test.ts}`

**Interfaces**
- Consume: `MessageSchemas` (tarea 1 suma tipos; el consumidor valida por el mapa, sin listas propias).
- Produce:
  - `type AfterCommit = () => Promise<void>`; `handle(trx, envelope): Promise<void | AfterCommit>`; `finish(trx, envelope, result): Promise<void | AfterCommit>` (decisión 2).
  - `OutboxRelay({ db, connection, logger: Pick<Logger, 'info' | 'warn' | 'error'>, intervalMs, batchSize = 100, maxAttempts = 10 })`, con `start()`, `stop()` y `runOnce()` (decisiones 3 y 5).
  - `startMessaging({ db, connection: AmqpConnection | null, logger, relay: { enabled: boolean; intervalMs: number; batchSize?: number; maxAttempts?: number }, consumers: ConsumerSpec[] }): Promise<MessagingHandle>`; `type ConsumerSpec = { kind: 'idempotent'; queue: TopologyOptions; handle } | { kind: 'two-phase'; queue: TopologyOptions; begin; finish }`; `MessagingHandle.stop(): Promise<void>` cierra consumidores, relé y conexión, en ese orden. Con `connection: null` no arranca nada y `stop()` no falla.

- [ ] Ampliar `consumer.int.test.ts`: el `AfterCommit` que devuelve `handle` corre **después** del commit (dentro del efecto, una consulta desde otra conexión ya ve la fila escrita) y una sola vez; si el efecto lanza, hay un `warn`, el mensaje no se reentrega y la fila queda; un duplicado no corre el efecto; `handle` que devuelve `void` sigue funcionando; lo mismo para `finish` del consumidor de dos fases.
- [ ] Ampliar `relay.int.test.ts`:
  - una tanda de 3 filas con RabbitMQ sano queda publicada con **una** transacción y deja 3 `info` "Mensaje publicado" con `messageId`, `type`, `correlationId` y `reservationId`;
  - con RabbitMQ detenido, `runOnce` deja las filas sin `published_at` y **con `attempts = 0`** y un `warn` (cambia la aserción de F3 "`attempts` ≥ 1"); al reiniciarlo se publican una vez (el caso de F3 sigue);
  - un publish que falla con conexión (canal de prueba que rechaza el confirm de una fila) suma `attempts` solo a esa fila y publica las demás de la tanda;
  - una fila con `attempts = 9` que vuelve a fallar queda en 10, deja un `error` "Mensaje del outbox apartado" y la vuelta siguiente no la elige; con `attempts = 0` vuelve a salir;
  - dos relés en paralelo siguen sin publicar dos veces la misma fila.
- [ ] Escribir `runtime.int.test.ts`: `startMessaging` con un consumidor idempotente y uno de dos fases recibe mensajes en sus colas y el relé publica; `stop()` deja de consumir y cierra la conexión; con `connection: null` arranca y cierra sin error.
- [ ] Correr `pnpm --filter @ticketera/messaging test:all`: FALLA.
- [ ] Implementar. El relé publica la tanda con `Promise.allSettled` dentro de la misma transacción del `SKIP LOCKED` y marca las confirmadas con un solo `UPDATE`; antes de la tanda, si la conexión no está lista, sale con un `warn`.
- [ ] `pnpm --filter @ticketera/messaging test:all`: PASA. `pnpm typecheck` (los servicios siguen compilando con su `MessagingRuntime` de F3): PASA.

**Criterios de aceptación**
- CA2.1 H1: efecto después del commit y log de publicación disponibles en el paquete, probados.
- CA2.2 H2: `startMessaging` cubre lo que hacen los dos `MessagingRuntime` de F3.
- CA2.3 H3: la transacción del relé dura como mucho un `publishTimeout` por tanda; sin conexión no suma intentos; tope de 10 con `error`, sin borrar.
- CA2.4 La firma de F3 de `handle` sigue compilando (compatibilidad con F5).

**Verificación del lote 0 completo:** `pnpm build && pnpm typecheck && pnpm lint && pnpm test` pasan; `pnpm test:all` pasa; `pnpm smoke:f3` pasa.

## Lote 1

### Tarea 3: `reservas` y `pagos` sobre `startMessaging` (retira los parches de F3)

**Archivos**
- Crear: `services/pagos/src/messaging.runtime.ts`
- Modificar: `services/reservas/src/payments/messaging.module.ts`, `services/pagos/src/app.module.ts`, `services/reservas/src/config.ts` y `services/pagos/src/config.ts` (suman `OUTBOX_MAX_ATTEMPTS`, 10), `services/reservas/test/config.test.ts`, `services/pagos/test/config.test.ts`

**Interfaces**
- Consume: `startMessaging`, `ConsumerSpec`, `AfterCommit` (tarea 2).
- Produce: `PagosMessagingRuntime` (proveedor Nest en `messaging.runtime.ts`, recibe la lista de `ConsumerSpec` que arma `app.module.ts`); en `reservas`, el `MessagingRuntime` de `messaging.module.ts` queda como un proveedor de unas 15 líneas sobre `startMessaging`. Mismas colas, enlaces y `prefetch` que F3; tanda 100.

- [ ] Sin pruebas nuevas de comportamiento: las de F3 son la red. Sumar a `config.test.ts` de cada servicio: `OUTBOX_MAX_ATTEMPTS` por defecto 10; `0` o no entero falla.
- [ ] Reemplazar los dos `MessagingRuntime`. En `reservas`, `handle` devuelve directamente el `AfterCommit` de `PaymentResultHandler.handle`; borrar `consumerDatabase()` y `relayConnection()`.
- [ ] `pnpm --filter @ticketera/reservas test:all` y `pnpm --filter @ticketera/pagos test:all`: PASAN sin tocar otras pruebas. `rg "WeakMap|new Proxy" services/reservas/src services/pagos/src` no devuelve nada.

**Criterios de aceptación**
- CA3.1 No queda `MessagingRuntime` duplicado ni ninguno de los dos parches de `reservas`.
- CA3.2 `pagos` registra "Mensaje publicado" igual que `reservas`.
- CA3.3 Las pruebas de integración de F3 de los dos servicios pasan sin cambios.

### Tarea 4: `pasarela-simulada`, `slow` real, anulación y reembolso

**Archivos**
- Modificar: `services/pasarela-simulada/src/charges/{charges.controller.ts,charges.store.ts}`, `services/pasarela-simulada/src/config.ts`, `services/pasarela-simulada/test/{charges.int.test.ts,config.test.ts}`, `.env.example` (solo las líneas de la pasarela)

**Interfaces**
- Consume: `GatewayVoidResponseSchema`, `GatewayRefundResponseSchema` (tarea 1).
- Produce:
  - `POST /charges` (cambia): lápida → 409; `slow` según la decisión 15.
  - `POST /charges/:key/void` → 200 `{ status: 'voided' }`, idempotente; clave aprobada pasa a anulada; clave desconocida deja la lápida; ignora `x-demo-fault`. Clave no UUID → 400.
  - `POST /charges/:key/refund` → 200 `{ providerRefundId, status: 'refunded' }`, idempotente (mismo `providerRefundId`); clave desconocida → 404; anulada → 409; ignora `x-demo-fault`.
  - `ChargesStore`: `count()` (cobros que tomaron dinero: aprobados y reembolsados), `refundCount()`, `requestCount()` (pedidos a `POST /charges`, para las pruebas del breaker), `attempts(key)`.
  - Config: `SLOW_ATTEMPT_DELAY_MS` (3000), `SLOW_APPROVE_DELAY_MS` (1500), `SLOW_FAILING_ATTEMPTS` (2).

- [ ] Ampliar `charges.integration`: el caso F3 "`slow` → como `none` y un `warn`" pasa a: con `SLOW_ATTEMPT_DELAY_MS=300`, `SLOW_APPROVE_DELAY_MS=100`, un cliente que corta a los 150 ms en los intentos 1 y 2 no deja cobro (`count()` 0) y el intento 3 aprueba tras ~100 ms (`count()` 1); un intento 1 lento **sin** corte aprueba; clave aprobada con `slow` responde enseguida. Anulación: de una aprobada → 200 y un `POST /charges` posterior → 409; de una desconocida → 200 y luego `POST /charges` → 409; dos veces → mismo 200; con `x-demo-fault: fail` → 200. Reembolso: de aprobada → 200 y la segunda devuelve el mismo `providerRefundId`, `refundCount()` 1; desconocida → 404; anulada → 409; con `fail` → 200. `requestCount()` cuenta también los 503. Correr: FALLA.
- [ ] Ampliar `config.test.ts` con los tres valores por defecto y un negativo que falla.
- [ ] Implementar.
- [ ] `pnpm --filter @ticketera/pasarela-simulada test:all`: PASA.

**Criterios de aceptación**
- CA4.1 `slow` cumple §6.1: dos intentos de 3 s que no cobran si el cliente cortó y un tercero aprobado en 1,5 s.
- CA4.2 Anular y reembolsar son idempotentes por clave y funcionan con cualquier modo de falla.

### Tarea 5: `pagos`, políticas puras (reintentos, breaker y clasificación con H8)

**Archivos**
- Crear: `services/pagos/src/charges/{retry-policy.ts,circuit-breaker.ts}`, `services/pagos/test/{retry-policy.test.ts,circuit-breaker.test.ts}`
- Modificar: `services/pagos/src/charges/classify.ts`, `services/pagos/test/classify.test.ts`

**Interfaces**
- Produce:
  - `CHARGE_MAX_ATTEMPTS = 4`; `retryDelayMs(retryIndex: 0 | 1 | 2, baseMs = 1000, random: () => number = Math.random): number` (decisión 9).
  - `class CircuitBreaker({ failureThreshold = 4, windowMs = 60_000, openMs = 15_000, now = Date.now, logger })` con `tryAcquire(): boolean`, `recordSuccess(): void`, `recordFailure(): void`, `state(): 'closed' | 'open' | 'half_open'` (decisión 8).
  - `classifyGatewayResponse(result: GatewayResult): ChargeClassification`, con `ChargeClassification = { kind: 'approved'; providerChargeId } | { kind: 'declined'; lastError } | { kind: 'failed'; lastError } | { kind: 'uncertain'; lastError }` (decisión 6). `classifyAuxResponse(result, schema): { kind: 'ok'; body } | { kind: 'not_found' } | { kind: 'voided' } | { kind: 'failed'; lastError }` para anular y reembolsar (404 → `not_found`, 409 → `voided`, cualquier otro error o timeout → `failed`). `DefinitiveResult` suma `voided?: boolean` en la rama `rejected`.

- [ ] Escribir `retry-policy.test.ts`: con `random = () => 0` las esperas son 800, 1600, 3200; con `() => 1`, 1200, 2400, 4800; con `() => 0.5`, 1000, 2000, 4000; `baseMs = 10` escala a 10, 20, 40.
- [ ] Escribir `circuit-breaker.test.ts` (reloj falso): 3 fallas no abren; la cuarta dentro de 60 s abre; 4 fallas repartidas en más de 60 s no abren; un éxito en cerrado borra la cuenta; abierto rechaza durante 15 s; a los 15 s deja pasar **una** prueba y rechaza la segunda; prueba exitosa cierra; prueba fallida reabre otros 15 s; cada cambio de estado deja su línea de log.
- [ ] Cambiar `classify.test.ts`: 503 y 500 pasan de rechazo a `failed`; 400, 404 y 409 son `declined`; `ECONNREFUSED` y `UND_ERR_CONNECT_TIMEOUT` son `failed` (H8); `AbortError`, `TimeoutError`, `ETIMEDOUT`, `ECONNRESET`, `UND_ERR_SOCKET` y 2xx ilegible son `uncertain`; los casos de `classifyAuxResponse`.
- [ ] Correr `pnpm --filter @ticketera/pagos test`: FALLA. Implementar. PASA. `pnpm typecheck`: PASA (el `charge.handler.ts` de F3 se adapta solo en lo que el tipo nuevo obliga: `declined` y `failed` → rechazo `gateway_error`, como hoy).

**Criterios de aceptación**
- CA5.1 Valores de §6.1 exactos en la política y el breaker, con pruebas unitarias (§12).
- CA5.2 H8 resuelta.

**Verificación del lote 1 completo:** `pnpm test:all` pasa; `pnpm smoke:f3` pasa.

## Lote 2

### Tarea 6: `pagos`, cobro resiliente (reintentos, breaker, anulación y retoma)

**Archivos**
- Crear: `services/pagos/src/charges/charge.executor.ts`, `services/pagos/src/db/migrations/0002_resilience.ts`, `services/pagos/test/{charge-resilience.int.test.ts,migration-0002.int.test.ts}`
- Modificar: `services/pagos/src/charges/{charge.handler.ts,charges.repository.ts,pasarela.client.ts}`, `services/pagos/src/db/{migrate.ts,database.ts}`, `services/pagos/src/{app.module.ts,config.ts}`, `services/pagos/test/{charge.int.test.ts,config.test.ts}`, `.env.example` (solo las líneas de `pagos`)

**Interfaces**
- Consume: `CircuitBreaker`, `retryDelayMs`, `CHARGE_MAX_ATTEMPTS`, `classifyGatewayResponse`, `classifyAuxResponse` (tarea 5); `POST /charges/:key/void` (tarea 4); `PagosMessagingRuntime` (tarea 3).
- Produce:
  - Migración `0002_resilience`: `charges` suma `void_requested_at` y `voided_at` (decisión 11); tabla `refunds` (`id` uuid PK = `refundId`, `charge_id` uuid **único** con FK a `charges`, `status` `REQUESTED` | `DONE` con CHECK, `provider_refund_id` texto nulo, `attempts` entero 0, `last_error` nulo, `correlation_id`, `created_at`, `updated_at`). `Database` con ambas.
  - `PasarelaClient.void(chargeId, correlationId): Promise<GatewayResult>`.
  - `ChargesRepository`: `recordAttempt(chargeId, lastError: string | null)` (reemplaza `recordUncertainty`; suma `attempts`, pone `last_error` y `updated_at` mientras sea `PENDING`); `requestVoid(chargeId)`; `finish(trx, result)` aplica la decisión 10 y pone `voided_at` si `result.voided`.
  - `ChargeExecutor({ pasarela, charges, breaker, logger, retryBaseMs, sleep?, random? }).execute(charge, command): Promise<{ kind: 'final'; result: DefinitiveResult } | { kind: 'retry'; lastError: string }>` y, público, `voidAndReject(charge, reason: 'timeout' | 'circuit_open', correlationId): Promise<…mismo tipo…>` (lo usa el reconciliador de la tarea 11).
  - Proveedores: `CIRCUIT_BREAKER` (uno por proceso) y `ChargeExecutor` en `app.module.ts`. Config: `CHARGE_RETRY_BASE_DELAY_MS` (1000), `CIRCUIT_FAILURE_THRESHOLD` (4), `CIRCUIT_WINDOW_MS` (60000), `CIRCUIT_OPEN_MS` (15000).

Algoritmo de `execute` (lo que la firma y las pruebas no fijan del todo):

```
si charge.void_requested_at: return anularYRechazar('timeout')
incierto = false
para intento de 1 a CHARGE_MAX_ATTEMPTS:
  si no breaker.tryAcquire(): return incierto ? anularYRechazar('circuit_open') : rechazo('circuit_open')
  c = classifyGatewayResponse(await pasarela.charge(...))
  await charges.recordAttempt(charge.id, c.kind === 'approved' ? null : c.lastError)
  approved → breaker.recordSuccess(); return aprobado
  declined → breaker.recordSuccess(); return rechazo('gateway_error')
  failed   → breaker.recordFailure()
  uncertain→ breaker.recordFailure(); incierto = true
  si intento < CHARGE_MAX_ATTEMPTS: await sleep(retryDelayMs(intento - 1, retryBaseMs))
return incierto ? anularYRechazar('timeout') : rechazo('gateway_error')

anularYRechazar(motivo):
  await charges.requestVoid(charge.id)
  hasta 4 intentos de pasarela.void con las mismas esperas (sin breaker):
    'ok' | 'voided' → return rechazo(motivo, voided: true)
  return retry('void_failed')
```

- [ ] Escribir `migration-0002.int.test.ts`: migrar sobre una base con cobros de F3 no cambia sus filas; un segundo reembolso del mismo `charge_id` choca con `23505`; `status` de reembolso fuera de la lista falla (`23514`); `down` deja el esquema de F3.
- [ ] Escribir `charge-resilience.int.test.ts` (PostgreSQL y RabbitMQ con Testcontainers; pasarela en proceso como en F3; `CHARGE_RETRY_BASE_DELAY_MS=50`, `PASARELA_TIMEOUT_MS=200` y la pasarela con `SLOW_ATTEMPT_DELAY_MS=400`, `SLOW_APPROVE_DELAY_MS=50`):
  - **timeout y reintentos con backoff** (criterio F4): `slow` → `attempts = 3`, las esperas entre intentos medidas están en 40–60 ms y 80–120 ms, un `payment.approved`, `ChargesStore.count()` = 1;
  - **timeout seguido de aprobación tardía sin doble cobro** (criterio F4): con el proxy de F3 delante (reenvía el primer pedido, que la pasarela **cobra**, y retiene la respuesta más que el timeout), el segundo intento recibe el mismo `providerChargeId`; `count()` = 1, `attempts = 2`, un `payment.approved`;
  - **circuito que se abre y semiabierto** (criterio F4, reloj del breaker inyectado): comprador A con `fail` → 4 intentos, `payment.rejected` `gateway_error`, sin anulación, breaker `open`; comprador B con `none` → `payment.rejected` `circuit_open` y `requestCount()` sin cambio; tras adelantar 15 s, comprador C → una sola prueba, `payment.approved`, breaker `closed`;
  - incierto agotado → `void_requested_at` y `voided_at` puestos, `payment.rejected` `timeout`, y un `POST /charges` posterior con esa clave recibe 409;
  - anulación que falla (pasarela detenida después del último intento) → cobro `PENDING` con marca, mensaje reencolado; la reentrega con la pasarela de vuelta solo anula (no llama `POST /charges`) y publica `timeout`;
  - **retoma de un cobro `PENDING`** (criterio F4): con un cobro `PENDING` ya insertado y `attempts = 1` (como si `pagos` se hubiera caído a mitad), la entrega del mismo `payments.charge` lo retoma con la misma clave, `count()` = 1, un `payment.approved`; y con la app de `pagos` cerrada a mitad de un `slow` (`app.close()` durante el intento 1) y abierta de nuevo, la reentrega termina en **un** aprobado;
  - `finish` con `approved` y `void_requested_at` ya puesto termina `REJECTED` + `timeout` con un `warn`.
- [ ] Cambiar `charge.int.test.ts`: el caso `fail` ahora espera 4 intentos (`attempts = 4`) antes de `gateway_error`; el caso de timeout de F3 (incierto que reencola) pasa a "incierto agotado anula" y se mueve a la prueba nueva; el resto no cambia. Sumar a `config.test.ts` los cuatro valores nuevos.
- [ ] Correr `pnpm --filter @ticketera/pagos test:all`: FALLA.
- [ ] Implementar. `charge.handler.ts` delega en `ChargeExecutor`: `begin` → `findOrCreate`; final → `{ done }`; si no, `execute`; `final` → `{ done: result }`; `retry` → `{ retry }`. Logs con `correlationId`: "Intento de cobro" (`attempt`, resultado), "Reintento en N ms", "Cobro anulado".
- [ ] `pnpm --filter @ticketera/pagos test:all`: PASA.

**Criterios de aceptación**
- CA6.1 Los criterios de F4 de timeout con reintentos, circuito, timeout con aprobación tardía y retoma de `PENDING` tienen su prueba de integración y pasan.
- CA6.2 Un rechazo incierto siempre se anula antes de publicarse; un cobro marcado nunca termina `APPROVED`.

### Tarea 7: `reservas`, pago tardío y reembolso hecho

**Archivos**
- Crear: `services/reservas/test/late-payment.int.test.ts`
- Modificar: `services/reservas/src/payments/{result-rules.ts,payment-result.handler.ts,messaging.module.ts}`, `services/reservas/test/{result-rules.test.ts,payment-result.int.test.ts}`

**Interfaces**
- Consume: `PAYMENTS_REFUND`, `PAYMENT_REFUNDED`, `PaymentRefundedSchema` (tarea 1); `startMessaging` en `messaging.module.ts` (tarea 3).
- Produce: `decideResult({ status, refundStatus }, messageType): 'confirm' | 'cancel' | 'refund' | 'refund_done' | 'noop'` (el resultado `late_approval` de F3 desaparece). La cola `reservas.events` suma el enlace `payment.refunded`.

- [ ] Cambiar `result-rules.test.ts` a la firma nueva y sumar las filas de F4: `EXPIRED` + `payment.approved` con `refundStatus` nulo → `refund`; con `requested` o `done` → `noop`; `EXPIRED` + `payment.refunded` → `refund_done`; `payment.refunded` con cualquier otro estado → `noop`; las de F3 igual.
- [ ] Escribir `late-payment.int.test.ts`:
  - `payment.approved` sobre `EXPIRED`: la reserva sigue `EXPIRED`, `refund_status = requested`, **un** `payments.refund` en el outbox con el `correlationId` de la reserva y causación = el `messageId` del aprobado; asientos sin cambio (libres o de otro comprador);
  - un segundo `payment.approved` (otro `messageId`) no escribe otro `payments.refund`;
  - `payment.refunded` → `refund_status = done`; repetido, sin cambio;
  - **concurrencia** (criterio §7.1): barrido y `payment.approved` en paralelo sobre una reserva `PAYMENT_PENDING` vencida, 20 repeticiones: o `CONFIRMED` sin `payments.refund`, o `EXPIRED` con exactamente un `payments.refund`; nunca otra cosa; la invariante (reglas 1–4) sin filas.
- [ ] Cambiar en `payment-result.int.test.ts` el caso de F3 "pago tardío solo se registra con `error`" por "pago tardío pide el reembolso" (una línea, la prueba completa está en `late-payment.int.test.ts`).
- [ ] Correr `pnpm --filter @ticketera/reservas test:all`: FALLA. Implementar (`warn` "Pago tardío; se pide el reembolso" con `correlationId`, `reservationId`). PASA.

**Criterios de aceptación**
- CA7.1 Las dos filas de F4 de la tabla 7.2, exactas.
- CA7.2 Un pago tardío pide **un** reembolso aunque el aprobado llegue repetido.

### Tarea 8: `web`, variante "Venció; el cobro fue reembolsado"

**Archivos**
- Modificar: `apps/web/src/components/{PaymentStatus.tsx,PaymentStatus.test.tsx,PaymentPage.tsx,PaymentPage.test.tsx}`, `apps/web/e2e/visual/payment.visual.ts`
- Crear: `apps/web/e2e/visual/__screenshots__/pago-vencido-reembolsando-{375x812,1440x900}.png`, `apps/web/e2e/visual/__screenshots__/pago-vencido-reembolsado-{375x812,1440x900}.png`

**Interfaces**
- Consume: `refundStatus` (tarea 1).
- Produce: estados de `PaymentStatus` `expired_refunding` (`EXPIRED` + `payment_expired` + `requested`) y `expired_refunded` (+ `done`); `LATE_PAYMENT_WATCH_MS = 60_000` en `PaymentPage` (decisión 17).

- [ ] Ampliar `PaymentStatus.test.tsx` con las dos variantes (título, texto y botón "Volver al plano" según la [pregunta 4](#preguntas-abiertas); ícono de reloj; `aria-live="polite"`). Ampliar `PaymentPage.test.tsx` (reloj falso): `EXPIRED` + `payment_expired` con `refundStatus` nulo sigue sondeando hasta 60 s y después se detiene; si en ese lapso llega `requested`, muestra la variante y sigue; con `done` se detiene; `CONFIRMED` y `CANCELLED` se detienen enseguida como en F3. Correr `pnpm --filter @ticketera/web test`: FALLA.
- [ ] Implementar con los tokens que ya existen (`--payment-expired-fg` para el reloj).
- [ ] Sumar los dos estados a `payment.visual.ts` en 375 y 1440 px y generar las capturas nuevas con `pnpm --filter @ticketera/web test:visual --update-snapshots` solo para esos casos; las capturas de F3 no cambian.
- [ ] `pnpm --filter @ticketera/web test` y `pnpm --filter @ticketera/web test:visual`: PASAN.

**Criterios de aceptación**
- CA8.1 La variante de §11.4 ("Venció; el cobro fue reembolsado") aparece con `refundStatus = done` y sin depender solo del color.
- CA8.2 Un pago tardío que llega hasta 60 s después del vencimiento se ve sin recargar.

**Verificación del lote 2 completo:** `pnpm test:all` pasa; `pnpm --filter @ticketera/web test:visual` pasa; `pnpm smoke:f3` pasa (sus casos de `fail` ahora tardan ~7 s más por los reintentos).

## Lote 3

### Tarea 9: `pagos`, comando `payments.refund`

**Archivos**
- Crear: `services/pagos/src/refunds/{refund.handler.ts,refunds.repository.ts}`, `services/pagos/test/refund.int.test.ts`
- Modificar: `services/pagos/src/app.module.ts` (enlace `payments.refund` en `pagos.commands` y despacho por `type`), `services/pagos/src/charges/pasarela.client.ts` (`refund`), `services/pagos/src/charges/charges.repository.ts` (`findByReservation`)

**Interfaces**
- Consume: tabla `refunds` (tarea 6); `classifyAuxResponse`, `retryDelayMs` (tarea 5); `POST /charges/:key/refund` (tarea 4); `PaymentsRefundSchema`, `PaymentRefundedSchema` (tarea 1).
- Produce: `RefundsRepository.findOrCreate(charge): Promise<RefundRow>` (`INSERT … ON CONFLICT (charge_id) DO NOTHING` y lectura), `recordAttempt(refundId, lastError)`, `finish(trx, refundId, providerRefundId | null)`; `RefundHandler.begin(envelope)` / `finish(trx, envelope, result)` (decisión 14); `PasarelaClient.refund(chargeId, correlationId)`. El consumidor de dos fases de `app.module.ts` despacha `payments.charge` a `ChargeHandler` y `payments.refund` a `RefundHandler`.

- [ ] Escribir `refund.int.test.ts` (**pago tardío reembolsado exactamente una vez**, criterio F4):
  - cobro `APPROVED` + `payments.refund` → fila `refunds` `DONE`, `refundCount()` = 1 en la pasarela, un `payment.refunded` con `reservationId` y `refundId`;
  - el mismo mensaje reentregado y un segundo `payments.refund` con otro `messageId` → sigue **una** fila y `refundCount()` = 1; el segundo repite `payment.refunded` con el mismo `refundId`;
  - con `demoFault = fail` en el cobro original y el circuito abierto, el reembolso igual se hace (no pasa por el breaker);
  - pasarela que responde 503 dos veces y luego 200 → `attempts = 3`, `DONE`;
  - pasarela reiniciada (clave desconocida, 404) → `DONE` con `provider_refund_id` nulo y un `warn` (decisión 13);
  - cobro `PENDING` → reencola; cobro `REJECTED` o inexistente → `warn`, sin fila y sin evento.
- [ ] Correr `pnpm --filter @ticketera/pagos test:all`: FALLA. Implementar. PASA.

**Criterios de aceptación**
- CA9.1 Nunca hay dos reembolsos del mismo cobro (§7.2), ni en la base ni en la pasarela.
- CA9.2 Los reembolsos funcionan con cualquier modo de falla y con el circuito abierto.

### Tarea 10: compose, `.env.example` y `pnpm smoke:f4`

**Archivos**
- Crear: `scripts/smoke-f4.mjs`
- Modificar: `package.json` (solo `scripts`: `smoke:f4`), `compose.yaml` (solo variables de `pagos` y `pasarela-simulada`, si alguna no tiene valor por defecto)

**Interfaces**
- Consume: la pila de compose con las imágenes de los lotes 0–3.
- Produce: `pnpm smoke:f4` (decisión 19).

- [ ] Escribir `smoke-f4.mjs` con la forma de `smoke-f3.mjs` (mismos ayudantes de login, retención y sondeo), con estos casos:
  - "Lentitud": `slow` en Redis → `CONFIRMED` entre 6 y 15 s; en `pagos_db`, `attempts = 3`;
  - circuito: comprador A con `fail` → `CANCELLED` + `gateway_error`; enseguida el comprador B sin falla → `CANCELLED` + `circuit_open`; tras 16 s, el comprador C → `CONFIRMED`;
  - pago tardío: `slow`, pagar y, apenas pasa a `PAYMENT_PENDING`, `update reservations set expires_at = now()` en `reservas_db` (`docker compose exec`); termina `EXPIRED` + `payment_expired` + `refundStatus = done` y en `pagos_db` hay una fila en `refunds` para ese cobro;
  - reinicio: `slow`, pagar y `docker compose restart pagos` durante el intento 1 → `CONFIRMED` y **un** cobro en `pagos_db`;
  - al final, `load/k6/invariant.sql` sobre `reservas_db` sin filas.
- [ ] `docker compose up -d --build && pnpm smoke:f4`: PASA. `pnpm smoke:f3`: PASA.

**Criterios de aceptación**
- CA10.1 Los cuatro escenarios de demostración de F4 de §6 se reproducen con la pila real.

**Verificación del lote 3 completo:** `pnpm test:all`, `pnpm smoke:f3` y `pnpm smoke:f4` pasan.

## Lote 4

### Tarea 11: `pagos`, reconciliador de cobros y reembolsos colgados

**Archivos**
- Crear: `services/pagos/src/reconcile/pending.reconciler.ts`, `services/pagos/test/reconcile.int.test.ts`
- Modificar: `services/pagos/src/app.module.ts` (proveedor y ciclo de vida), `services/pagos/src/config.ts`, `services/pagos/test/config.test.ts`, `services/pagos/src/charges/charges.repository.ts` (`claimStale`), `services/pagos/src/refunds/refunds.repository.ts` (`findStale`), `.env.example` (líneas del reconciliador)

**Interfaces**
- Consume: `ChargeExecutor.voidAndReject` (tarea 6), `RefundHandler` (tarea 9).
- Produce: `PendingReconciler({ ... , intervalMs, staleAfterMs })` con `start()`, `stop()` y `runOnce()`; `ChargesRepository.claimStale(staleAfterMs, limit): Promise<ChargeRow[]>` (decisión 12). Config: `PENDING_RECONCILE_INTERVAL_MS` (30000), `PENDING_STALE_AFTER_MS` (60000), `PENDING_RECONCILE_ENABLED` (`true`; `false` en las pruebas que no lo usan).

- [ ] Escribir `reconcile.int.test.ts` (`PENDING_STALE_AFTER_MS=500`):
  - **cobro `PENDING` cuyo mensaje está en la DLQ** (criterio F4, retoma): cobro con `updated_at` viejo y su `payments.charge` en `pagos.dlq` → `runOnce` lo anula en la pasarela, lo deja `REJECTED` + `timeout` + `voided_at` y publica **un** `payment.rejected`; un segundo `runOnce` no hace nada;
  - un cobro `PENDING` reciente (un `begin` en curso) no se toca;
  - dos reconciliadores en paralelo sobre el mismo cobro: una sola anulación y un solo evento;
  - anulación que falla → el cobro sigue `PENDING` con la marca y la vuelta siguiente lo termina;
  - el mismo `payments.charge` reentregado después de la reconciliación repite `payment.rejected` (`timeout`) sin llamar `POST /charges`;
  - reembolso `REQUESTED` viejo → `runOnce` lo termina `DONE` y publica `payment.refunded`.
- [ ] Sumar a `config.test.ts` los tres valores nuevos.
- [ ] Correr `pnpm --filter @ticketera/pagos test:all`: FALLA. Implementar. PASA.

**Criterios de aceptación**
- CA11.1 Ningún cobro queda `PENDING` para siempre: a más tardar `PENDING_STALE_AFTER_MS` + `PENDING_RECONCILE_INTERVAL_MS` después de su último intento queda resuelto y anulado.
- CA11.2 El reconciliador no compite con un `begin` vivo ni consigo mismo en dos réplicas.

**Verificación del lote 4 completo:** `pnpm build && pnpm typecheck && pnpm lint && pnpm test:all` pasan; `pnpm --filter @ticketera/web test:visual` pasa; `pnpm smoke:f2`, `pnpm smoke:f3` y `pnpm smoke:f4` pasan; `pnpm test:e2e` pasa (los E2E de F3 sin cambios).

## Cómo se comprueba F4 completa

| Criterio "Terminada cuando" (hoja de ruta) | Prueba |
| --- | --- |
| Timeout y reintentos con backoff | `pagos/test/charge-resilience.int.test.ts` (`slow`); `pagos/test/retry-policy.test.ts`; `pnpm smoke:f4` |
| El circuito se abre y pasa a semiabierto | `pagos/test/charge-resilience.int.test.ts` (A, B, C); `pagos/test/circuit-breaker.test.ts`; `pnpm smoke:f4` |
| Timeout seguido de aprobación tardía sin doble cobro | `pagos/test/charge-resilience.int.test.ts` (proxy); `pasarela-simulada/test/charges.int.test.ts` |
| Retoma de un cobro `PENDING` (reinicio o reentrega) | `pagos/test/charge-resilience.int.test.ts` (retoma y cierre de la app); `pagos/test/reconcile.int.test.ts` (DLQ); `pnpm smoke:f4` (reinicio) |
| Pago tardío reembolsado exactamente una vez | `reservas/test/late-payment.int.test.ts`; `pagos/test/refund.int.test.ts`; `pnpm smoke:f4` |
| Deuda H1–H3 de F3 pagada | `messaging/test/{consumer,relay,runtime}.int.test.ts`; tarea 3 (sin parches) |

Además: `pnpm build`, `pnpm lint`, `pnpm typecheck`, `pnpm test:all`, `pnpm --filter @ticketera/web test:visual`, `pnpm test:e2e`, `pnpm smoke:f2` y `pnpm smoke:f3` pasan sobre la rama del lote 4.

## Comandos (para `AGENTS.md`)

| Comando | Qué hace |
| --- | --- |
| `pnpm smoke:f4` | Con la pila arriba: "Lentitud" aprobada, circuito abierto por `fail` para otro comprador y cerrado a los 15 s, pago tardío reembolsado y reinicio de `pagos` a mitad de un cobro; termina con la invariante en cero filas |

## Preguntas abiertas

Para el propietario. Cada una trae la recomendación del subagente; nada está aprobado.

1. **H3: ¿se acepta (a) + (c) sin (b)?** (decisión 5). Publicar la tanda en paralelo acota la transacción a un `publishTimeout`; el tope de 10 intentos aparta una fila venenosa con `error`, contando solo fallas con conexión, así una caída de RabbitMQ no aparta nada. El riesgo del tope: un `payment.approved` apartado deja un cobro sin confirmar hasta que alguien lo libere a mano (en F7 la métrica lo hará visible). **Recomendación:** sí. Si se prefiere no apartar nunca, basta con quitar el tope (el paralelismo ya evita el bloqueo de cabeza de fila).
2. **¿El 5xx pasa a reintentable?** (decisión 6). Cambia el texto de la ampliación F3 de §7.1 ("4xx o 5xx … rechazo definitivo"), que F3 ya anunciaba como provisional. Sin el cambio, "Hacer fallar pagos" no tendría "todos los intentos" (§6.1) y el circuito tardaría 4 compras en abrirse. **Recomendación:** sí, y anotar en el spec la clasificación de F4 junto con H8.
3. **¿Un éxito en cerrado borra la cuenta del breaker?** (decisión 8). Lectura de "4 fallas en 60 s" que mantiene repetible la demo de "Lentitud" (dos fallas por compra). La alternativa literal (ventana pura de 60 s) abre el circuito en la segunda compra lenta del minuto. **Recomendación:** sí, borrar.
4. **Textos de la variante** (decisión 17; §11.4 fija solo "Venció; el cobro fue reembolsado"). Propuesta:
   - `requested`: reloj · "Se acabó el plazo de pago" · "El pago llegó tarde. Liberamos tus asientos y estamos devolviendo el cobro." · "Volver al plano".
   - `done`: reloj · "Venció; el cobro fue reembolsado" · "El pago llegó después del plazo. Liberamos tus asientos y devolvimos el cobro." · "Volver al plano".
   **Recomendación:** aprobar estos o dictar otros antes del encargo de la tarea 8.
5. **F4 y F5 en paralelo.** Se cruzan en `packages/contracts/src/messages.ts` (los dos suman tipos al mapa), en la firma de `packages/messaging` (H1, que esta tarea 2 mantiene compatible) y en `PaymentStatus` (F5 reemplaza "Aprobado"; F4 suma las variantes de vencido). Son conflictos de texto, no de diseño. **Recomendación:** integrar primero el lote 0 de F4 en la rama de F5 antes de que F5 escriba su consumidor, y resolver `PaymentStatus` en la integración final.
6. **Pasarela sin persistencia** (decisión 13). **Recomendación:** sí; anotar en §8 que el "Pendiente" queda resuelto así.
7. **H9 (`payment_already_started` para `EXPIRED`/`CANCELLED` sin pago).** El código sigue la tabla de §5.5 al pie de la letra; lo confuso es el nombre. `web` ya navega a `/reservations/{id}`, que muestra "Esta reserva ya no está activa", así que el usuario no ve el código. **Recomendación:** no entra en F4; solo una nota en §5.5 que diga que el código cubre también "la reserva ya no admite pago". Si el propietario prefiere un código nuevo (`reservation_not_payable`), es una tarea aparte de `contracts` + `reservas` + `web`.

## Correcciones

Ninguna todavía.

## Lotes

| Lote | Tareas | Archivos que tocan | Pruebas existentes que cambia | Depende de |
| --- | --- | --- | --- | --- |
| 0 | T1 · T2 | T1: `packages/contracts/src/{messages,reservations,payments,index}.ts`, `packages/contracts/test/{messages,reservations,payments}.test.ts`, `services/reservas/src/reservations/reservations.repository.ts`, fixtures en `services/gateway/test/{hold-proxy,pay-proxy}.int.test.ts`, `services/reservas/test/{hold,pay,release}.int.test.ts`, `apps/web/src/lib/reservations.test.ts`, `apps/web/src/components/{EventDetail,PaymentPage,PaymentStatus}.test.tsx`, `apps/web/e2e/visual/{event,payment}.visual.ts` · T2: `packages/messaging/src/{consumer,relay,runtime,index}.ts`, `packages/messaging/test/{consumer,relay,runtime}.int.test.ts` | `packages/contracts/test/messages.test.ts`, `packages/contracts/test/reservations.test.ts`, `packages/contracts/test/payments.test.ts`, `services/gateway/test/hold-proxy.int.test.ts`, `services/gateway/test/pay-proxy.int.test.ts`, `services/reservas/test/hold.int.test.ts`, `services/reservas/test/pay.int.test.ts`, `services/reservas/test/release.int.test.ts`, `apps/web/src/lib/reservations.test.ts`, `apps/web/src/components/EventDetail.test.tsx`, `apps/web/src/components/PaymentPage.test.tsx`, `apps/web/src/components/PaymentStatus.test.tsx`, `apps/web/e2e/visual/event.visual.ts`, `apps/web/e2e/visual/payment.visual.ts`, `packages/messaging/test/consumer.int.test.ts`, `packages/messaging/test/relay.int.test.ts` | — |
| 1 | T3 · T4 · T5 | T3: `services/reservas/src/payments/messaging.module.ts`, `services/reservas/src/config.ts`, `services/reservas/test/config.test.ts`, `services/pagos/src/{messaging.runtime,app.module,config}.ts`, `services/pagos/test/config.test.ts` · T4: `services/pasarela-simulada/src/charges/{charges.controller,charges.store}.ts`, `services/pasarela-simulada/src/config.ts`, `services/pasarela-simulada/test/{charges.int,config}.test.ts`, `.env.example` (pasarela) · T5: `services/pagos/src/charges/{retry-policy,circuit-breaker,classify,charge.handler}.ts` (`charge.handler.ts` solo la adaptación de tipo), `services/pagos/test/{retry-policy,circuit-breaker,classify}.test.ts` | `services/reservas/test/config.test.ts`, `services/pagos/test/config.test.ts`, `services/pasarela-simulada/test/charges.int.test.ts`, `services/pasarela-simulada/test/config.test.ts`, `services/pagos/test/classify.test.ts` | Lote 0 |
| 2 | T6 · T7 · T8 | T6: `services/pagos/src/charges/{charge.executor,charge.handler,charges.repository,pasarela.client}.ts`, `services/pagos/src/db/{migrate,database}.ts`, `services/pagos/src/db/migrations/0002_resilience.ts`, `services/pagos/src/{app.module,config}.ts`, `services/pagos/test/{charge-resilience.int,migration-0002.int,charge.int,config}.test.ts`, `.env.example` (`pagos`) · T7: `services/reservas/src/payments/{result-rules,payment-result.handler,messaging.module}.ts`, `services/reservas/test/{result-rules,late-payment.int,payment-result.int}.test.ts` · T8: `apps/web/src/components/{PaymentStatus,PaymentPage}*`, `apps/web/e2e/visual/payment.visual.ts`, `apps/web/e2e/visual/__screenshots__/pago-vencido-{reembolsando,reembolsado}-*.png` | `services/pagos/test/charge.int.test.ts`, `services/pagos/test/config.test.ts`, `services/reservas/test/result-rules.test.ts`, `services/reservas/test/payment-result.int.test.ts`, `apps/web/src/components/PaymentStatus.test.tsx`, `apps/web/src/components/PaymentPage.test.tsx`, `apps/web/e2e/visual/payment.visual.ts` | Lote 1 |
| 3 | T9 · T10 | T9: `services/pagos/src/refunds/{refund.handler,refunds.repository}.ts`, `services/pagos/src/app.module.ts`, `services/pagos/src/charges/{pasarela.client,charges.repository}.ts`, `services/pagos/test/refund.int.test.ts` · T10: `scripts/smoke-f4.mjs`, `package.json` (solo `scripts`), `compose.yaml` (variables de `pagos` y `pasarela-simulada`) | — | Lote 2 |
| 4 | T11 | `services/pagos/src/reconcile/pending.reconciler.ts`, `services/pagos/src/{app.module,config}.ts`, `services/pagos/src/charges/charges.repository.ts`, `services/pagos/src/refunds/refunds.repository.ts`, `services/pagos/test/{reconcile.int,config}.test.ts`, `.env.example` (reconciliador) | `services/pagos/test/config.test.ts` | Lote 3 |

**Por qué este orden:** el lote 0 paga la deuda de `packages/messaging` (lo pidió el propietario) y fija los contratos, que todo lo demás usa; sus dos tareas no se tocan y dejan `main` verde porque los servicios siguen con su `MessagingRuntime` de F3 hasta la tarea 3. El lote 1 hace en paralelo lo que solo depende del lote 0: los servicios pasan a `startMessaging` (retirando los parches), la pasarela gana `slow`, anular y reembolsar, y `pagos` gana sus políticas puras sin tocar `app.module.ts` (que es de la tarea 3). El lote 2 junta las piezas: el cobro resiliente necesita las políticas, la pasarela nueva y el `app.module.ts` ya migrado; el pago tardío de `reservas` necesita el `messaging.module.ts` ya migrado; la variante de `web` solo necesita el contrato y va aquí para no pasar de 3 tareas en el lote 1. El reembolso de `pagos` vuelve a tocar `app.module.ts` y `pasarela.client.ts` de la tarea 6, por eso va en el lote 3, junto al humo, que no comparte nada. El reconciliador vuelve a tocar `app.module.ts`, `config.ts` y los dos repositorios, y usa la anulación de la tarea 6 y el reembolso de la tarea 9: va solo al final, y su verificación es la de F4 completa.

## Dependencias nuevas

—
