# ticketera-microservicios

Ticketera de eventos construida con microservicios (NestJS, RabbitMQ, PostgreSQL, Redis, Next.js) para mostrar y explicar patrones de sistemas distribuidos con un caso real y medido

## Estado actual · actualizado 2026-12-15

- **Fase:** implementación
- **Funcionalidad activa:** F1 · Esqueleto que corre (spec: [diseño del MVP](superpowers/specs/2026-12-15-ticketera-mvp-design.md) · plan: [F1](superpowers/plans/2026-12-15-f1-esqueleto.md) · rama: `feat/esqueleto`)
- **Lote en curso:** 0 (un encargo: tareas 1 a 3 del plan)
- **Último avance:** spec y hoja de ruta Aprobados 2026-12-15; plan de F1 Aprobado 2026-12-15; encargo E1 listo.
- **Bloqueos:** ninguno.
- **Siguiente paso:** lanzar lote 0 (E1) → Sonnet.
- **Última bitácora:** ninguna todavía.

| Encargo | Lote | Estado | Siguiente paso |
| --- | --- | --- | --- |
| E1 · base del monorepo | 0 | listo | lanzar con `enviar-encargo.ps1` |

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
