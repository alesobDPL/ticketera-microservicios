# ticketera-microservicios

Ticketera de eventos construida con microservicios (NestJS, RabbitMQ, PostgreSQL, Redis, Next.js): reservas, pagos y eventos con consistencia transaccional, sagas y mensajería entre servicios

## Estado actual · actualizado 2026-12-21

- **Fase:** implementación (F3 integrada en `main`, a falta del push a `origin`)
- **Funcionalidad activa:** ninguna abierta. F1, F2 y F3 están en `main` (merge fast-forward de `feat/f3-saga-pago`, punta `330339d`, sin commit de merge). F4 · Resiliencia de pagos es la siguiente funcionalidad (depende solo de F3); no iniciada.
- **Lote en curso:** ninguno. Los 5 lotes y las 13 tareas del plan de F3 (E23–E37) quedaron integrados y, tras el merge, el checklist completo (`install`, `typecheck`, `lint`, `test`) se volvió a correr sobre `main` y sigue en verde; `test:all`/`test:visual`/`load:hold`/`smoke:f2`/`smoke:f3`/`test:e2e` ya habían quedado en verde sobre la misma punta antes del merge (fast-forward, árbol idéntico).
- **Último avance:** el propietario aprobó la revisión final de F3 y sus 4 puntos de decisión (2026-12-21) — [docs/privado/fases-y-pruebas/revision-final-f3-saga-pago.md](privado/fases-y-pruebas/revision-final-f3-saga-pago.md) (Aprobado 2026-12-21): riesgo de cobro sin asiento aceptado hasta F4, comportamiento de aprobación tardía sin cambios, deuda H1–H3 como primer encargo de F4, y sí para el merge. Hecho el merge local (`--ff-only`, sin conflictos) de `feat/f3-saga-pago` a `main` y actualizada esta hoja de ruta.
- **Bloqueos:** confirmación del propietario antes del `git push` de `main` a `origin` (y, por separado, qué hacer con las 10 commits de `feat/f3-saga-pago` aún no empujadas a su propia rama remota). Pendientes de menor prioridad: limpieza manual de las carpetas físicas de `ticketera-microservicios-wt/e30-…`, `e31-…` y `e32-…`; limpieza de los worktrees de E33–E37 ya integrados.
- **Siguiente paso:** propietario — confirmar el push de `main` a `origin`; luego, diseño de F4 (subagente Opus).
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
