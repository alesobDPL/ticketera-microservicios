# ticketera-microservicios

Ticketera de eventos construida con microservicios (NestJS, RabbitMQ, PostgreSQL, Redis, Next.js): reservas, pagos y eventos con consistencia transaccional, sagas y mensajería entre servicios

## Estado actual · actualizado 2026-12-27

- **Fase:** implementación. F1-F5 están en `main` y en `origin` (push ya autorizado y realizado por el propietario). **F6 · Modo demo** está en curso: spec sin pasos previos (el subagente Opus escribió directamente el plan) y plan **Aprobado (2026-12-24)** por el propietario, junto con sus 5 preguntas abiertas — ver [2026-12-24-f6-modo-demo.md](superpowers/plans/2026-12-24-f6-modo-demo.md). Rama `feat/f6-modo-demo` creada desde `main` (commit `1bd0ac4`: plan committeado). Implementador temporal: subagente Sonnet en lugar de Codex (sin cuota), autorizado por el propietario 2026-12-22 — **vigente hasta que el propietario avise que Codex volvió**, ver `CLAUDE.md`. El propietario confirmó el 2026-12-24 que esta excepción sigue para F6 y en adelante, sin atarse a terminar ninguna fase en particular.
- **F4 · Resiliencia de pagos** (en `main`): los 5 lotes del plan integrados; revisión final del subagente Opus con 1 crítico y 6 importantes, todos corregidos e integrados (E69, E70) y auditados por Sonnet. Las 7 preguntas abiertas del plan y las recomendaciones de la revisión quedaron **Aprobadas por el propietario (2026-12-24)**: ver [revision-final-f4-resiliencia-pagos.md](privado/revision-final-f4-resiliencia-pagos.md) § "Aprobación del propietario". M1-M10 (menores) se posponen como deuda.
- **F5 · Entradas y avisos** (en `main`): los 6 lotes del plan integrados; revisión final con 4 bloqueantes, todos corregidos e integrados (E59, E60, E61) y auditados por Sonnet. Checklist de cierre en verde. Decisiones y recomendaciones **Aprobadas por el propietario (2026-12-24)**: ver [revision-final-f5-entradas-avisos.md](privado/fases-y-pruebas/revision-final-f5-entradas-avisos.md) § "Aprobación del propietario".
- **Lote en curso:** F6, lotes 0 a 6 integrados en `feat/f6-modo-demo`, más **E93** (aceptado e integrado el 2026-12-27). **E94** (`smoke:f3` espera al cortacircuitos) auditado, sin decidir.
- **Último avance:** (2026-12-27) verificación completa en el equipo nuevo (Linux): pila desde cero sana, `test:int` 339/339, `smoke:f2`, `f4`, `f5` y `f6` OK; `smoke:f3` OK solo con E94. El propietario **aprobó el 2026-12-27 el merge local a `main`** si la verificación queda en verde (con ello acepta E73 y E74). La rama `fix/estabilidad-pruebas-carga` (`ef87fd1`) sigue **sin integrar**.
- **Bloqueos:** ninguno para F6. En este equipo no hay PowerShell: los scripts del flujo no corren y los pasos se hacen a mano. Pendiente, cuando llegue F9: el orden de despliegue pagos-antes-que-reservas que señala la revisión de F4.
- **Siguiente paso:** **propietario:** decidir E94. Si lo acepta: integrarlo y hacer el merge local de F6 a `main` (ya aprobado). El push a `origin` se pide aparte.
- **Última bitácora:** [2026-12-27-f6-verificacion-linux](privado/bitacora/2026-12-27-f6-verificacion-linux.md). Revisión final de F1: [docs/privado/fases-y-pruebas/revision-final-f1-esqueleto.md](privado/fases-y-pruebas/revision-final-f1-esqueleto.md) (Propuesto, 2026-12-16) — sin bloqueantes; sus 2 hallazgos importantes y 3 menores corregidos y aceptados en E8 (`138a9ff`). Revisión final de F2: [docs/privado/fases-y-pruebas/revision-final-f2-invitado-retencion.md](privado/fases-y-pruebas/revision-final-f2-invitado-retencion.md) (Propuesto, 2026-12-17) — B1 e I1 corregidos e integrados en E22; I2 pendiente de anotar para el diseño de F4; M1-M3 y M5/M6 pendientes de decisión del propietario. Revisión final de F3: [docs/privado/fases-y-pruebas/revision-final-f3-saga-pago.md](privado/fases-y-pruebas/revision-final-f3-saga-pago.md) (Aprobado 2026-12-21).

Los encargos E1 a E93 están integrados; E94 está auditado. Su detalle vive en cada uno.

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
