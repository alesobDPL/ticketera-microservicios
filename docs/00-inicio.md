# ticketera-microservicios

Ticketera de eventos construida con microservicios (NestJS, RabbitMQ, PostgreSQL, Redis, Next.js) para mostrar y explicar patrones de sistemas distribuidos con un caso real y medido

## Estado actual · actualizado 2026-12-17

- **Fase:** implementación
- **Funcionalidad activa:** F2 · Invitado demo, plano y retención, con plan aprobado (spec: [diseño del MVP](superpowers/specs/2026-12-15-ticketera-mvp-design.md) con sus ampliaciones de F2 · plan: [F2](superpowers/plans/2026-12-16-f2-invitado-retencion.md), 13 tareas en 6 lotes). Rama `feat/f2-invitado-retencion` creada desde `main`. F1 está en `main`.
- **Lote en curso:** lote 2 (tareas 5-7) integrado; lote 3 (tareas 8-9) por redactar.
- **Último avance:** lote 2 integrado en `feat/f2-invitado-retencion` (`b35591c`): E13 `reservas` (plano/conteos/retener/retomar/soltar), E14 `gateway` (detalle/plano/chips/proxy de reservas, 2 rondas por H1) y E15 `web` (sesión/login/`TopBar`). H2 de E14 (503 en `isolation.int.test.ts` por faltar las rutas de E13 en su worktree aislado) se reverificó al integrar: resuelto, `pnpm test:all` OK. Revisión visual del lote (`pnpm --filter @ticketera/web test:visual`, obligatoria por tocar `web` vía E15): 16/16 OK, sin regresiones.
- **Bloqueos:** ninguno.
- **Siguiente paso:** redactar y lanzar los encargos del lote 3 (tarea 8: `reservas` barrido de vencidas; tarea 9: `gateway`/`web` componentes del plano) → Sonnet.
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
| E9 · contratos, dependencias y esqueleto de `reservas` (F2 lote 0) | 0 | integrado | — |
| E10 · `eventos`, detalle y timeouts (F2 lote 1) | 1 | integrado | — |
| E11 · `reservas`, esquema base y seed (F2 lote 1) | 1 | integrado | — |
| E12 · `gateway`, usuarios, sesión y rate limit (F2 lote 1) | 1 | integrado | — |
| E13 · `reservas`, plano/conteos/retener/retomar/soltar (F2 lote 2) | 2 | integrado | — |
| E14 · `gateway`, detalle/plano/chips/proxy de reservas (F2 lote 2) | 2 | integrado | — |
| E15 · `web`, sesión/login/`TopBar` (F2 lote 2) | 2 | integrado | — |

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
