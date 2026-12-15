# ticketera-microservicios

Ticketera de eventos construida con microservicios (NestJS, RabbitMQ, PostgreSQL, Redis, Next.js) para mostrar y explicar patrones de sistemas distribuidos con un caso real y medido

## Estado actual · actualizado 2026-12-15

- **Fase:** implementación
- **Funcionalidad activa:** F1 · Esqueleto que corre (spec: [diseño del MVP](superpowers/specs/2026-12-15-ticketera-mvp-design.md) · plan: [F1](superpowers/plans/2026-12-15-f1-esqueleto.md) · rama: `feat/esqueleto`)
- **Lote en curso:** 2 (T4 · T5 · T6), lanzado en paralelo el 2026-12-15. El lote 1 (T3b) está integrado.
- **Último avance:** E5 integrado en `feat/esqueleto` el 2026-12-15 (punta `3733d76`). E4 relanzado con la cuenta de Codex por defecto: entregado y auditado en `7747133`. Claude lo verificó entero en un clon limpio, con Docker incluido, y recomienda aceptarlo. La ronda 1 de E3 volvió bloqueada sin cambios.
- **Bloqueos:** el sandbox de la cuenta por defecto no puede escribir los archivos de los worktrees de E3 y E4, porque los creó el sandbox de la otra cuenta (ACL). Por eso la ronda 1 de E3 no aplicó cambios. Hay tres opciones, pendientes del propietario: esperar la cuota de la otra cuenta (18:48), recrear los worktrees desde sus ramas, o ajustar las ACL.
- **Siguiente paso:** el propietario decide si acepta E4 y cómo desbloquear E3 → propietario.
- **Última bitácora:** ninguna todavía.

| Encargo | Lote | Estado | Siguiente paso |
| --- | --- | --- | --- |
| E1 · base del monorepo | 0 | integrado | — |
| E2 · dependencias de los servicios | 1 | integrado | — |
| E3 · infraestructura en compose | 2 | entregado bloqueado (ronda 1) | propietario: elegir desbloqueo |
| E4 · servicio eventos | 2 | entregado, auditado | propietario: aceptar o devolver |
| E5 · servicio gateway | 2 | integrado | — |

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
