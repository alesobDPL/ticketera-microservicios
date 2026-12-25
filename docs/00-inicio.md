# ticketera-microservicios

Ticketera de eventos construida con microservicios (NestJS, RabbitMQ, PostgreSQL, Redis, Next.js): reservas, pagos y eventos con consistencia transaccional, sagas y mensajería entre servicios

## Estado actual · actualizado 2026-12-24

- **Fase:** implementación. F1-F5 están en `main` y en `origin` (push ya autorizado y realizado por el propietario). **F6 · Modo demo** está en curso: spec sin pasos previos (el subagente Opus escribió directamente el plan) y plan **Aprobado (2026-12-24)** por el propietario, junto con sus 5 preguntas abiertas — ver [2026-12-24-f6-modo-demo.md](superpowers/plans/2026-12-24-f6-modo-demo.md). Rama `feat/f6-modo-demo` creada desde `main` (commit `1bd0ac4`: plan committeado). Implementador temporal: subagente Sonnet en lugar de Codex (sin cuota), autorizado por el propietario 2026-12-22 — **vigente hasta que el propietario avise que Codex volvió**, ver `CLAUDE.md`. El propietario confirmó el 2026-12-24 que esta excepción sigue para F6 y en adelante, sin atarse a terminar ninguna fase en particular.
- **F4 · Resiliencia de pagos** (en `main`): los 5 lotes del plan integrados; revisión final del subagente Opus con 1 crítico y 6 importantes, todos corregidos e integrados (E69, E70) y auditados por Sonnet. Las 7 preguntas abiertas del plan y las recomendaciones de la revisión quedaron **Aprobadas por el propietario (2026-12-24)**: ver [revision-final-f4-resiliencia-pagos.md](privado/revision-final-f4-resiliencia-pagos.md) § "Aprobación del propietario". M1-M10 (menores) se posponen como deuda.
- **F5 · Entradas y avisos** (en `main`): los 6 lotes del plan integrados; revisión final con 4 bloqueantes, todos corregidos e integrados (E59, E60, E61) y auditados por Sonnet. Checklist de cierre en verde. Decisiones y recomendaciones **Aprobadas por el propietario (2026-12-24)**: ver [revision-final-f5-entradas-avisos.md](privado/fases-y-pruebas/revision-final-f5-entradas-avisos.md) § "Aprobación del propietario".
- **Lote en curso:** F6, lote 0 (contratos y dependencias) **integrado** en `feat/f6-modo-demo` (commit `743eb98`). Encargos **E73** (Tarea 1: `packages/contracts`) y **E74** (Tarea 2: dependencias/imágenes/Jest de `gateway`, `eventos`, `pasarela-simulada`) implementados (subagente Sonnet, excepción vigente), auditados por Sonnet sin hallazgos y marcados `integrado`. Pruebas del conjunto (`pnpm install --frozen-lockfile && pnpm build && pnpm typecheck && pnpm lint && pnpm test`) en verde. Lote 1 **redactado y listo** para lanzar: **E75** (Tarea 3: telemetría de demo en `packages/messaging`), **E76** (Tarea 4: modo demo/stream en el cliente de `apps/web`, sin interfaz) y **E77** (Tarea 5: `reservas`, "Vencer reserva ya" y vencimiento de compras de invitados) — sin archivos en común entre sí.
- **Último avance:** redactados los 3 encargos del lote 1 de F6 (E75, E76, E77), estado `listo`. Siguiente: lanzarlos en paralelo (subagente Sonnet, excepción vigente) y auditarlos.
- **Bloqueos:** ninguno de flujo. Sigue vigente el flake ambiental ya diagnosticado (E52, E56, E57/E58): correr los `test:int` de `services/reservas`, `services/pagos`, `services/entradas-avisos` y `packages/messaging` de a uno, no con `pnpm -r` en paralelo. Recomendación de proceso (no bloqueante): que `test:visual` dependa del build raíz (`pnpm build`) en vez de un `pnpm --filter @ticketera/web build` aislado. Pendiente, cuando llegue F9: el orden de despliegue pagos-antes-que-reservas que señala la revisión de F4.
- **Siguiente paso:** Sonnet — lanzar E75, E76 y E77 (preparar worktree/rama y delegar en un subagente Sonnet, excepción vigente), auditar cada entrega de forma independiente.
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
