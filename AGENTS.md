# Instrucciones para agentes de IA

ticketera-microservicios se desarrolla con agentes de IA bajo dirección y aprobación humana. Las instrucciones de Claude Code están en [CLAUDE.md](CLAUDE.md); ambos archivos deben mantenerse coherentes.

## Roles

- **Propietario:** aprueba el diseño y el plan, acepta o devuelve cada entrega y autoriza merges a `main`, despliegues y cambios de infraestructura.
- **Claude Code:** arquitecto. Diseña, planifica, prepara los encargos, lanza a Codex, audita las entregas e integra los lotes aceptados en la rama de la funcionalidad. No escribe código de aplicación.
- **Codex:** implementa el encargo recibido con código y pruebas, depura y corrige los hallazgos. Decide detalles de implementación dentro de lo aprobado. Rinde cuentas a Claude Code.

## Dónde está la información

- Estado y mapa: [docs/00-inicio.md](docs/00-inicio.md).
- Diseños: [docs/superpowers/specs/](docs/superpowers/specs/README.md). Planes: [docs/superpowers/plans/](docs/superpowers/plans/README.md).
- Decisiones: [docs/decisiones/](docs/decisiones/README.md). Criterios: [docs/arquitectura/criterios-desarrollo.md](docs/arquitectura/criterios-desarrollo.md).

## Reglas para Codex

El encargo es la fuente de verdad: no añadir nada que no esté en él.

1. **Ya estás en tu worktree y tu rama.** No crees ramas ni worktrees, no hagas merge, rebase, push ni despliegues. Pueden estar trabajando otros Codex en paralelo en otras ramas. Única excepción: si el prompt dice que el script dejó un **merge autorizado en curso**, resuelve solo los marcadores de conflicto de los archivos indicados, sin ejecutar comandos git; el script registra el merge.
2. **Solo los archivos permitidos.** Si necesitas tocar otro, detente y explícalo en `dudas`.
3. **Lee solo las lecturas del encargo** y el código que necesites para el paso en curso.
4. **Test primero:** escribe el test, míralo fallar, implementa, míralo pasar.
5. **No hagas commit ni cambies el estado de git** (tu sandbox no puede escribir en `.git`): deja tus cambios en la carpeta. El script de Claude los registra en un commit de tu rama al terminar cada ejecución, también si se corta, así que nada se pierde.
6. **Ante un fallo, busca la causa antes de cambiar código.** Si al segundo intento no se resuelve, detente y repórtalo.
7. **Nada está terminado sin evidencia:** ejecuta todas las verificaciones exigidas antes de entregar.
8. **No edites `docs/`.** Si algo de la documentación parece incorrecto, indícalo en `dudas`.
9. Ante una ambigüedad que obligue a cambiar la arquitectura, una interfaz o el alcance: pregunta en `dudas`, no decidas.
10. **Interfaz:** usa solo los tokens y componentes definidos en el spec, y cubre con pruebas de capturas las pantallas y estados que pida el encargo. No decidas el diseño.
11. Identificadores de código en inglés; mensajes y entrega en español. `.env.example` lleva solo valores ficticios.

## Entrega

Tu último mensaje es solo el JSON de entrega (el esquema lo envía Claude): commit (vacío), rama, estado (`completo`, `parcial` o `bloqueado`), archivos cambiados, pasos completados, verificaciones (comando, `ok`/`fallo`/`no_ejecutado` y una línea de detalle), lo no verificado, las desviaciones y las dudas. **Sin logs ni salidas completas**: una línea por verificación.

## Comandos

Aprobado 2026-12-15 con el plan de F1; ampliado 2026-12-16 con el plan de F2, 2026-12-24 con el de F6 y 2026-12-27 con el de F7. Las pruebas `*.int.test.ts` necesitan Docker; `pnpm test` corre solo las unitarias.

| Acción | Comando |
| --- | --- |
| Instalar | `pnpm install --frozen-lockfile` |
| Desarrollo | `docker compose up --build` |
| Pruebas (todas) | `pnpm test:all` |
| Pruebas (un archivo) | `pnpm --filter <paquete> exec jest <ruta>` |
| Pruebas visuales (capturas) | `pnpm --filter @ticketera/web test:visual` |
| Lint | `pnpm lint` |
| Tipos | `pnpm typecheck` |
| Comprobación de la pila F2 | `pnpm smoke:f2` |
| Comprobación de F6 con la pila arriba | `pnpm smoke:f6` |
| Reentregar un mensaje (sin argumento, lista los últimos 10) | `pnpm demo:redeliver [messageId]` |
| Escenario de carga y su invariante | `pnpm load:hold` |
| E2E (con la pila arriba) | `pnpm test:e2e` |
| Comprobación de F7 (réplicas, métricas y cobros con falla) | `pnpm smoke:f7` |
| Carga «se abrió la venta», con informe en `load/k6/out/` | `pnpm load:sale` |
| Levantar y configurar Uptime Kuma (con la pila arriba) | `pnpm kuma:setup` |
| Comprobar que Kuma marca un servicio caído | `pnpm smoke:kuma` |
| Comprobar una demo publicada, solo con pedidos públicos (crea 5 invitados) | `PUBLIC_URL=https://… pnpm smoke:public` |
| Producción: crear el `.env` con secretos aleatorios | `sh infra/prod/create-env.sh` |
| Producción detrás de un proxy que ya existe en el servidor | `WEB_LOCAL_PORT=3200 sh infra/prod/create-env.sh` |
| Producción: publicar el commit actual (**borra los datos**) | `sh infra/prod/deploy.sh` |
| Producción: reiniciar la demo (**borra los datos**) | `sh infra/prod/reset.sh` |
| Producción: vigilante de disco (si falta espacio **borra los datos** y, si no basta, detiene la demo) | `sh infra/prod/guard.sh` |
| Regrabar los GIF del README en `apps/web/.next/playwright-video/` (pila arriba y `ffmpeg`) | `pnpm demo:video` |
| Bajar la pila con Kuma (agregar `-v` solo en proyectos de prueba: borra las bases) | `docker compose --profile ops down` |

<!-- integrar-lote.ps1 ejecuta el comando de "Pruebas (todas)", escrito entre comillas invertidas, si no recibe -Prueba. -->
