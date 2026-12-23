# ticketera-microservicios

Ticketera de eventos construida con microservicios (NestJS, RabbitMQ, PostgreSQL, Redis, Next.js): reservas, pagos y eventos con consistencia transaccional, sagas y mensajería entre servicios

## Estado actual · actualizado 2026-12-23

- **Fase:** implementación (F5 ya integró todos sus lotes; en revisión final). F1, F2 y F3 están en `main` y empujadas a `origin` (`aeed9d9`). F4 y F5 avanzan en paralelo, cada una en su propia rama, por instrucción directa del propietario. Implementador temporal: subagente Sonnet en lugar de Codex (sin cuota), autorizado por el propietario 2026-12-22 hasta que avise que Codex volvió o hasta terminar F4 y F5 (ver `CLAUDE.md`).
- **Funcionalidad activa (en esta rama):** F5 · Entradas y avisos. Plan escrito por el subagente Opus: [superpowers/plans/2026-12-21-f5-entradas-avisos.md](superpowers/plans/2026-12-21-f5-entradas-avisos.md) (Propuesto, 2026-12-21), con sus 6 lotes (0 a 5) **todos integrados** en `feat/f5-entradas-avisos`. El propietario autorizó avanzar F4 y F5 sin pedir su sí en cada paso, decidiendo Sonnet lo que haga falta y consultando solo las decisiones importantes al final (2026-12-21); esta rama avanza bajo esa autorización general, no bajo un "Aprobado" dado al plan paso a paso. **Sin merge ni commit a `main`** durante todo el trabajo. F4 avanza en paralelo en `feat/f4-resiliencia-pagos` (tip `1b15185`, lote 1 de 5 integrado); su estado detallado más allá del lote 1 está pendiente de revisar.
- **Lote en curso:** lote 5 del plan de F5 (Tarea 13/14: E57+E58), **último del plan**, integrado completo. F5 no tiene más lotes pendientes de implementación.
- **Último avance:** E57 (pruebas visuales de entradas) y E58 (E2E de entradas) integrados en `feat/f5-entradas-avisos` (tip `47532c7`). `pnpm test:all` volvió a marcar fallos en `test:int` de `services/entradas-avisos`, `services/reservas` y `services/pagos` (timeouts de Postgres/Testcontainers); diagnosticado y confirmado ambiental (tercera vez: E52, E56, E57/E58) re-ejecutando esos mismos `test:int` uno a la vez — los tres limpios (26/26, 57/57, 7/7). Ni E57 ni E58 tocan código de servicios. Documentado en `docs/privado` (commit `87b035f`). Lanzada la revisión final de la rama completa (subagente Opus) contra el spec y el plan de F5; en curso.
- **Bloqueos:** ninguno bloqueante. Flake ambiental confirmado y diagnosticado (ver arriba, ahora recurrente por tercera vez): `pnpm test:all`/`integrar-lote.ps1` no es fiable en esta máquina para `services/reservas`, `services/pagos`, `services/entradas-avisos` y `packages/messaging` `test:int` por la ejecución en paralelo de `pnpm -r`; pendiente de mencionar al propietario como mejora del entorno de pruebas (correrlos en serie o con concurrencia reducida), no de corregir ahora. 4 preguntas abiertas del plan de F5 (ver su sección "Preguntas abiertas"), a consolidar junto con las de F4 para el propietario al terminar ambas funcionalidades. Pendientes de menor prioridad: limpieza manual de carpetas físicas de worktrees ya integrados (`e16…`, `e26…`, `e46…`, `e53…` y otros); las 10 commits de `feat/f3-saga-pago` sin empujar a su propia rama remota (ya superadas por `main`); stack de Docker Compose de la verificación de E58 sin bajar (`docker compose down` pendiente).
- **Siguiente paso:** Sonnet — leer el dictamen de la revisión final de `feat/f5-entradas-avisos` (subagente Opus); sin hallazgos bloqueantes, `finishing-a-development-branch` (el merge a `main` sigue necesitando el sí explícito del propietario). En paralelo, revisar el estado real de F4 más allá de su lote 1 (lotes 2 a 4 de `docs/superpowers/plans/2026-12-21-f4-resiliencia-pagos.md`, solo presente en la rama `feat/f4-resiliencia-pagos`) para redactar y lanzar sus próximos encargos.
- **Última bitácora:** [2026-12-18-1900-redaccion-e33-e34](privado/bitacora/2026-12-18-1900-redaccion-e33-e34.md). Revisión final de F1: [docs/privado/fases-y-pruebas/revision-final-f1-esqueleto.md](privado/fases-y-pruebas/revision-final-f1-esqueleto.md) (Propuesto, 2026-12-16) — sin bloqueantes; sus 2 hallazgos importantes y 3 menores corregidos y aceptados en E8 (`138a9ff`). Revisión final de F2: [docs/privado/fases-y-pruebas/revision-final-f2-invitado-retencion.md](privado/fases-y-pruebas/revision-final-f2-invitado-retencion.md) (Propuesto, 2026-12-17) — B1 e I1 corregidos e integrados en E22; I2 pendiente de anotar para el diseño de F4; M1-M3 y M5/M6 pendientes de decisión del propietario. Revisión final de F3: [docs/privado/fases-y-pruebas/revision-final-f3-saga-pago.md](privado/fases-y-pruebas/revision-final-f3-saga-pago.md) (Aprobado 2026-12-21).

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
| E16 · `reservas`, barrido de vencidas (F2 lote 3) | 3 | integrado | — |
| E17 · `web`, componentes del plano (F2 lote 3) | 3 | integrado | — |
| E18 · `web`, pantalla Evento/plano (F2 lote 4) | 4 | integrado | — |
| E19 · `reservas` en compose + `smoke:f2` (F2 lote 4) | 4 | integrado | — |
| E20 · k6, retención/invariante (F2 lote 4) | 4 | integrado | — |
| E21 · `web`, E2E de reservación (F2 lote 5) | 5 | integrado | — |
| E22 · correcciones de la revisión final de F2 (B1+I1) | — | integrado | — |
| E23 · contratos de F3 (lote 0) | 0 | integrado | — |
| E24 · paquetes nuevos, mensajería y dependencias (F3 lote 0) | 0 | integrado | — |
| E25 · `messaging`, outbox/relé/consumidor (F3 lote 1) | 1 | integrado | — |
| E26 · `reservas`, migración `0002` e invariante (F3 lote 1) | 1 | integrado | — |
| E27 · `pasarela-simulada` (F3 lote 1) | 1 | integrado | — |
| E28 · corrección, transform de Jest (`reservas`) | — | integrado | — |
| E29 · corrección, transform de Jest (`gateway`) | — | integrado | — |
| E30 · `reservas`, pagar/retomar con pago en curso (F3 lote 2) | 2 | integrado | — |
| E31 · `pagos`, cobrar (F3 lote 2) | 2 | integrado | — |
| E32 · `gateway`, pagar/modo de falla (F3 lote 2) | 2 | integrado | — |
| E33 · `reservas`, resultado de pago/barrido (F3 lote 3) | 3 | integrado | — |
| E34 · `web`, pagar (simulado) en el plano (F3 lote 3) | 3 | integrado | — |
| E35 · `web`, página de pago (F3 lote 4) | 4 | integrado | — |
| E36 · `pagos` en compose + `smoke:f3` (F3 lote 4) | 4 | integrado | — |
| E37 · `web`, E2E de compra (F3 lote 5) | 5 | integrado | — |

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
