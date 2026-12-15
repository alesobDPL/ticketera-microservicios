# ticketera-microservicios

Ticketera de eventos construida con microservicios (NestJS, RabbitMQ, PostgreSQL, Redis, Next.js) para mostrar y explicar patrones de sistemas distribuidos con un caso real y medido

## Estado actual · actualizado 2026-12-15

- **Fase:** implementación
- **Funcionalidad activa:** F1 · Esqueleto que corre (spec: [diseño del MVP](superpowers/specs/2026-12-15-ticketera-mvp-design.md) · plan: [F1](superpowers/plans/2026-12-15-f1-esqueleto.md) · rama: `feat/esqueleto`)
- **Lote en curso:** 1 (T3b: dependencias de `eventos` y `gateway`), listo para lanzar. Después, el lote 2 (T4 · T5 · T6) en paralelo.
- **Último avance:** corrección del plan aprobada el 2026-12-15: nuevo lote 1 con las dependencias que faltaban a los servicios; T4 a T6 pasan al lote 2 y T7 y T8 al lote 3. Encargos E2 a E5 redactados y comprobados.
- **Bloqueos:** ninguno. El sandbox de Codex no tiene red: cada encargo lleva su almacén de pnpm dentro del worktree y se instala sin red.
- **Siguiente paso:** lanzar E2: preparar el worktree (`enviar-encargo.ps1 -SoloPreparar`), llenar su `.pnpm-store` y lanzar → Sonnet.
- **Última bitácora:** ninguna todavía.

| Encargo | Lote | Estado | Siguiente paso |
| --- | --- | --- | --- |
| E1 · base del monorepo | 0 | integrado | — |
| E2 · dependencias de los servicios | 1 | listo | preparar, llenar el almacén y lanzar |
| E3 · infraestructura en compose | 2 | en espera de E2 | lanzar cuando E2 esté integrado |
| E4 · servicio eventos | 2 | en espera de E2 | lanzar cuando E2 esté integrado |
| E5 · servicio gateway | 2 | en espera de E2 | lanzar cuando E2 esté integrado |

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
