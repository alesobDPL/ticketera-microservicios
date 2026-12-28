# ticketera-microservicios

Ticketera de eventos construida con microservicios (NestJS, RabbitMQ, PostgreSQL, Redis, Next.js): reservas, pagos y eventos con consistencia transaccional, sagas y mensajería entre servicios

## Estado actual · actualizado 2026-12-27

- **Fase:** F1 a F8 en `main` ([medición de F7](mediciones/2026-12-27-se-abrio-la-venta.md)). **F9 · publicar la demo:** parte local **Aprobada (2026-12-27)**. Implementador temporal: subagente Sonnet en lugar de Codex (sin cuota), autorizado 2026-12-22, ver `CLAUDE.md`.
- **F4 · Resiliencia de pagos** (en `main`): los 5 lotes del plan integrados; revisión final del subagente Opus con 1 crítico y 6 importantes, todos corregidos e integrados (E69, E70) y auditados por Sonnet. Las 7 preguntas abiertas del plan y las recomendaciones de la revisión quedaron **Aprobadas por el propietario (2026-12-24)**: ver [revision-final-f4-resiliencia-pagos.md](privado/revision-final-f4-resiliencia-pagos.md) § "Aprobación del propietario". M1-M10 (menores) se posponen como deuda.
- **F5 · Entradas y avisos** (en `main`): los 6 lotes del plan integrados; revisión final con 4 bloqueantes, todos corregidos e integrados (E59, E60, E61) y auditados por Sonnet. Checklist de cierre en verde. Decisiones y recomendaciones **Aprobadas por el propietario (2026-12-24)**: ver [revision-final-f5-entradas-avisos.md](privado/fases-y-pruebas/revision-final-f5-entradas-avisos.md) § "Aprobación del propietario".
- **Lote en curso:** F9, E118 (dos pruebas de `gateway` que fallan según la hora), en `feat/f9-publicacion`.
- **Último avance:** (2026-12-27) Demo preparada para un servidor compartido (E115 a E117): límites, vigilante de disco, tope de CPU y topes por IP. [Medida con una CPU](mediciones/2026-12-27-una-cpu.md). Revisión final: se puede fusionar.
- **Bloqueos:** ninguno. En este equipo no hay PowerShell y `test:visual` falla solo por el dibujo de letras (referencias de otro sistema). Para F9: circuito por vía (**Aprobado 2026-12-27**); N3 y orden de despliegue, ver [hoja de ruta](hoja-de-ruta.md).
- **Siguiente paso:** **Propietario:** ejecutar el ensayo final (guion privado). Con cero fallas y su sí: fusión a `main`, push y despliegue paso a paso.
- **Última bitácora:** [2026-12-27-1540-f8-pausa](privado/bitacora/2026-12-27-1540-f8-pausa.md)

Los encargos E1 a E107 están integrados. Su detalle vive en cada uno.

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
