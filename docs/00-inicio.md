# ticketera-microservicios

Ticketera de eventos construida con microservicios (NestJS, RabbitMQ, PostgreSQL, Redis, Next.js) para mostrar y explicar patrones de sistemas distribuidos con un caso real y medido

## Estado actual · actualizado 2026-12-16

- **Fase:** implementación
- **Funcionalidad activa:** F1 · Esqueleto que corre (spec: [diseño del MVP](superpowers/specs/2026-12-15-ticketera-mvp-design.md) · plan: [F1](superpowers/plans/2026-12-15-f1-esqueleto.md) · rama: `feat/esqueleto`)
- **Lote en curso:** 3 (T7 · T8). E7 está aceptado. E6 volvió a Codex en ronda 1. Los lotes 0, 1 y 2 están integrados.
- **Último avance:** E6 entregado y auditado el 2026-12-15 (`7a42279`). Pasan test, lint, typecheck, las 8 capturas, docker build y e2e sobre compose. Falla el `pnpm build` de la raíz en Windows (H1: la salida standalone da EPERM con los symlinks). Además, el divisor del pie de tarjeta queda desalineado cuando la tarjeta no tiene chip (H2). El 2026-12-16 el propietario devolvió E6 en ronda 1 y aprobó el standalone condicional (H1). E7 (`ab2509e`): `pnpm smoke` da `SMOKE F1 OK`; el propietario lo aceptó el 2026-12-16.
- **Bloqueos:** ninguno. Nota: un worktree creado por el sandbox de una cuenta de Codex no lo puede escribir el sandbox de otra. Al cambiar de cuenta, hay que recrear el worktree desde su rama.
- **Siguiente paso:** esperar a Codex (E6 ronda 1); luego auditar E6 → Sonnet. Con E6 aceptado, integrar E6 y E7 → Sonnet.
- **Última bitácora:** ninguna todavía.

| Encargo | Lote | Estado | Siguiente paso |
| --- | --- | --- | --- |
| E1 · base del monorepo | 0 | integrado | — |
| E2 · dependencias de los servicios | 1 | integrado | — |
| E3 · infraestructura en compose | 2 | integrado | — |
| E4 · servicio eventos | 2 | integrado | — |
| E5 · servicio gateway | 2 | integrado | — |
| E6 · web, página de inicio | 3 | devuelto, ronda 1 con Codex | esperar a Codex; luego auditar |
| E7 · comprobación de la pila | 3 | aceptado | integrar junto con E6 |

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
