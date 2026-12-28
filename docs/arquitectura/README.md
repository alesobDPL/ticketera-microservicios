# Arquitectura

[Volver al inicio](../00-inicio.md) · [Decisiones](../decisiones/README.md) · [Criterios de desarrollo](criterios-desarrollo.md)

Monorepo de microservicios en TypeScript. El diagrama y la descripción de cada componente están en el [README](../../README.md#arquitectura).

- **Un servicio por dominio.** Los cinco que guardan datos tienen su base PostgreSQL y un usuario que no puede entrar a las de los demás. `web` habla solo con `gateway`.
- **HTTP para consultas y órdenes del comprador; RabbitMQ para el cobro y los efectos posteriores,** con outbox al publicar y consumidores idempotentes al recibir.
- **La compra es una saga orquestada en `reservas`,** con compensación si el pago se rechaza o llega tarde.
- **`pagos` protege la llamada a la pasarela** con timeout, reintentos y circuit breaker. Los cobros con falla a pedido usan un circuito aparte, para que no frenen las compras normales.
- **Cada servicio entra a RabbitMQ con su propio usuario**, con permisos solo sobre lo que publica y consume. No es un aislamiento completo: por cómo aplica RabbitMQ esos permisos, `pagos` y `reservas`, que pueden declarar colas o exchanges propios, podrían publicar fuera de sus claves si alguien ejecutara código dentro de ellos. `gateway`, el más expuesto, no puede.
- **En producción** (`compose.prod.yaml` e `infra/proxy/`) solo `web` es alcanzable, a través de un proxy HTTPS; el resto queda en una red sin salida a internet. La pila se reinicia y borra sus datos con `infra/prod/reset.sh`. Si el servidor ya tiene un proxy en los puertos 80 y 443, `web` publica un puerto solo en `127.0.0.1` (`compose.host-proxy.yaml`) y ese proxy usa `infra/proxy/sitio-caddy-existente.caddy`.
- **En un servidor compartido la demo no puede dañar lo demás:** todos sus contenedores van en `infra/prod/systemd/ticketera.slice` (una CPU y 256 MB de swap como máximo) con límite de memoria por servicio; `guard.sh` la reinicia, y si no basta la detiene, cuando falta disco; y `gateway` y `reservas` aplican topes por IP y globales de invitados, escrituras y asientos.
- **Redis** guarda la caché de disponibilidad, el rate limit y el modo de falla de cada comprador.

El detalle y las razones están en el diseño: [componentes y diagrama](../superpowers/specs/2026-12-15-ticketera-mvp-design.md) (secciones 4, 5 y 6) y organización del repositorio (sección 13).
