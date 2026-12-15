# ticketera-microservicios

Ticketera de eventos construida con microservicios (NestJS, RabbitMQ, PostgreSQL, Redis, Next.js) para mostrar y explicar patrones de sistemas distribuidos con un caso real y medido

## Estado actual · actualizado 2026-12-15

- **Fase:** implementación
- **Funcionalidad activa:** F1 · Esqueleto que corre (spec: [diseño del MVP](superpowers/specs/2026-12-15-ticketera-mvp-design.md) · plan: [F1](superpowers/plans/2026-12-15-f1-esqueleto.md) · rama: `feat/esqueleto`)
- **Lote en curso:** 2 (T4 · T5 · T6) en paralelo, por lanzar. El lote 1 (T3b) está integrado.
- **Último avance:** E2 integrado en `feat/esqueleto` el 2026-12-15 (punta `b95f232`), con build, test:all, lint y typecheck en verde. El lockfile lo regeneró el propietario fuera del sandbox.
- **Bloqueos:** dentro del sandbox de Codex, pnpm falla con `ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK` aunque la config da red y escritura en la carpeta de locks. E3 a E5 necesitan instalar y probar dentro del sandbox.
- **Siguiente paso:** resolver cómo instala pnpm dentro del sandbox y lanzar E3, E4 y E5 → Sonnet, con el propietario si hay que cambiar la config de Codex.
- **Última bitácora:** ninguna todavía.

| Encargo | Lote | Estado | Siguiente paso |
| --- | --- | --- | --- |
| E1 · base del monorepo | 0 | integrado | — |
| E2 · dependencias de los servicios | 1 | integrado | — |
| E3 · infraestructura en compose | 2 | en espera | lanzar cuando pnpm funcione en el sandbox |
| E4 · servicio eventos | 2 | en espera | lanzar cuando pnpm funcione en el sandbox |
| E5 · servicio gateway | 2 | en espera | lanzar cuando pnpm funcione en el sandbox |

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
