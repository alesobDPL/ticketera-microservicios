# Ticketera con microservicios · diseño del MVP

[Volver al inicio](../../00-inicio.md) · [Hoja de ruta](../../hoja-de-ruta.md)

Estado del documento: **Aprobado 2026-12-15** por el propietario, después de dos revisiones. La aprobación incluye las decisiones de Claude (sección 15) y las de la sección 16.

Cada decisión lleva una de estas marcas:

- **Aprobado (fecha):** el propietario lo aprobó.
- **Propuesto:** falta que el propietario lo apruebe.
- **Pendiente:** está sin decidir y no se usa como requisito.

Hoy todas las decisiones de este documento están aprobadas. Un cambio posterior entra como Propuesto hasta que el propietario lo apruebe.

## 1. Intención

Es una ticketera de eventos con mapa de asientos, construida como microservicios. Sirve para que el autor pueda **explicar en vivo, con un caso propio, cómo se coordinan servicios distribuidos y qué hacen cuando algo falla**, y para mostrarlo en GitHub.

El comprador ve una tienda pulida. Si activa el **modo demo**, también ve qué pasa entre los servicios mientras compra (la saga, la cola, los reintentos y el circuit breaker) y tiene botones para provocar fallas.

**Por qué ahora:** por la búsqueda laboral. Es un caso de demostración, y el proyecto vale lo que el autor pueda explicar de él.

## 2. Objetivos, no objetivos y anti-objetivos

### Objetivos

- **Flujo de compra completo:**
  1. elegir evento;
  2. elegir asientos y retenerlos por 10 minutos;
  3. pagar (simulado);
  4. recibir la entrada con QR y un correo.
- **Patrones demostrables.** Cada patrón de la [tabla de patrones](#6-patrones-y-dónde-vive-cada-uno) funciona en el código y se puede provocar y observar:
  - los de la columna "botón", con los botones del modo demo, también en el servidor público;
  - los de la columna "terminal", con un comando documentado en el README, en local.
- **Local primero.** Todo corre en local con `docker compose up`, sin servicios pagos.
- **Despliegue al final** en un servidor propio, con un subdominio público.
- **Medición real.** Se mide con k6 la apertura de una venta y se publican **solo números medidos**.

### No objetivos

- Panel de organizador, o crear eventos o recintos desde la interfaz: los eventos vienen precargados.
- Pagos reales, cuentas reales o correos a direcciones reales.
- Kubernetes, Kafka, varios servidores o escalado automático.
- Práctica de SQL escrita a mano: va en otro repositorio.

### Anti-objetivos

Sería un fracaso, aunque funcione técnicamente, si:

- el README o la historia de entrevista afirman algo que no se construyó o no se midió;
- hay un patrón que el autor no puede provocar y explicar en un minuto;
- se puede vender un mismo asiento dos veces, o cobrar sin entregar la entrada ni reembolsar;
- hay secretos versionados en el repositorio público;
- se complica tanto que no queda terminado en 2 o 3 semanas.

## 3. Restricciones

- **Aprobado 2026-12-14:** repositorio público `ticketera-microservicios`, sin nada sensible. `.env` queda fuera del repo y se versiona `.env.example`.
- **Aprobado 2026-12-14:** RabbitMQ entre servicios y Redis para caché y locks. Sin Kafka.
- **Aprobado 2026-12-14:** una base de datos por servicio, todas en un solo contenedor de PostgreSQL.
- **Aprobado 2026-12-15:** se desarrolla en local primero. El despliegue es la **última** etapa, en el servidor OVH del autor (8 GB, uso sandbox). El plan B es local más un GIF o video.
- **Alcance:** 2 a 3 semanas, en paralelo a la búsqueda laboral.
- **Aprobado 2026-12-15:** en español van la interfaz, el README y los textos de la demo. En inglés van los identificadores de código, los nombres de mensajes y las rutas de la API.

## 4. Enfoques considerados

### 4.1 Coordinación de la compra (saga)

| Enfoque | Cómo funciona | A favor | En contra |
| --- | --- | --- | --- |
| **A. Orquestada en `reservas` + eventos para efectos secundarios** | `reservas` dirige la compra: pide el cobro y luego confirma o compensa. Entradas y avisos reaccionan a eventos. | La máquina de estados vive en un lugar y se explica fácil. Muestra comandos y eventos. | `reservas` sabe más que los demás. |
| B. Coreografía pura | Cada servicio reacciona a los eventos de los otros. | Más desacoplado. | La compensación queda repartida, y cuesta seguirla y explicarla. |
| C. Orquestador dedicado | Un servicio "compras" aparte dirige la saga. | Separación limpia. | Un contenedor más, sin dominio propio en este MVP. |

**Aprobado 2026-12-15:** enfoque A.

### 4.2 Alcance del frontend

Hubo tres opciones: (A) mínimo, (B) solo el comprador, (C) comprador más el modo demo.

**Aprobado 2026-12-15:** C. Sin panel de organizador.

### 4.3 Dónde corre

Hubo tres opciones: (A) solo local, (B) Oracle gratuito, (C) OVH propio.

**Aprobado 2026-12-15:** local primero y OVH al final. Basta un servidor: lo distribuido está en los procesos, las bases y la mensajería separados, no en tener varias máquinas.

### 4.4 Dirección visual

El lienzo *Ticketera: direcciones visuales* tenía tres direcciones: 1 Noche de estreno, 2 Taquilla clara y 3 Consola en vivo.

**Aprobado 2026-12-15:** una mezcla. El comprador usa la estética de la 1 y el modo demo usa la consola de la 3 ([sección 11](#11-diseño-de-la-interfaz)).

## 5. Arquitectura

### 5.1 Componentes

| Componente | Responsabilidad | Base | Escala |
| --- | --- | --- | --- |
| `web` (Next.js) | Interfaz del comprador y consola demo. Solo habla con `gateway`. | — | 1 |
| `gateway` (NestJS, BFF) | Sesión y usuarios invitados, correlation id, rate limit y rutas públicas. Compone el catálogo con la disponibilidad. Guarda el modo de falla de cada usuario. Ofrece el SSE de la consola. | `gateway_db` (usuarios) | 1 |
| `eventos` | Catálogo: eventos, recinto y plano de asientos (estructura fija). | `eventos_db` | 1 |
| `reservas` | Estado de cada asiento, retenciones, orquestación de la saga y compensaciones. Dueño de la caché de disponibilidad. | `reservas_db` | 1 |
| `pagos` | Cobro con timeout, reintentos, circuit breaker, idempotencia, anulación y reembolso. | `pagos_db` | 1, o 2 réplicas para mostrar consumidores en competencia |
| `entradas-avisos` | Entrada con QR y correo. | `entradas_db` | 1 |
| `pasarela-simulada` | Simula un proveedor de pagos externo: responde bien, falla o tarda según el modo de falla del cobro. Es idempotente por clave. | memoria o tabla propia | 1 |
| PostgreSQL | Un contenedor con 5 bases y un usuario por base. | — | 1 |
| RabbitMQ | Comandos y eventos. Colas durables, mensajes persistentes y una DLQ por servicio. | — | 1 |
| Redis | Caché de disponibilidad, rate limit, modo de falla por usuario, lock del barrido. | — | 1 |
| Mailpit | Recibe los correos. No envía nada hacia afuera. | — | 1 |
| Uptime Kuma | Monitorea los health checks. | — | 1 |

**Aprobado 2026-12-15:**

- `pasarela-simulada` va en un contenedor aparte, para que el timeout y el circuit breaker protejan una llamada de red real.
- Cada servicio tiene un usuario de PostgreSQL que solo puede entrar a su base: si un servicio intenta leer la base de otro, falla.

### 5.2 Diagrama

```mermaid
flowchart LR
  web[web · Next.js] -->|HTTP + SSE consola| gw[gateway]
  gw -->|HTTP| ev[eventos]
  gw -->|HTTP| rs[reservas]
  gw -->|HTTP| ea[entradas-avisos]
  rs -- payments.charge / payments.refund --> mq[(RabbitMQ)]
  mq --> pg[pagos]
  pg -->|HTTP · timeout + breaker + clave| ps[pasarela-simulada]
  pg -- payment.approved / rejected / refunded --> mq
  mq --> rs
  rs -- reservation.confirmed --> mq
  mq --> ea
  ea --> mp[Mailpit]
  mq -. demo.traces .-> gw
  gw & ev & rs & pg & ea --- db[(PostgreSQL · 5 bases)]
  gw & rs --- rd[(Redis)]
```

### 5.3 Comunicación

- **Lo que pide el usuario** va por HTTP a través de `gateway`.
- **Entre servicios** se usa RabbitMQ, con dos tipos de mensaje:
  - **comandos**, dirigidos a un servicio (`payments.charge`);
  - **eventos**, que avisan de un hecho ocurrido (`payment.approved`).
- **Sobre de cada mensaje.** Todo mensaje lleva `messageId`, `correlationId`, `causationId`, `occurredAt` y `type`.
  - El `messageId` se genera al escribir en el outbox.
  - El `correlationId` nace en `gateway`, viaja en `x-correlation-id` y en los headers AMQP, y aparece en cada log.
  - La reserva guarda su `correlationId`, así los pasos que inicia el barrido o un reembolso siguen en la misma traza.
- **Entrega de mensajes:**
  - Un mensaje inválido, o que agota sus reintentos, va a la DLQ del servicio.
  - Los consumidores no dependen del orden: cada uno revisa el estado actual antes de actuar.
- **Aprobado 2026-12-15:** `packages/contracts` define los tipos y esquemas de validación de los mensajes y de la API pública, y cada consumidor valida lo que recibe. `packages/messaging` implementa una vez el sobre, el outbox, el consumidor idempotente y el emisor de trazas.
- **Aprobado 2026-12-15:** el exchange `demo.traces` está separado del dominio. Las trazas se publican sin esperar confirmación y fuera del outbox, así que si la consola falla, la compra sigue.

### 5.4 Catálogo de mensajes

| Tipo | Clase | Productor | Consumidor | Campos clave |
| --- | --- | --- | --- | --- |
| `payments.charge` | comando | `reservas` | `pagos` | `reservationId`, `userId`, `amount`, `demoFault` |
| `payments.refund` | comando | `reservas` | `pagos` | `reservationId` |
| `payment.approved` | evento | `pagos` | `reservas` | `reservationId`, `chargeId` |
| `payment.rejected` | evento | `pagos` | `reservas` | `reservationId`, `reason`: `gateway_error`, `timeout` o `circuit_open` |
| `payment.refunded` | evento | `pagos` | `reservas` | `reservationId`, `refundId` |
| `reservation.confirmed` | evento | `reservas` | `entradas-avisos` | `reservationId`, comprador (nombre y correo), evento (nombre y fecha), asientos con etiqueta, total |
| `reservation.demo_expired` | evento | `reservas` | `entradas-avisos` | `reservationId` |
| `reservation.cancelled` / `reservation.expired` | evento | `reservas` | — (traza y extensiones futuras) | `reservationId`, `reason` |
| `trace` / `heartbeat` | traza | todos | `gateway` | Ver [sección 10](#10-observabilidad-y-medición) |

### 5.5 API pública (en `gateway`)

**Aprobado 2026-12-15.** Los nombres exactos de los DTO los decide el constructor.

| Ruta | Para qué |
| --- | --- |
| `POST /auth/guest` | Crea un invitado e inicia su sesión |
| `POST /auth/login` | Entra con un usuario fijo (solo en local) |
| `POST /auth/logout` | Cierra la sesión |
| `GET /me` | Datos de la sesión |
| `GET /events` | Lista de eventos con su chip de disponibilidad |
| `GET /events/{id}` | Detalle de un evento |
| `GET /events/{id}/seats` | Plano con el estado de cada asiento |
| `POST /reservations` | Retener asientos |
| `GET /reservations/active?eventId=` | Retención activa del usuario en ese evento |
| `GET /reservations/{id}` | Estado de una reserva (se consulta durante el pago) |
| `POST /reservations/{id}/pay` | Iniciar el pago, con `Idempotency-Key`; responde 202 |
| `DELETE /reservations/{id}` | Soltar una retención |
| `GET /tickets` | Mis entradas |
| `GET /tickets/{id}` | Detalle de una entrada |
| `POST /tickets/{id}/verify` | Probar la validación de la propia entrada: la primera vez "válida", después "ya usada" |
| `GET /reservations/{id}/email` | Vista previa del correo enviado por esa compra |
| `POST /demo/faults` | Activar o apagar la falla del propio usuario: `none`, `fail` o `slow` |
| `POST /demo/reservations/{id}/expire` | Vencer ya la propia reserva |
| `GET /demo/stream` | SSE de la consola |

## 6. Patrones y dónde vive cada uno

| Patrón | Dónde vive | Cómo se provoca | Dónde se provoca | Qué se ve |
| --- | --- | --- | --- | --- |
| Concurrencia de asientos (`SELECT … FOR UPDATE`, `READ COMMITTED`, bloqueo en orden) | `reservas` | Dos navegadores, o k6, piden el mismo asiento | botón (dos pestañas) y terminal (k6) | Uno retiene y el otro recibe "ese asiento ya no está disponible" |
| Retención con vencimiento | `reservas` | "Vencer reserva ya", o esperar 10 min | botón | Los asientos se liberan en ambos navegadores |
| Idempotencia del pago | `gateway` → `reservas` (`Idempotency-Key`), `pagos` (un cobro por reserva), pasarela (clave por cobro) | Doble clic en "Pagar" | botón | Un solo cobro; el segundo pedido recibe el mismo estado |
| Consumidor idempotente | `reservas`, `pagos`, `entradas-avisos` | `pnpm demo:redeliver <messageId>` reentrega un mensaje | terminal | Se procesa una vez y el duplicado queda en el log |
| Outbox transaccional | `reservas`, `pagos` | Detener RabbitMQ durante una compra y reiniciarlo | terminal | El mensaje queda pendiente y sale al volver |
| Timeout + reintentos con backoff y jitter | `pagos` → pasarela | "Lentitud" | botón | Intento 1 y 2 con timeout, intento 3 aprobado, con las esperas visibles |
| Circuit breaker (cerrado → abierto → semiabierto) | `pagos` → pasarela | "Hacer fallar pagos" y pagar | botón | Con 4 fallas el circuito se abre; el siguiente pago falla rápido con `circuit_open`; a los 15 s pasa a semiabierto |
| Saga con compensación | `reservas` | Pago rechazado | botón | Se liberan los asientos |
| Pago tardío → reembolso | `reservas` + `pagos` | "Lentitud", pagar y "Vencer reserva ya" durante los reintentos | botón | La reserva vence, el cobro se aprueba después y se reembolsa |
| Health checks | todos | Detener un servicio | terminal | La consola y Uptime Kuma lo marcan caído |
| Logs con correlation id | todos | Cualquier compra | botón (consola) | Todos los pasos comparten un id |
| Rate limit | `gateway` | Muchos pedidos seguidos | terminal | 429 con un mensaje claro |
| Consumidores en competencia | `pagos` × 2 | `docker compose up --scale pagos=2` | terminal | Los cobros se reparten entre réplicas |

### 6.1 Parámetros

**Aprobado 2026-12-15.** Todos se configuran por variables de entorno.

| Parámetro | Valor |
| --- | --- |
| Timeout de la pasarela | 2 s |
| Reintentos | 3, que suman 4 intentos, con esperas de 1, 2 y 4 s y jitter de ±20 %. Peor caso: unos 16 s |
| Apertura del circuito | 4 fallas en 60 s |
| Circuito abierto | 15 s, y luego semiabierto: deja pasar 1 intento de prueba |
| Retención | 10 min |
| Plazo de pago | 2 min desde "Pagar" |
| Barrido de vencimientos | cada 5 s |
| "Lentitud" | Los intentos 1 y 2 tardan 3 s (superan el timeout). La pasarela descarta sin cobrar un intento cuyo cliente ya cortó. El intento 3 aprueba en 1,5 s. Deja unos 7 s para pulsar "Vencer reserva ya" |
| "Hacer fallar pagos" | Todos los intentos de cobro reciben 503 |
| Máximo de asientos por retención | 6 |

### 6.2 Modo demo

**Aprobado 2026-12-15.**

- **Las fallas son por comprador.** `gateway` guarda el modo de falla del usuario en Redis, con una vida de 2 min. Al pagar, lo copia en `payments.charge.demoFault`. La pasarela aplica la falla solo a ese cobro, así un visitante no rompe la compra de los demás.
- **Las fallas solo afectan a cobros.** Las anulaciones y los reembolsos siempre funcionan, para que la demo nunca termine con dinero retenido.
- **El circuit breaker es compartido,** como uno real, porque protege la pasarela y no al usuario. Si se abre, los demás ven fallas rápidas por 15 s, y la consola lo explica.
- **Hay un circuito por réplica,** en memoria. Con 2 réplicas de `pagos`, la consola muestra el estado de cada una.
- **"Vencer reserva ya"** funciona en dos estados:
  - en `HELD` vence la retención;
  - en `PAYMENT_PENDING` vence el plazo de pago.
- **La consola** muestra el estado compartido (servicios, circuitos, cola) y solo las trazas del comprador actual.
- **Compras de invitados que vencen:** a los 30 min de confirmada, el barrido pasa la compra de un invitado a `DEMO_EXPIRED`, libera sus asientos y sus entradas se muestran como "Demo vencida". Así la demo pública no se agota antes del reinicio nocturno. Se configura con `GUEST_PURCHASE_TTL_MIN` (30; 0 lo apaga). No afecta a los usuarios fijos.

## 7. Flujo de compra y máquina de estados

### 7.1 Pasos

1. **Plano.** `gateway` combina la estructura que da `eventos` con la disponibilidad que da `reservas`.
   - La disponibilidad está en caché en Redis: se invalida después de cada commit y además tiene una vida de 1 s.
   - La interfaz la consulta cada 2 s mientras el plano está abierto.
   - **Una retención nunca decide con la caché.**
2. **Retener** (`POST /reservations`).
   - `reservas` abre una transacción y bloquea los asientos con `SELECT … FOR UPDATE ORDER BY seat_id`, siempre en el mismo orden para evitar deadlocks.
   - Si alguno no está libre, o hay un deadlock, o vence el `lock_timeout`, responde 409 con los asientos que no están disponibles.
   - Si todos están libres:
     - marca los asientos como retenidos y crea la reserva en `HELD`, con `expiresAt = now() + 10 min` (hora de PostgreSQL);
     - copia en la reserva el precio, el nombre y la fecha del evento, las etiquetas de los asientos y el nombre y correo del comprador, que le pasa `gateway`;
     - el cliente nunca envía precios.
   - Un índice único parcial sobre `(user_id, event_id)`, para los estados `HELD` y `PAYMENT_PENDING`, impide una segunda retención. Si se intenta, responde 409 con el id de la reserva existente.
3. **Pagar** (`POST /reservations/{id}/pay`, con `Idempotency-Key`). Responde 202. En una sola transacción, `reservas`:
   - bloquea la reserva;
   - verifica que sea del usuario, que esté en `HELD` y que `expiresAt > now()`;
   - la pasa a `PAYMENT_PENDING` con `expiresAt = now() + 2 min`;
   - guarda la clave;
   - escribe `payments.charge` en el outbox.

   Reglas de la clave:
   - **misma clave:** 202 con el estado actual;
   - **otra clave, con la reserva fuera de `HELD`:** 409.
4. **Cobrar** (`pagos`):
   1. **Transacción 1:** registra el cobro en `PENDING`. La clave única es `reservationId`, porque una reserva tiene como máximo un cobro.
   2. **Fuera de toda transacción:** llama a la pasarela con `chargeId` como clave de idempotencia, con timeout, reintentos y circuit breaker.
   3. **Transacción 2:** guarda el resultado y escribe el evento en el outbox y el mensaje en `processed_messages`. Recién ahí confirma (ack) el mensaje.
   - Si llega de nuevo un cobro que quedó en `PENDING` (porque el servicio se cayó a mitad), `pagos` lo retoma. Si el cobro ya terminó, repite el resultado.
   - Si los reintentos se agotan sin saber el resultado, `pagos` anula el cobro en la pasarela por su clave y después publica `payment.rejected`.
5. **Resultado** (`reservas`). Bloquea la reserva, revisa su estado y aplica la [tabla de transiciones](#72-estados-de-una-reserva).
6. **Entradas** (`entradas-avisos`). Recibe `reservation.confirmed` y emite una entrada por asiento, con su QR, y envía el correo a Mailpit. Usa solo los datos del mensaje y es idempotente por reserva.
7. **Interfaz.** Después de pagar, la interfaz consulta `GET /reservations/{id}` cada 1 s hasta llegar a un estado final. El SSE es solo para la consola.

### 7.2 Estados de una reserva

**Regla para toda transición:**

- bloquea la fila de la reserva (`SELECT … FOR UPDATE`) y vuelve a comprobar el estado dentro de la transacción;
- si el estado ya no es el esperado, no hace nada y deja una línea en el log;
- reserva, asientos, outbox y `processed_messages` cambian en la misma transacción;
- los vencimientos se comparan con `now()` de PostgreSQL;
- el lock de Redis del barrido solo evita trabajo repetido: no es lo que garantiza la corrección.

| Desde | Qué pasa | Hacia | Efecto |
| --- | --- | --- | --- |
| — | retener | `HELD` | asientos `held` |
| `HELD` | pagar | `PAYMENT_PENDING` | `payments.charge` |
| `HELD` | vence (barrido o botón) | `EXPIRED` | asientos libres |
| `HELD` | el comprador la suelta (`DELETE`) | `CANCELLED` | asientos libres |
| `PAYMENT_PENDING` | `payment.approved` | `CONFIRMED` | asientos `sold`, `reservation.confirmed` |
| `PAYMENT_PENDING` | `payment.rejected` | `CANCELLED` | asientos libres |
| `PAYMENT_PENDING` | vence el plazo de pago (barrido o botón) | `EXPIRED` | asientos libres |
| `EXPIRED` | `payment.approved` (pago tardío) | `EXPIRED` | `payments.refund`; `refundStatus = requested` |
| `EXPIRED` | `payment.refunded` | `EXPIRED` | `refundStatus = done` |
| `CONFIRMED` | compra de invitado con más de 30 min (barrido) | `DEMO_EXPIRED` | asientos libres, `reservation.demo_expired` |
| cualquier otra combinación | — | sin cambio | se registra y se ignora (por ejemplo, un duplicado) |

En `pagos`, la tabla de reembolsos tiene una clave única por cobro: nunca hay dos reembolsos del mismo cobro.

## 8. Datos por servicio

Esto es un nivel alto. Las columnas, los índices y las migraciones los decide el constructor.

| Servicio | Tablas principales |
| --- | --- |
| `gateway` | `users`: correo, hash, nombre, tipo (`fixed` o `guest`), creación |
| `eventos` | `venues`; `events` (nombre, fecha, recinto, precio en CLP como entero); `seats` (recinto, fila, número, etiqueta) |
| `reservas` | `event_seats` (evento, asiento, estado `available`, `held` o `sold`, reserva); `reservations` (usuario, tipo de comprador (`fixed` o `guest`), nombre y correo del comprador, evento con copia de nombre, fecha y precio, estado, `expiresAt`, `confirmedAt`, total, clave de idempotencia, `correlationId`, `refundStatus`); `reservation_seats` (reserva, asiento, etiqueta); `outbox`; `processed_messages` |
| `pagos` | `charges` (`reservationId` único, monto, estado, intentos, último error); `refunds` (cobro único); `outbox`; `processed_messages` |
| `entradas-avisos` | `tickets` (reserva, asiento, código, firma HMAC, `usedAt`, `demoExpired`); `notifications` (reserva, contenido, estado del envío); `processed_messages` |

- **Seed.** Un archivo versionado en `infra/seed/` alimenta el seed de cada servicio, así los datos no se comparten en vivo entre bases.
- **Datos sembrados (Aprobado 2026-12-15):**
  - 4 eventos: Gala de Verano, Festival Rock del Sur, Stand-up y Jazz. Jazz se siembra con todos sus asientos en `sold`.
  - 1 recinto de 8 filas por 14 asientos.
  - 2 usuarios fijos para probar en local con dos navegadores.
- **Seed de carga (Aprobado 2026-12-15):** crea usuarios `load-NNN@demo.local` para k6. Solo se usa en el perfil de carga.
- **Chips "Agotado" y "Quedan pocos":** salen de los conteos de `reservas`, y `gateway` los combina con el catálogo. "Quedan pocos" se muestra con menos del 15 % libre.

## 9. Seguridad

- **Sesión (Aprobado 2026-12-15):** JWT en una cookie `httpOnly`, `SameSite=Lax` y `Secure` en público, con una vida de 12 h. Como es una demo, no hay refresh.
- **Invitados (Aprobado 2026-12-15):** "Entrar como demo" crea un usuario invitado temporal (nombre al azar, correo `@demo.local`) e inicia su sesión. No pide datos.
  - Cada invitado ve solo sus reservas y entradas.
  - La creación de invitados tiene un rate limit por IP.
- **Usuarios fijos:** el formulario de login sirve para los 2 usuarios fijos. Sus contraseñas están en `.env`, con hash argon2. **En el servidor público, ese login está apagado.**
- **Confianza interna:**
  - `gateway` descarta del cliente las cabeceras `x-user-id` y las de demo.
  - El id del usuario viaja a los servicios en una cabecera interna, dentro de la red de compose.
  - El modo de falla se lee de Redis y nunca se acepta del cliente.
- **Dueño:** `pay`, `DELETE`, `expire`, `GET /reservations/{id}` y `GET /tickets/{id}` verifican que el recurso sea del usuario.
- **Validación:** se valida en `gateway` y otra vez en el servicio que atiende.
- **Límites contra el acaparamiento:**
  - máximo 6 asientos por retención;
  - una retención activa por evento y por usuario;
  - rate limit por usuario e IP;
  - rate limit propio para los botones de falla.

  Se construyen en F2 y F6; en F9 solo se verifican.
- **Expuesto al exterior:** solo `web` y `gateway`. En público no se exponen Mailpit, la administración de RabbitMQ, `/metrics` ni PostgreSQL.
- **Detrás del proxy HTTPS:** se configura un proxy de confianza, para que el rate limit por IP vea la IP real del visitante.
- **Secretos:** `.env` va en `.gitignore` y `.env.example` lleva solo valores de ejemplo. Ahí van también la clave del JWT y la clave HMAC del QR.
- **Correo:** solo Mailpit, con direcciones `@demo.local`.
- **Reinicio nocturno** en el servidor público: borra invitados, reservas y entradas, y vuelve al seed.

## 10. Observabilidad y medición

- **Logs JSON (pino).** Cada línea lleva `service`, `instanceId`, `correlationId`, `level` y `msg`.
- **Health checks (Terminus).**
  - `/health/live` responde si el proceso está vivo.
  - `/health/ready` revisa las dependencias del servicio: la base, RabbitMQ y Redis, según corresponda.
- **Trazas para la consola (Aprobado 2026-12-15).** Cada paso importante publica en `demo.traces` un `trace` con `correlationId`, `userId`, `service`, `step`, `status` y `detail`.
  - Los 4 pasos de la consola son:
    1. `reservas`: retención y saga iniciada.
    2. `pagos`: intentos, reintentos y estado del circuito.
    3. `entradas`: emisión.
    4. `avisos`: correo enviado.
- **Heartbeat.** Cada instancia publica un `heartbeat` cada 5 s con `instanceId`, su salud, el estado de su circuito (solo `pagos`) y el largo de su cola. `gateway` junta esos datos en memoria y los manda por `/demo/stream`, filtrando las trazas por `userId`.
- **Métricas (Aprobado 2026-12-15).** Cada servicio expone `/metrics` en formato Prometheus, solo hacia la red interna. Como mínimo:
  - pedidos y latencia por ruta;
  - mensajes procesados y fallidos;
  - estado del circuito;
  - retenciones activas.

  Sin Grafana en el MVP.
- **Uptime Kuma** monitorea los `/health/ready`.
- **k6, escenario "se abrió la venta":**
  - **Montaje:** los usuarios de carga inician sesión en `setup()`, así argon2 queda fuera de la medición.
  - **Carga:** muchos usuarios virtuales intentan retener asientos del mismo evento al mismo tiempo.
  - **Mide:** retenciones exitosas, rechazos 409, y latencia p95 y p99.
  - **Rate limit:** en el perfil de carga se sube por variable de entorno, y el informe dice que se subió.
  - **Invariante, verificada al final con una consulta:** por asiento hay como máximo una reserva en `HELD`, `PAYMENT_PENDING` o `CONFIRMED` en `reservation_seats`, y coincide con `event_seats`. Además, k6 registra como máximo un 201 por asiento.
  - **Dónde se mide:** en local. Si después se mide en OVH, se publican ambas mediciones, cada una con su hardware.
  - **README:** publica solo lo medido, con fecha y hardware.

## 11. Diseño de la interfaz

### 11.1 Dirección visual

**Aprobado 2026-12-15:** la mezcla de las direcciones 1 y 3 (lienzo *Ticketera: direcciones visuales*, tablero 4).

- **Comprador:** oscuro y elegante, con títulos en serif de cartel. Un solo acento verde para acciones y asientos libres. El precio que se muestra es el final, sin cargos ocultos.
- **Modo demo:** una consola técnica grande, a la derecha, con la saga en 4 pasos, los servicios, el log en vivo y los botones de falla.

### 11.2 Tokens

Son los valores de la dirección elegida. En el código van como variables CSS semánticas: los componentes no usan hex directos.

| Token | Valor | Uso |
| --- | --- | --- |
| `--bg` | `#020617` | Fondo de la página |
| `--surface` | `#0E1223` | Tarjetas y paneles del comprador |
| `--surface-console` | `#0B1120` | Fondo de la consola demo |
| `--surface-sunken` | `#020617` | Resumen de compra y banda del escenario |
| `--border` | `#334155` | Bordes |
| `--text` | `#F8FAFC` | Texto principal |
| `--text-muted` | `#94A3B8` | Texto secundario (contraste de 4.5:1 o más sobre `--bg` y `--surface`) |
| `--accent` | `#22C55E` | Botón principal, asiento libre y estado ok |
| `--on-accent` | `#022C22` | Texto sobre el acento |
| `--warning` | `#F59E0B`; texto `#FCD34D` | Asiento retenido por otro, reintento y servicio lento |
| `--danger` | `#EF4444`; texto `#FCA5A5` | Error, agotado y falla |
| `--seat-sold` | `#1E293B`, con borde `#475569` | Asiento vendido |
| `--focus` | `#F8FAFC` | Anillo de foco de 2 px, separado 2 px |

- **Tipografía:**
  - títulos: Playfair Display 600 y 700;
  - texto: Inter, de 400 a 700, base 16 px e interlineado 1.5;
  - datos técnicos: JetBrains Mono.
- **Espaciado:** escala de 4 px (4, 8, 12, 16, 24, 32 y 40).
- **Radios:** 8 px en controles, 12 a 16 px en tarjetas y 999 px en chips.
- **Movimiento:** de 150 a 250 ms, solo para cambios de estado. Con `prefers-reduced-motion` no hay animación.
- **Íconos:** SVG en línea, sin emojis.

### 11.3 Componentes

| Componente | Notas |
| --- | --- |
| `TopBar` | Logo "Ticketera.", Eventos, Mis entradas, interruptor "Modo demo" y sesión |
| `EventCard` | Fecha, nombre, lugar, precio y chip de disponibilidad |
| `AvailabilityChip` | Disponible, Quedan pocos o Agotado, con texto y no solo color |
| `SeatMap` | Filas A–H con pasillo. Cada asiento es un `button` con `aria-label` "Asiento F7, disponible". Navegable con teclado y con leyenda visible |
| `Seat` | Libre, tu selección, retenido por otra persona o vendido. Retenido y vendido quedan deshabilitados |
| `PurchaseSummary` | Asientos, cantidad, total, temporizador, botón principal y "Soltar asientos" |
| `HoldTimer` | `mm:ss`. Avisa con texto al quedar 1 min. Al llegar a 0 muestra "Tu reserva venció" |
| `PaymentStatus` | Procesando (con el paso actual), aprobado, rechazado, vencido, o "Venció; el cobro fue reembolsado". Usa `aria-live="polite"` |
| `TicketCard` | Evento, asiento, QR y código legible. Botón "Probar validación" con el resultado en texto. Si venció, chip "Demo vencida" y sin QR |
| `DemoConsole` | `SagaPipeline` (4 pasos), `ServiceHealthRow` (gateway, eventos, reservas, pagos —uno por réplica—, entradas-avisos, pasarela, rabbitmq con su cola), `LiveLog` (mono, con autoscroll y pausa), `BreakerBadge` y `DemoActions` |
| `DemoActions` | "Hacer fallar pagos", "Lentitud" y "Vencer reserva ya", con contorno de color y texto explícito. Muestran si la falla está activa y cuánto le queda |
| `Toast` / `InlineError` | Error junto a lo que falló, con opción de reintentar |
| `Skeleton` | Estado de carga de las tarjetas y del plano |

### 11.4 Pantallas clave y estados

| Pantalla | Vacío | Cargando | Con datos | Error |
| --- | --- | --- | --- | --- |
| Inicio (eventos) | "No hay eventos a la venta" | Skeleton del destacado y de la lista | Destacado y próximos eventos, con chips | Mensaje y "Reintentar" |
| Evento (plano) | Evento agotado: plano visible, todo deshabilitado y un aviso | Skeleton del plano | Plano interactivo y resumen. Si el usuario ya tiene una retención, se retoma | No carga. O 409 "Esos asientos ya no están disponibles": marca cuáles y mantiene el resto |
| Pago | — | "Procesando pago", con el paso actual | Resumen y "Pagar (simulado)", sin campos de tarjeta | Rechazado (asientos liberados y volver al plano). Vencido. Vencido con reembolso |
| Confirmación | — | Emitiendo entradas | Entradas con QR, "Te enviamos un correo" y la vista previa de ese correo | "Tus entradas llegarán en unos segundos" |
| Mis entradas | "Aún no tienes entradas" | Skeleton | Lista de `TicketCard` | Mensaje y reintentar |
| Login | — | Spinner en el botón | "Entrar como demo" y, solo en local, el formulario con etiquetas visibles | Credenciales inválidas, junto al campo |
| Consola demo | "Haz una compra para ver la saga" | Conectando | Saga, servicios y log | "Consola desconectada, reintentando". La compra sigue funcionando |

### 11.5 Viewports

- **1440 y 1280 px:**
  - con el modo demo activo, la pantalla se divide: el comprador a la izquierda (unos 540 px) y la consola a la derecha (tablero 4);
  - sin modo demo, el comprador ocupa todo el ancho, con el layout de la dirección 1.
- **1024 y 768 px:** la consola pasa a un panel inferior plegable, "Detrás de escena". El plano ocupa todo el ancho.
- **375 px:**
  - el plano se desplaza en horizontal dentro de su contenedor;
  - cada asiento mide 32 px o más, con espacio para llegar a unos 44 px de área táctil;
  - el resumen queda fijo abajo;
  - la consola se abre como hoja a pantalla completa.

Esto guía las capturas de Playwright y la revisión visual.

## 12. Pruebas

- **Unitarias (Jest):**
  - transiciones de la [tabla 7.2](#72-estados-de-una-reserva), incluidas las combinaciones que no cambian nada;
  - cálculo del total;
  - política de reintentos y circuit breaker;
  - reglas de `Idempotency-Key`.
- **Integración (Testcontainers con PostgreSQL, RabbitMQ y Redis):**
  - N retenciones paralelas del mismo asiento dejan exactamente 1;
  - retenciones con asientos cruzados no se bloquean entre sí;
  - el barrido y `payment.approved` en paralelo terminan en un solo estado coherente;
  - el outbox publica después de un corte;
  - un mensaje duplicado se ignora;
  - un cobro que quedó en `PENDING` se retoma;
  - un timeout seguido de un éxito tardío en la pasarela no cobra dos veces;
  - la saga aprobada y la rechazada;
  - un pago tardío termina en reembolso.
- **End-to-end (Playwright sobre compose):**
  - compra completa;
  - conflicto entre dos sesiones;
  - falla de pago con asientos liberados;
  - capturas de la sección 11.4 en los viewports de la 11.5.
- **Carga (k6):** el escenario de la sección 10.

## 13. Organización del repositorio

**Aprobado 2026-12-15:** monorepo con pnpm workspaces.

```text
apps/web/                    Next.js
services/gateway/            NestJS
services/eventos/
services/reservas/
services/pagos/
services/entradas-avisos/
services/pasarela-simulada/
packages/contracts/          Tipos y esquemas de mensajes y de la API
packages/messaging/          Sobre, outbox, consumidor idempotente, trazas
infra/                       compose, init de PostgreSQL, RabbitMQ, seed/
load/k6/                     Escenarios de carga
scripts/                     demo:redeliver y otros comandos de demo
docs/
```

- **Versiones (Aprobado 2026-12-15):** Node 22 LTS, NestJS 11, Next.js 15 (App Router), TypeScript estricto y pnpm.
- Las versiones exactas se fijan en el plan.

## 14. Lo que decide el constructor

**Puede decidir**, dentro de este documento:

- columnas, índices y migraciones;
- el ORM o migrador;
- las librerías de circuit breaker, de reintentos y de AMQP;
- la forma exacta de los DTO;
- el formato del QR y de la firma;
- los nombres de colas.

**No puede cambiar sin el propietario:**

- el enfoque de la saga;
- las bases por servicio;
- la ausencia de Kafka;
- el alcance de la sección 2;
- la tabla de transiciones 7.2;
- los tokens y la dirección visual.

## 15. Decisiones de Claude

Las propuso Claude y quedaron **Aprobadas** el 2026-12-15.

1. **Sesión e invitados:**
   - "Entrar como demo" crea un invitado temporal;
   - 2 usuarios fijos, solo en local;
   - sesión de 12 h sin refresh.
2. **Datos y textos:**
   - solo Mailpit, con direcciones `@demo.local`;
   - interfaz y README en español; el código en inglés.
3. **Infraestructura:**
   - `pasarela-simulada` en un contenedor aparte;
   - un usuario de PostgreSQL por base.
4. **Reserva:**
   - plazo de pago de 2 min, aparte de la retención de 10 min;
   - el comprador puede soltar su retención;
   - "Vencer reserva ya" funciona también en `PAYMENT_PENDING`.
5. **Pagos:**
   - timeout, reintentos y circuit breaker de la sección 6.1;
   - "Lentitud" determinista.
6. **Fallas y circuito:**
   - las fallas son por comprador y nunca afectan a reembolsos;
   - un circuit breaker compartido, uno por réplica.
7. **Actualización en pantalla:**
   - el plano consulta cada 2 s;
   - el estado del pago, cada 1 s;
   - SSE solo para la consola.
8. **Paquetes:** `packages/messaging` común a todos.
9. **Contenido sembrado:** 4 eventos, 1 recinto de 8 × 14 y Jazz agotado.
10. **Medición:**
    - métricas Prometheus sin Grafana;
    - k6 con usuarios de carga, el rate limit subido en el perfil de carga y la medición en local.
11. **Consola:**
    - comandos de terminal para los patrones que no tienen botón;
    - heartbeat cada 5 s para la consola.

## 16. Decisiones del propietario

1. **Orden de recorte si falta tiempo.** **Aprobado 2026-12-15:** se recorta primero lo de arriba.
   1. Despliegue en OVH (F9): pasa al plan B, local más GIF o video.
   2. `pagos` con 2 réplicas.
   3. Uptime Kuma: los health checks quedan.
   4. Capturas de Playwright: solo en 375 y 1440 px.
   5. `/metrics`.

   Nunca se recortan la saga con compensación, la concurrencia de asientos, la idempotencia, el outbox, el circuit breaker, el modo demo ni el k6 con números reales.
2. **Los eventos se agotan en público antes del reinicio nocturno.** **Aprobado 2026-12-15:** las compras de invitados se liberan a los 30 min. Sus entradas pasan a "Demo vencida" y los asientos vuelven a estar libres.
3. **Ver el correo en público, donde Mailpit no se expone.** **Aprobado 2026-12-15:** la confirmación muestra una vista previa del correo enviado, armada con lo que guarda `entradas-avisos`. Mailpit queda solo para local.
4. **Validar el QR.** **Aprobado 2026-12-15:** el QR va firmado (HMAC), y la entrada tiene un botón "Probar validación" que llama a `POST /tickets/{id}/verify`: primero responde "válida" y, a la segunda, "ya usada". Se descartó un QR sin firma y sin validación.
