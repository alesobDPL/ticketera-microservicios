# ticketera-microservicios

Ticketera de eventos construida con microservicios (NestJS, RabbitMQ, PostgreSQL, Redis, Next.js) para mostrar y explicar patrones de sistemas distribuidos con un caso real y medido

## Estado actual · actualizado 2026-12-16

- **Fase:** implementación
- **Funcionalidad activa:** F2 · Invitado demo, plano y retención, en diseño (spec vigente: [diseño del MVP](superpowers/specs/2026-12-15-ticketera-mvp-design.md), que ya cubre casi todo F2; sin plan todavía). F1 está en `main`.
- **Lote en curso:** ninguno.
- **Último avance:** diseño de F2 aprobado el 2026-12-16 (`1e6524b`): rate limit por `userId` o IP (según `TRUST_PROXY`), timeouts de PostgreSQL (`lock_timeout` 1 s, `statement_timeout` 2 s en `reservas`), alcance de `services/reservas` en F2 (sin `outbox` ni RabbitMQ, que llegan en F3), `gateway` pasa a `reservas` la copia del catálogo, y F2 llena los chips de disponibilidad.
- **Bloqueos:** ninguno. Nota: un worktree creado por el sandbox de una cuenta de Codex no lo puede escribir el sandbox de otra. Al cambiar de cuenta, hay que recrear el worktree desde su rama.
- **Siguiente paso:** escribir el plan de F2 (`superpowers:writing-plans`) → subagente Opus. El propietario lo aprueba.
- **Última bitácora:** ninguna todavía. Revisión final: [docs/privado/fases-y-pruebas/revision-final-f1-esqueleto.md](privado/fases-y-pruebas/revision-final-f1-esqueleto.md) (Propuesto, 2026-12-16) — sin bloqueantes; sus 2 hallazgos importantes y 3 menores corregidos y aceptados en E8 (`138a9ff`).

| Encargo | Lote | Estado | Siguiente paso |
| --- | --- | --- | --- |
| E1 · base del monorepo | 0 | integrado | — |
| E2 · dependencias de los servicios | 1 | integrado | — |
| E3 · infraestructura en compose | 2 | integrado | — |
| E4 · servicio eventos | 2 | integrado | — |
| E5 · servicio gateway | 2 | integrado | — |
| E6 · web, página de inicio | 3 | integrado | — |
| E7 · comprobación de la pila | 3 | integrado | — |
| E8 · correcciones de la revisión final | — | integrado | — |

<!-- Fases: descubrimiento | diseño | plan | implementación | revisión | despliegue.
     Este bloque es el índice; el detalle de cada encargo vive en su Seguimiento (docs/privado/encargos/).
     Mantenerlo en unas 20 líneas. Repo público: si es público, sin datos sensibles aquí. -->

## Mapa de la documentación

| Carpeta | Contenido | ¿Va a GitHub? |
| --- | --- | --- |
| [hoja-de-ruta.md](hoja-de-ruta.md) | Funcionalidades en orden, con su estado: cuánto falta para terminar | Sí |
| [arquitectura/](arquitectura/README.md) | Visión general, convenciones y [criterios de desarrollo](arquitectura/criterios-desarrollo.md) | Sí |
| [decisiones/](decisiones/README.md) | Un ADR por decisión de arquitectura | Sí |
| [superpowers/specs/](superpowers/specs/README.md) | Diseños (brainstorming) | Sí |
| [superpowers/plans/](superpowers/plans/README.md) | Planes de implementación con lotes (writing-plans) | Sí |
| [privado/](privado/README.md) | Bitácora, encargos y sus ejecuciones, pruebas, infraestructura y producto | No: repo git propio |

## Estado de las decisiones

- **Pendiente:** no hay decisión; no usarla como requisito.
- **Propuesto:** alternativa presentada, sin aprobación.
- **Aprobado:** acuerdo explícito del propietario, con fecha y contexto.
