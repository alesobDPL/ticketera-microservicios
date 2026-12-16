# ticketera-microservicios

Ticketera de eventos construida con microservicios (NestJS, RabbitMQ, PostgreSQL, Redis, Next.js) para mostrar y explicar patrones de sistemas distribuidos con un caso real y medido

## Estado actual · actualizado 2026-12-16

- **Fase:** implementación
- **Funcionalidad activa:** F2 · Invitado demo, plano y retención, con plan aprobado (spec: [diseño del MVP](superpowers/specs/2026-12-15-ticketera-mvp-design.md) con sus ampliaciones de F2 · plan: [F2](superpowers/plans/2026-12-16-f2-invitado-retencion.md), 13 tareas en 6 lotes). Rama de la funcionalidad: `feat/f2-invitado-retencion` (creada desde `main` en `76d4047`). F1 está en `main`.
- **Lote en curso:** 1 (tareas 2 `eventos`, 3 `reservas` base/esquema/seed y 4 `gateway` usuarios/sesión/rate-limit, en paralelo).
- **Último avance:** propietario decidió las 3 entregas del lote 1 según lo recomendado (E10 y E12 devueltos en ronda 2; E11 aceptado). E10 y E12 ya entregaron su ronda 2 y Claude las auditó y verificó de forma independiente en los worktrees (`test:int` con Testcontainers, `docker build` y carga de Argon2 en la imagen, donde el sandbox de Codex no tuvo Docker): ambas 100% verdes y dentro del alcance acordado. Claude recomienda aceptar ambas.
- **Bloqueos:** ninguno. Nota: un worktree creado por el sandbox de una cuenta de Codex no lo puede escribir el sandbox de otra. Al cambiar de cuenta, hay que recrear el worktree desde su rama. Nota para futuros encargos: con pnpm 12, cualquier dependencia nueva con build nativo exige que `pnpm-workspace.yaml` (`allowBuilds`) esté en Permitidos del encargo que la instala.
- **Siguiente paso:** propietario — decidir aceptar E10 y E12 (ronda 2, como recomienda Claude). Con los 3 encargos aceptados, integrar el lote 1 (`integrar-lote.ps1`), tras re-verificar también `reservas` (`test:int`/`docker build`, pendiente por el mismo motivo de Docker en el sandbox de Codex).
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
| E9 · contratos, dependencias y esqueleto de `reservas` | 0 | integrado | — |
| E10 · `eventos`, detalle del evento y timeouts | 1 | entregado (ronda 2) | propietario: aceptar |
| E11 · `reservas`, servicio base, esquema y seed | 1 | aceptado | esperar E10/E12 para integrar el lote |
| E12 · `gateway`, usuarios, sesión y rate limit | 1 | entregado (ronda 2) | propietario: aceptar |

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
