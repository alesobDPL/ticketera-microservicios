# ticketera-microservicios

Ticketera de eventos construida con microservicios (NestJS, RabbitMQ, PostgreSQL, Redis, Next.js): reservas, pagos y eventos con consistencia transaccional, sagas y mensajería entre servicios

## Estado actual · actualizado 2026-12-17

- **Fase:** implementación
- **Funcionalidad activa:** F3 · Saga básica de pago (depende de F2, ya en `main`). F1 y F2 están en `main`. Rama `feat/f3-saga-pago` creada desde `main`, con spec y plan commiteados.
- **Lote en curso:** lote 1 (E25 · E26 · E27: `packages/messaging`, `reservas` migración `0002`/invariante, `pasarela-simulada`) integrado en `feat/f3-saga-pago`, junto con dos encargos de corrección (E28 · E29: transform de Jest para `promise-breaker` en `reservas` y `gateway`). Punta en `213a855`, `pnpm test:all` en verde (incluida la integración de `reservas` 43/43 y `gateway` 36/36). Sigue lote 2 (Tareas 6-8): `reservas` pagar/retomar, `pagos`, `gateway` pagar/modo de falla.
- **Último avance:** E28 y E29 auditados de forma independiente (diff, typecheck, pruebas unitarias y de integración re-ejecutadas en cada worktree) y aceptados; integrados junto con E25-E27 en `feat/f3-saga-pago` con `integrar-lote.ps1`, con `pnpm test:all` en verde en `213a855`. Worktrees de E28/E29 (ya fusionados) limpiados del disco tras un fallo de ruta larga de Windows en `git worktree remove` (se resolvió con `robocopy /MIR` a un directorio vacío). Estado de F3 sigue `en curso` en `docs/hoja-de-ruta.md`.
- **Bloqueos:** ninguno. Pendiente pedir al propietario el sí para empujar la rama a `origin` y, más adelante, el merge de `feat/f3-saga-pago` a `main`.
- **Siguiente paso:** redactar los encargos del lote 2 (E30 · E31 · E32, Tareas 6-8) desde el plan → Sonnet.
- **Última bitácora:** ninguna todavía. Revisión final de F1: [docs/privado/fases-y-pruebas/revision-final-f1-esqueleto.md](privado/fases-y-pruebas/revision-final-f1-esqueleto.md) (Propuesto, 2026-12-16) — sin bloqueantes; sus 2 hallazgos importantes y 3 menores corregidos y aceptados en E8 (`138a9ff`). Revisión final de F2: [docs/privado/fases-y-pruebas/revision-final-f2-invitado-retencion.md](privado/fases-y-pruebas/revision-final-f2-invitado-retencion.md) (Propuesto, 2026-12-17) — B1 e I1 corregidos e integrados en E22; I2 pendiente de anotar para el diseño de F4; M1-M3 y M5/M6 pendientes de decisión del propietario.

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
