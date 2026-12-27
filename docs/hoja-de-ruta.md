# Hoja de ruta · ticketera-microservicios

[Volver al inicio](00-inicio.md) · [Diseño del MVP](superpowers/specs/2026-12-15-ticketera-mvp-design.md)

Estado: **Aprobado 2026-12-15** por el propietario, junto con el spec. Claude la escribe al aprobar el diseño del MVP y el propietario la aprueba.

- Dice **qué** se construye y en qué orden, sin detalle de implementación.
- Cada funcionalidad tiene su propio plan, escrito justo antes de implementarla.
- El spec del MVP cubre el diseño de todas. Si una funcionalidad cambia algo del spec, se actualiza el spec antes de su plan.
- Cada "Terminada cuando" se comprueba con una prueba automática o con un paso que se puede repetir. Lo que no se puede comprobar, no cuenta como terminado.

## Funcionalidades

| # | Funcionalidad | Depende de | Terminada cuando | Estado | Spec · Plan · Rama |
| --- | --- | --- | --- | --- | --- |
| F1 | **Esqueleto que corre.** Compose con PostgreSQL (5 bases, un usuario por base), RabbitMQ, Redis y Mailpit. `packages/contracts` con el sobre de mensajes y el contrato de trazas. `gateway` y `eventos` con health checks, logs pino y correlation id. Seed desde `infra/seed/`. `web` lista los eventos | — | `docker compose up` desde cero levanta todo. La página de inicio muestra los 4 eventos. `/health/ready` responde ok en `gateway` y `eventos`. Un mismo correlation id aparece en los logs de ambos. Un servicio no puede entrar a la base de otro | en main | [spec](superpowers/specs/2026-12-15-ticketera-mvp-design.md) · [plan](superpowers/plans/2026-12-15-f1-esqueleto.md) · `feat/esqueleto` |
| F2 | **Invitado demo, plano y retención.** "Entrar como demo", sesión en cookie y login fijo solo en local. Plano con sondeo cada 2 s y caché de disponibilidad. Retención con `FOR UPDATE` en orden, 409, soltar asientos y barrido de vencimientos. Máximo 6 asientos, una retención activa por evento, aislamiento entre invitados y rate limit. Script k6 del escenario de retención | F1 | En dos navegadores, uno retiene un asiento y el otro lo ve ocupado en el siguiente sondeo (3 s o menos) y no puede tomarlo. Al vencer o al soltar, se libera. La prueba de N retenciones paralelas deja exactamente 1. Un invitado no puede ver ni tocar la reserva de otro | en main | [spec](superpowers/specs/2026-12-15-ticketera-mvp-design.md) · [plan](superpowers/plans/2026-12-16-f2-invitado-retencion.md) · `feat/f2-invitado-retencion` |
| F3 | **Saga básica de pago.** `pagos` y `pasarela-simulada`. `packages/messaging` con outbox y consumidor idempotente. Caminos aprobado y rechazado, `Idempotency-Key` y sondeo del estado del pago | F2 | Una compra aprobada deja los asientos vendidos. Una rechazada los libera. Doble clic en "Pagar" cobra una vez. Con RabbitMQ detenido y reiniciado, el mensaje pendiente se publica. Un mensaje reentregado se procesa una vez. *(Aprobado 2026-12-17, movido desde F4:)* la migración de F3 reemplaza el CHECK `event_seats_reservation_check` para admitir `sold` con `reservation_id` en una reserva `CONFIRMED`, y la consulta de invariante (`load/k6/invariant.sql`) no devuelve filas tras una compra aprobada (hallazgo I2 de la revisión final de F2; ver la ampliación F3 de la sección 8 del spec) | en main | [spec](superpowers/specs/2026-12-15-ticketera-mvp-design.md) · [plan](superpowers/plans/2026-12-17-f3-saga-pago.md) · `feat/f3-saga-pago` |
| F4 | **Resiliencia de pagos.** Timeout, reintentos con backoff y jitter, circuit breaker, anulación cuando el resultado es incierto, retoma de cobros en `PENDING` y reembolso por pago tardío | F3 | Hay una prueba de integración que pasa para cada caso: timeout y reintento; circuito que se abre y pasa a semiabierto; timeout seguido de éxito tardío sin doble cobro; cobro `PENDING` retomado; pago tardío reembolsado una sola vez. *(Aprobado 2026-12-17: la nota del hallazgo I2 sobre el CHECK `event_seats_reservation_check` pasó a la fila F3, donde nace la primera reserva `CONFIRMED`.)* *(2026-12-21: el propietario autorizó trabajar F4 y F5 a la vez, sin merge/commit a `main` hasta que las revise.)* *(2026-12-24: revisión final cerrada, correcciones integradas y recomendaciones aprobadas por el propietario; merge a `main` autorizado y hecho, commit `5b46513`.)* | en main | [plan](superpowers/plans/2026-12-21-f4-resiliencia-pagos.md) · `feat/f4-resiliencia-pagos` |
| F5 | **Entradas y avisos.** Entrada con QR firmado y "Probar validación", correo en Mailpit con vista previa en la confirmación, y pantallas de confirmación y "Mis entradas" | F3 | Después de pagar, el comprador ve sus entradas con QR. El correo aparece en Mailpit una sola vez, aunque el mensaje se reentregue. La confirmación muestra la vista previa del correo. "Probar validación" responde "válida" y después "ya usada" *(2026-12-24: revisión final cerrada, correcciones integradas y recomendaciones aprobadas por el propietario; merge a `main` autorizado y hecho, commit `5b46513`.)* | en main | [plan](superpowers/plans/2026-12-21-f5-entradas-avisos.md) · `feat/f5-entradas-avisos` |
| F6 | **Modo demo.** Consola con la saga en 4 pasos, servicios, heartbeat, log en vivo (SSE) y botones "Hacer fallar pagos", "Lentitud" y "Vencer reserva ya". Fallas por comprador, con rate limit propio. `pnpm demo:redeliver`. Compras de invitados que vencen a los 30 min | F4, F5 | Con el modo demo activo, cada botón provoca su falla y la consola la muestra. La falla de un comprador no afecta a otro. Si la consola se cae, la compra sigue funcionando. Cada patrón de la tabla 6 del spec se puede provocar con su botón o su comando. Una compra de invitado con más de 30 min libera sus asientos y sus entradas dicen "Demo vencida" *(2026-12-24: plan aprobado por el propietario junto con sus 5 preguntas abiertas; rama creada y lote 0 en curso.)* *(2026-12-27: verificación completa en verde y merge local a `main` aprobado por el propietario.)* | en main | [plan](superpowers/plans/2026-12-24-f6-modo-demo.md) · `feat/f6-modo-demo` |
| F7 | **Medición y operación.** `/metrics`, Uptime Kuma, informe final de k6 "se abrió la venta" con la consulta de invariante y `pagos` con 2 réplicas | F6 | Hay un informe de k6 con fecha y hardware, y la consulta de invariante confirma que ningún asiento quedó en dos reservas. Uptime Kuma marca caído un servicio detenido. Con 2 réplicas, los cobros se reparten y la consola muestra el circuito de cada una | en curso | [plan](superpowers/plans/2026-12-27-f7-medicion-operacion.md) · `feat/f7-medicion-operacion` |
| F8 | **README y relato.** Diagrama, decisiones frente a un monolito, cómo correrlo, cómo provocar cada patrón, resultados medidos, historia de entrevista de 1 minuto y GIF o video de la demo | F7 | Alguien sin contexto clona el repo, sigue el README y ve la demo funcionando. Cada cifra del README sale del informe de F7 | pendiente | — |
| F9 | **Despliegue en el servidor OVH.** Subdominio con HTTPS, proxy de confianza, límites de contenedores, solo `web` y `gateway` expuestos, login fijo apagado y reinicio nocturno | F8 | La demo responde en el subdominio público y se reinicia sola cada noche. Fuera de `web` y `gateway`, nada del proyecto queda expuesto. Los límites contra el acaparamiento (construidos en F2 y F6) se comprueban ahí | pendiente | — |

<!-- Estados: pendiente | diseño | plan | en curso | integrada | en main | descartada.
     "integrada": todos sus lotes están en la rama de la funcionalidad; "en main": solo tras el merge autorizado.
     Una funcionalidad activa a la vez (diseño, plan o en curso), salvo que el propietario apruebe otra cosa.
     Claude actualiza el Estado y los enlaces al cambiar de fase. -->

F4 y F5 dependen solo de F3. Se hacen en ese orden, pero sus lotes pueden ir en paralelo si no tocan los mismos archivos.

Si el tiempo aprieta, se recorta en el orden de la [sección 16 del spec](superpowers/specs/2026-12-15-ticketera-mvp-design.md#16-decisiones-del-propietario), punto 1. Lo primero es F9, que pasa al plan B: local más GIF o video, ya incluido en F8.

## Fuera del MVP

- Panel de organizador: crear eventos, recintos y precios desde la interfaz.
- Varios recintos o planos con secciones y precios distintos.
- Pagos reales y correo real.
- Grafana o tracing distribuido (OpenTelemetry con Jaeger).
- Lista de espera para eventos agotados y reventa.
- Kubernetes, Kafka o varios servidores.
- Cuentas propias con registro y recuperación de contraseña.
