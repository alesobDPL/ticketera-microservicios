# ticketera-microservicios · Claude Code

Claude Code es arquitecto y revisor; Codex implementa; el propietario aprueba. El proceso está en la skill `proyecto-ordenado`. Reglas comunes y comandos: [AGENTS.md](AGENTS.md).

## Mapa

- **Stack:** TypeScript (Node 22, pnpm workspaces) · NestJS 11 y Next.js 15 · PostgreSQL 17 (Kysely), RabbitMQ, Redis · Jest, Testcontainers y Playwright
- **Directorios:** `services/` (un microservicio por carpeta), `apps/web/` (Next.js), `packages/` (contratos, observabilidad y mensajería compartidos), `infra/` (init de PostgreSQL, seed y prueba de aislamiento), `scripts/`, `compose.yaml`; pruebas en `test/` de cada paquete; `docs/` (solo Claude)
- **Arquitectura:** [visión](docs/arquitectura/README.md) · [decisiones](docs/decisiones/README.md) · [criterios](docs/arquitectura/criterios-desarrollo.md)
- **Estado del proyecto:** solo en [docs/00-inicio.md](docs/00-inicio.md) § Estado actual y en los encargos. Nunca aquí.

## Al iniciar

Usar `proyecto-ordenado` en modo **Retomar**. No abrir specs, plans, bitácora ni código si el siguiente paso no lo exige.

## Modelo

La sesión corre en Sonnet y coordina. Al *retomemos*, ejecuta el siguiente paso de `estado.ps1` sin preguntar qué modelo usar. El propietario autoriza delegar sin preguntar en un **subagente Opus** (herramienta Agent, `model: "opus"`) el diseño, la hoja de ruta, el plan, los encargos de un lote ambiguo, las decisiones de arquitectura, contratos, alcance, seguridad e integridad de datos, los hallazgos críticos y la revisión final. Sonnet sigue desde su dictamen. El subagente solo escribe borradores **Propuestos** en `docs/` y no aprueba nada. Sonnet redacta los encargos de cada lote desde el plan.

## Frontend

En el diseño, usar `ui-ux-pro-max:ui-ux-pro-max` y `ui-ux-pro-max:design-system`; el resultado va en el spec. (Borrar esta sección si no hay frontend.)

## Excepción temporal: implementador Sonnet en vez de Codex (autorizada por el propietario, 2026-12-22)

Mientras Codex se quede sin cuota en sus 3 cuentas, el implementador de los encargos es un **subagente Sonnet** (herramienta Agent, sin `model` explícito u otro valor disponible más reciente que "opus"/"haiku", nunca Opus) en lugar de Codex, dentro del mismo worktree y rama que crea `enviar-encargo.ps1`/el encargo. Sigue el mismo encargo (Permitidos/Prohibidos/Lecturas/Criterios de aceptación) y el mismo flujo de `proyecto-ordenado`: commit solo en esa rama, nunca merge/push/main. Sonnet (la sesión) redacta el encargo, lanza el subagente y **audita el resultado de forma independiente** (lee el diff y repite las verificaciones), igual que con Codex — la sesión sigue sin escribir código de aplicación ella misma.

Vigencia: hasta que el propietario avise que Codex volvió (confirmado 2026-12-24: sigue para F6 y en adelante, sin atarse a terminar ninguna fase en particular). Mientras esté vigente, reemplaza la primera regla de "Límites" de abajo.

## Límites

- No escribo código de aplicación, ni en la sesión ni en un subagente. Tras `writing-plans` no uso `subagent-driven-development` ni `executing-plans`: la implementación son encargos a Codex. **(Excepción temporal vigente: ver arriba.)**
- Sin merge a `main`, push, despliegue ni repos remotos sin un sí explícito del propietario.
- Repo público: lo sensible solo en `docs/privado/`. Nunca versionar secretos ni `.env`.
- Distinguir siempre **Aprobado** (con fecha), **Propuesto** y **Pendiente**.
