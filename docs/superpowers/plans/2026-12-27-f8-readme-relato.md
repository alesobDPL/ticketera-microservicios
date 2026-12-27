# F8 · README y relato · plan de implementación

[Volver al inicio](../../00-inicio.md) · [Hoja de ruta](../../hoja-de-ruta.md) · [Diseño del MVP](../specs/2026-12-15-ticketera-mvp-design.md) · [Medición de F7](../../mediciones/2026-12-27-se-abrio-la-venta.md) · [Reglas de lotes](README.md)

Estado: **Aprobado (2026-12-27)** por el propietario, con las 3 [preguntas abiertas](#preguntas-abiertas) según la recomendación y la descarga de dependencias de npm de T3. Borrador del subagente Opus. La sesión acepta e integra los encargos en la rama si la auditoría queda en verde.

> **Cómo se ejecuta:** en la rama `feat/f8-readme-relato`, creada desde `main` después del merge de F7. T1 es un encargo (Codex o, mientras dure la excepción de `CLAUDE.md`, el subagente Sonnet). T2 a T4 las hace la sesión: son documentos y comprobaciones, no código de aplicación. Nadie usa `subagent-driven-development` ni `executing-plans`.

**Objetivo:** que alguien sin contexto entienda el proyecto en un minuto, lo levante siguiendo el README y provoque cada patrón.

**Arquitectura:** un `README.md` en la raíz, en español, que resume y enlaza el spec y la medición en vez de copiarlos. Dos GIF grabados por un comando repetible, que maneja la demo real con Playwright. La historia de entrevista queda fuera del repo público.

**Stack:** el actual. Sin dependencias nuevas.

**Spec:** §1, §2, §4, §5.1, §5.2, §6, §6.2, §10, §13 y §16 (punto 1).

## Decisiones de este plan

Las marcadas con ⚑ van como [preguntas abiertas](#preguntas-abiertas).

1. **⚑ Los GIF no muestran el circuito abierto.** Su texto («los pagos de todos fallan rápido») cambiaría con la corrección propuesta para F9. Se graban la compra normal y el pago tardío con reembolso: «Lentitud» no abre el circuito. Así F8 no espera a F9 y F9 no obliga a grabar de nuevo por ese texto. El circuito se explica en la tabla de patrones.
2. **GIF en el repo, no video.** GitHub no reproduce dentro del README un video versionado en el repo; un GIF, sí. Van en `docs/demo/`, 5 MB como máximo cada uno, porque quedan para siempre en el historial.
3. **Grabar con Playwright, convertir con el `ffmpeg` del sistema.** Comprobado el 2026-12-27 en este equipo: `page.screencast` de Playwright 1.66 graba WebM y muestra el cursor, y `/usr/bin/ffmpeg` 7.1.6 lo convierte. El `ffmpeg` que trae Playwright **no sirve** para esto: solo escribe WebM y PNG. No se descarga nada. Quien lee el README no necesita `ffmpeg`; solo quien regraba.
4. **⚑ La historia de entrevista vive en `docs/privado/producto/historia-entrevista.md`,** con su propio git y fuera del repo público. El README lleva solo el relato técnico: problema, decisión y resultado medido.
5. **Para ver la demo basta con Docker y Git.** Los comandos de terminal piden además Node 22, sin instalar dependencias: el README usa `node scripts/<script>.mjs`, porque esos scripts solo importan módulos de Node.
6. **El clon de prueba va en una carpeta llamada `ticketera-f8-lector`.** Compose toma el nombre del proyecto de la carpeta: con el nombre por defecto usaría el volumen de la pila habitual del propietario.

## Restricciones globales

- **Nada que no se construyó o no se midió** (§2, anti-objetivos). Los resultados salen literalmente del informe de F7; los parámetros (10 min, 4 fallas, 15 s…), del spec §6 y §6.1. Las cifras de la simulación de la revisión de F7 no se publican.
- El README no enlaza `docs/privado/` ni lo menciona, y no trae datos personales. Contraseñas, solo la referencia a `.env.example`.
- Comandos válidos en Linux, macOS y Windows con Docker Desktop.
- La pila de grabación y la del clon usan los mismos puertos: van por turnos, con la pila habitual abajo. Al terminar, `down -v --rmi local` en cada proyecto de prueba.
- Fuera de F8: corregir el circuito, la URL pública y cualquier cambio en `services/` o en `apps/web/src/`.

## Foco de revisión

1. **El lector no crea `.env`:** `compose up` arranca con variables vacías. El README pone la copia antes del `up`. Lo fija T3.
2. **Un puerto ocupado** (3000, 5672…): el README lista los puertos y qué hacer. Lo fija T2.
3. **Límite de invitados** (5 cada 10 min): el lector que prueba varias sesiones recibe un error al entrar. El README lo dice, y ningún paso lo gasta por accidente. Lo fijan T2 y T3.
4. **Pasos con reloj:** el circuito dura 15 s abierto y el pago vence a los 2 min. Una persona debe alcanzar a hacerlos leyendo. Lo fija T2.
5. **Enlaces e imágenes que solo funcionan en local:** se comprueban en GitHub. Lo fija T4.

## Lote 0

### Tarea 1: `pnpm demo:video`

**Archivos**
- Crear: `apps/web/e2e/video/demo.video.ts`, `scripts/demo-video.mjs`
- Modificar: `apps/web/playwright.config.ts` (proyecto `video`), `package.json` (solo `scripts`)

**Interfaces que produce**
- Proyecto `video` de Playwright: `testMatch: '**/*.video.ts'`, Chromium, `baseURL` `http://localhost:3000`, viewport de 1280 × 800 (muestra las dos columnas de §11.5).
- `demo:video` → `node scripts/demo-video.mjs`. Con la pila arriba, corre ese proyecto con `--workers=1` y deja `compra.{webm,gif}` y `pago-tardio.{webm,gif}` en `apps/web/.next/playwright-video/`, ya ignorada por git. La sesión copia los GIF a `docs/demo/`.

**Escenas,** cada una con un contexto nuevo y un invitado nuevo. Graba con `page.screencast.start({ path, size })` y `showActions({ cursor: 'pointer' })`, desde que la página ya está pintada.
1. `compra` (35 s como máximo): «Entrar como demo», abrir «Gala de Verano», activar «Modo demo», elegir 2 asientos libres contiguos, retener, pagar, «Pago aprobado», los 4 pasos de la saga en «Listo» y la entrada con su QR a la vista.
2. `pago-tardio` (40 s como máximo): con «Modo demo» activo, «Lentitud», retener, pagar, ver «Intento 1 de 4: timeout», «Vencer reserva ya» y «Venció; el cobro fue reembolsado».

- [ ] Escribir `demo.video.ts` con selectores por rol y texto, como `demo.e2e.ts`. Cada momento clave se espera con `expect` y se deja quieto 1,5 s para que se alcance a leer. Si un texto no aparece, la escena falla: no se publica una grabación a medias.
- [ ] Escribir `demo-video.mjs`. Antes de grabar comprueba que `ffmpeg` existe y tiene el codificador `gif`, y que `http://localhost:3000/login` responde; si no, termina con código 1 y dice qué falta. Conversión: 8 fps, `palettegen` y `paletteuse=dither=none:diff_mode=rectangle`, en bucle. Imprime duración y tamaño, y falla si un GIF pasa de 5 MB.
- [ ] `pnpm --filter @ticketera/web typecheck` y `lint`: PASA. `pnpm --filter @ticketera/web exec playwright test --list --project=e2e`: la misma lista que antes.
- [ ] Con la pila arriba y proyecto propio, `pnpm demo:video` dos veces seguidas: termina bien y deja los 4 archivos.

**Criterios de aceptación**
- CA1.1 Sin cambios en `apps/web/src/`, en las capturas ni en `pnpm-lock.yaml`.
- CA1.2 Usa 2 invitados por corrida: caben dos corridas en el límite de 5 cada 10 min.
- CA1.3 En ningún momento aparece «Circuito abierto».

## Lote 1

### Tarea 2: README, visión de arquitectura y GIF (sesión)

**Archivos**
- Crear: `README.md`, `docs/demo/compra.gif`, `docs/demo/pago-tardio.gif`
- Modificar: `docs/arquitectura/README.md` (hoy dice «Pendiente»: resumen de §5.1 y §13 con enlaces), `AGENTS.md` (fila `pnpm demo:video`)

**Secciones del README, en este orden**

| Sección | Contenido y fuente |
| --- | --- |
| Título y una frase | Qué es y para qué sirve (§1). Dice que los pagos y correos son simulados. Debajo, `compra.gif` |
| Qué demuestra | 4 o 5 viñetas: asiento sin doble venta, saga con compensación, outbox e idempotencia, resiliencia de pagos y consola en vivo. `pago-tardio.gif` |
| Cómo correrlo | Requisitos (Git, Docker con Compose; Node 22 solo para los comandos). `git clone`, `cp .env.example .env`, `docker compose up --build --wait`, abrir `http://localhost:3000` y «Entrar como demo». Aviso de que la primera construcción tarda, puertos que usa, correos en `http://localhost:8025`, y cómo bajarlo con y sin borrar datos |
| Recorrido de 2 minutos | Los pasos de `compra` y luego los de `pago-tardio`, con los textos exactos de la interfaz |
| Arquitectura | Diagrama Mermaid de §5.2, sin cambios, y una línea por servicio (§5.1) |
| Cómo provocar cada patrón | Las 13 filas de §6: patrón, pasos exactos y qué se ve |
| ¿Por qué no un monolito? | Tabla: qué se gana, qué cuesta y qué habría hecho un monolito, para datos, consistencia, fallas, despliegue y depuración. Dice sin rodeos que para este tamaño **un monolito sería la opción razonable**, y que se eligió microservicios para mostrar la coordinación. Incluye la saga orquestada frente a la coreografía (§4.1) y un solo servidor (§4.3) |
| Resultados medidos | Ver abajo |
| Límites conocidos | El circuito compartido con «Hacer fallar pagos», pagos simulados y un solo servidor |
| Desarrollo y documentación | Pruebas (`AGENTS.md`), estructura (§13), spec, hoja de ruta y medición. Una línea sobre el uso de agentes de IA con dirección y aprobación humana, que `AGENTS.md` ya declara |

**Pasos que necesitan cuidado en la tabla de patrones**
- **Circuit breaker:** antes de activar la falla, retener un asiento de otro evento en una segunda pestaña. Luego «Hacer fallar pagos» y pagar en la primera; al ver el rechazo, apagar la falla y pagar en la segunda dentro de los 15 s: «Circuito abierto: no se llamó a la pasarela». Repetir el pago con la falla activa da 429 (hallazgo R2).
- **Dos compradores:** otro navegador o una ventana de incógnito; dos pestañas comparten la sesión.
- **Outbox:** `docker compose stop rabbitmq`, pagar, `docker compose start rabbitmq` antes de 2 min, que es el plazo de pago.
- **Rate limit:** muchos `GET` a `http://localhost:4000/events` (300 por minuto), no entradas de invitado: esas bloquean al lector 10 min.
- **Consumidor idempotente:** `node scripts/demo-redeliver.mjs` lista los últimos mensajes; con un `messageId`, lo reentrega.
- **Health checks:** `docker compose stop eventos` y mirar la consola. Uptime Kuma, como opción, con `node scripts/kuma-setup.mjs`.

**Cifras permitidas en «Resultados medidos»,** con fecha, commit, hardware, enlace al informe y la frase «un solo portátil, con k6 en la misma máquina; no es la capacidad en un servidor»:

| Dato | Valor del informe |
| --- | --- |
| Corridas y carga | 9 corridas; 100, 300 y 500 usuarios; 112 asientos |
| Asientos repetidos · respuestas 5xx | 0 en las 9 · 0 |
| p95 de la retención, mediana (rango) | 381 (178 a 474), 476 (382 a 575) y 790 (720 a 875) ms |
| 12 cobros entre 2 réplicas de `pagos` | 7 y 5, 6 y 6, 7 y 5 |
| Límite conocido, con una réplica | Un invitado insistente con «Hacer fallar pagos» dejó 8, 8 y 10 de 12 compras normales aprobadas |

- [ ] Levantar la pila limpia con proyecto propio (`ticketera-f8`), correr `pnpm demo:video`, mirar los dos GIF completos y copiarlos a `docs/demo/`.
- [ ] Escribir el README. Hacer **cada una de las 13 filas** de patrones tal como quedó escrita y corregir el texto con lo que se ve de verdad.
- [ ] Completar `docs/arquitectura/README.md` y `AGENTS.md`.
- [ ] Revisar cifra por cifra: cada número de «Resultados medidos» y «Límites conocidos» está en el informe de F7; cada parámetro, en §6 o §6.1.
- [ ] Comprobar que cada enlace relativo e imagen apunta a un archivo que lista `git ls-files`, y que cada comando `pnpm` o `node scripts/` existe.

**Criterios de aceptación**
- CA2.1 Los 13 patrones se provocaron siguiendo solo el README, y queda anotado el resultado de cada uno en la bitácora.
- CA2.2 `grep -n "privado" README.md` no devuelve nada.
- CA2.3 Los GIF llevan texto alternativo que cuenta lo que pasa.

### Tarea 3: comprobar el README desde un clon limpio (sesión)

Después de T2, con sus cambios commiteados en la rama y todas las pilas abajo.

- [ ] En una carpeta temporal: `git clone --branch feat/f8-readme-relato <ruta del repo> ticketera-f8-lector`. Clonar y no copiar deja fuera `.env`, `node_modules` y `docs/privado/`.
- [ ] En el clon, `docker compose --env-file .env.example build --no-cache`: PASA. Prueba que la construcción no depende de la caché del equipo. Vuelve a bajar de npm las dependencias ya declaradas.
- [ ] Lanzar un **subagente lector sin contexto,** que recibe solo la ruta del clon y esta instrucción: «Sigue el README desde "Cómo correrlo", empezando después de `git clone`. No abras el código ni otros documentos. Anota cada punto donde dudaste, algo falló o lo que viste no coincide». Hace el arranque, el recorrido de 2 minutos y 3 patrones de terminal.
- [ ] Contra la pila del clon, `pnpm demo:video` desde el repo: PASA. Es la prueba automática de que la demo funciona.
- [ ] Corregir el README con las dudas del lector. Si cambia un paso de arranque, repetir con un clon y un lector nuevos.
- [ ] Limpiar: `docker compose down -v --rmi local` en el clon y borrar su carpeta.

**Criterios de aceptación**
- CA3.1 El lector llega a «Pago aprobado» y a «Venció; el cobro fue reembolsado» sin ayuda ni archivos fuera del README.
- CA3.2 La última pasada no deja dudas abiertas.

## Lote 2

### Tarea 4: historia de entrevista, cierre y comprobación en GitHub (sesión)

**Archivos**
- Crear: `docs/privado/producto/historia-entrevista.md` (repo privado)
- Modificar: `docs/hoja-de-ruta.md`, `docs/00-inicio.md`

- [ ] Escribir un borrador de 130 a 150 palabras, cerca de 1 minuto hablado: problema, decisión difícil (cobro que se aprueba cuando la reserva ya venció), cómo se resuelve, resultado medido y qué haría distinto. Más 5 preguntas probables con respuesta de 2 líneas. Las partes personales van como `[propietario: …]`, sin inventarlas. Las cifras siguen la misma regla que el README.
- [ ] El propietario la reescribe con sus palabras y la dice en voz alta una vez.
- [ ] Actualizar estado y hoja de ruta. La fila F8 aclara que la historia de entrevista es privada.
- [ ] **Después del sí del propietario al merge y al push:** abrir el repo en GitHub sin sesión; se ven el diagrama y los dos GIF, y los enlaces abren. Clonar desde la URL pública en una carpeta de prueba y comprobar que su commit es el de `main`.

**Criterios de aceptación**
- CA4.1 Nada de la historia aparece en `git ls-files` del repo público.

## Cómo se comprueba F8 completa

| Criterio «Terminada cuando» (hoja de ruta) | Prueba |
| --- | --- |
| Alguien sin contexto clona, sigue el README y ve la demo | T3: lector sin contexto y `pnpm demo:video` contra el clon. T4: clon desde GitHub |
| Cada cifra del README sale del informe de F7 | T2: revisión cifra por cifra |

F8 queda **integrada** con T3 en verde; **terminada**, con la comprobación en GitHub de T4.

**Verificación final:** `pnpm typecheck && pnpm lint && pnpm test`. No cambia código de los servicios, así que no se repiten los `test:int` ni los smokes.

## Si F9 corrige el circuito después

F9 actualiza en el README la fila del circuit breaker, el límite conocido y su cifra, esta última con una medición nueva. Los GIF no cambian por ese motivo; se regraban con `pnpm demo:video` si cambia la interfaz.

## Preguntas abiertas

**Aprobadas las 3 (2026-12-27).** La licencia MIT ya está en `main` (`LICENSE`); T2 la nombra en «Desarrollo y documentación».

1. **¿F8 ahora y la corrección del circuito en F9?** Recomendación: sí. Los GIF no muestran el circuito, y el README declara el límite. Si se prefiere corregir antes, ese cambio necesita su propio plan y F8 espera.
2. **¿La historia de entrevista solo en `docs/privado/`?** Recomendación: sí. El README conserva el relato técnico.
3. **¿Agregar una licencia?** El repo es público y no tiene. Sin ella, otros pueden leerlo, pero no tienen permiso claro para reutilizarlo. Recomendación: MIT, si no hay objeción a que lo reutilicen. No bloquea: sin respuesta, no se agrega.

## Encargos

| Encargo | Tarea | Quién | Lote |
| --- | --- | --- | --- |
| E108 | T1 `pnpm demo:video` | Implementador | 0 |
| — | T2 README, arquitectura y GIF | Sesión | 1 |
| — | T3 clon limpio y lector sin contexto | Sesión y subagente lector | 1, después de T2 |
| — | T4 historia, cierre y GitHub | Sesión y propietario | 2 |

## Lotes

| Lote | Tareas | Archivos que tocan | Pruebas existentes que cambia | Depende de |
| --- | --- | --- | --- | --- |
| 0 | T1 grabación repetible | `apps/web/e2e/video/demo.video.ts`, `apps/web/playwright.config.ts`, `scripts/demo-video.mjs`, `package.json` (solo `scripts`) | — | F7 en `main` |
| 1 | T2 README y GIF; después, T3 clon limpio | `README.md`, `docs/demo/{compra,pago-tardio}.gif`, `docs/arquitectura/README.md`, `AGENTS.md` | — | Lote 0 |
| 2 | T4 historia, cierre y GitHub | `docs/privado/producto/historia-entrevista.md`, `docs/hoja-de-ruta.md`, `docs/00-inicio.md` | — | Lote 1 |

## Dependencias nuevas

—
