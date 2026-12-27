# ticketera-microservicios

Ticketera de eventos construida con microservicios (NestJS, RabbitMQ, PostgreSQL, Redis, Next.js): reservas, pagos y eventos con consistencia transaccional, sagas y mensajería entre servicios

## Estado actual · actualizado 2026-12-27

- **Fase:** F1 a F6 en `main`. **F7 · Medición y operación** en curso en `feat/f7-medicion-operacion`, con el [plan](superpowers/plans/2026-12-27-f7-medicion-operacion.md) **Aprobado (2026-12-27)**. Implementador temporal: subagente Sonnet en lugar de Codex (sin cuota), autorizado 2026-12-22, ver `CLAUDE.md`.
- **F4 · Resiliencia de pagos** (en `main`): los 5 lotes del plan integrados; revisión final del subagente Opus con 1 crítico y 6 importantes, todos corregidos e integrados (E69, E70) y auditados por Sonnet. Las 7 preguntas abiertas del plan y las recomendaciones de la revisión quedaron **Aprobadas por el propietario (2026-12-24)**: ver [revision-final-f4-resiliencia-pagos.md](privado/revision-final-f4-resiliencia-pagos.md) § "Aprobación del propietario". M1-M10 (menores) se posponen como deuda.
- **F5 · Entradas y avisos** (en `main`): los 6 lotes del plan integrados; revisión final con 4 bloqueantes, todos corregidos e integrados (E59, E60, E61) y auditados por Sonnet. Checklist de cierre en verde. Decisiones y recomendaciones **Aprobadas por el propietario (2026-12-24)**: ver [revision-final-f5-entradas-avisos.md](privado/fases-y-pruebas/revision-final-f5-entradas-avisos.md) § "Aprobación del propietario".
- **Lote en curso:** lote 2 (T7 métricas de `eventos`, `entradas-avisos` y pasarela; T8 topes de streams; T9 prueba de carga). Lotes 0 y 1 (E96–E102) integrados y verificados.
- **Último avance:** (2026-12-27) lote 1 integrado: 842 unitarias, 370 de integración y `smoke:f2`–`f6` en verde sobre pila desde cero.
- **Bloqueos:** ninguno. En este equipo no hay PowerShell: los pasos del flujo se hacen a mano. Para F9: N3 de la revisión de F6 y el orden de despliegue pagos-antes-que-reservas de F4.
- **Siguiente paso:** **Claude:** lanzar, auditar e integrar los lotes de F7. El propietario autorizó el 2026-12-27 **aceptar e integrar los encargos de F7 en su rama** si la auditoría queda en verde; merge a `main`, push posteriores, despliegue y cambios de alcance siguen necesitando su sí.
- **Última bitácora:** [2026-12-27-1015-f7-lotes-0-y-1](privado/bitacora/2026-12-27-1015-f7-lotes-0-y-1.md). Revisión final de F1: [docs/privado/fases-y-pruebas/revision-final-f1-esqueleto.md](privado/fases-y-pruebas/revision-final-f1-esqueleto.md) (Propuesto, 2026-12-16) — sin bloqueantes; sus 2 hallazgos importantes y 3 menores corregidos y aceptados en E8 (`138a9ff`). Revisión final de F2: [docs/privado/fases-y-pruebas/revision-final-f2-invitado-retencion.md](privado/fases-y-pruebas/revision-final-f2-invitado-retencion.md) (Propuesto, 2026-12-17) — B1 e I1 corregidos e integrados en E22; I2 pendiente de anotar para el diseño de F4; M1-M3 y M5/M6 pendientes de decisión del propietario. Revisión final de F3: [docs/privado/fases-y-pruebas/revision-final-f3-saga-pago.md](privado/fases-y-pruebas/revision-final-f3-saga-pago.md) (Aprobado 2026-12-21).

Los encargos E1 a E94 están integrados. Su detalle vive en cada uno.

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
