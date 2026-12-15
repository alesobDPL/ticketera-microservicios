# ticketera-microservicios

Ticketera de eventos construida con microservicios (NestJS, RabbitMQ, PostgreSQL, Redis, Next.js) para mostrar y explicar patrones de sistemas distribuidos con un caso real y medido

## Estado actual · actualizado 2026-12-15

- **Fase:** implementación
- **Funcionalidad activa:** F1 · Esqueleto que corre (spec: [diseño del MVP](superpowers/specs/2026-12-15-ticketera-mvp-design.md) · plan: [F1](superpowers/plans/2026-12-15-f1-esqueleto.md) · rama: `feat/esqueleto`)
- **Lote en curso:** 2 (T4 · T5 · T6), lanzado en paralelo el 2026-12-15. El lote 1 (T3b) está integrado.
- **Último avance:** E5 aceptado e integrado en `feat/esqueleto` el 2026-12-15 (punta `3733d76`), con test:all en verde. E3 devuelto en ronda 1 (healthchecks de compose y timeout de la prueba de aislamiento).
- **Bloqueos:** Codex sin cuota hasta las 18:48 del 2026-12-15, así que E4 está pausado y la ronda 1 de E3 espera. Dentro del sandbox de Codex, `pnpm install` falla con `ERR_PNPM_STORE_DIR_OPEN_OPERATION_LOCK`; el rodeo es preinstalar `node_modules` en los worktrees. Corrección de la configuración del sandbox: Propuesta, pendiente del sí del propietario.
- **Siguiente paso:** cuando Codex tenga cuota y el propietario lo diga, relanzar E4 y la ronda 1 de E3 → Sonnet.
- **Última bitácora:** ninguna todavía.

| Encargo | Lote | Estado | Siguiente paso |
| --- | --- | --- | --- |
| E1 · base del monorepo | 0 | integrado | — |
| E2 · dependencias de los servicios | 1 | integrado | — |
| E3 · infraestructura en compose | 2 | devuelto (ronda 1) | relanzar cuando haya cuota |
| E4 · servicio eventos | 2 | pausado por cuota | relanzar cuando haya cuota |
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
