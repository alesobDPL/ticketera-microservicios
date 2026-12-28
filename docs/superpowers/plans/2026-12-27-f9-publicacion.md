# F9 · Publicar la demo en un servidor propio · plan de implementación

[Volver al inicio](../../00-inicio.md) · [Hoja de ruta](../../hoja-de-ruta.md) · [Diseño del MVP](../specs/2026-12-15-ticketera-mvp-design.md) · [Medición de F7](../../mediciones/2026-12-27-se-abrio-la-venta.md) · [Reglas de lotes](README.md)

Estado: **parte local (lotes 1 a 4, T1 a T7) Aprobada (2026-12-27)**, con las recomendaciones 9 a 11 de las [preguntas abiertas](#preguntas-abiertas) y sus descargas. **Lotes 5 y 6 (servidor): Propuestos.** No autoriza conectarse al servidor, publicar, hacer merge a `main` ni push.

> **Cómo se ejecuta:** en la rama `feat/f9-publicacion`, creada desde `main` después del merge de F8. T1 a T6 son encargos (Codex o, mientras dure la excepción de `CLAUDE.md`, el subagente Sonnet). T7 la hace la sesión en local. T8 a T10 las hacen la sesión y el propietario. Nadie usa `subagent-driven-development` ni `executing-plans`.

**Objetivo:** que cualquiera abra la demo en un subdominio con HTTPS, sin que un visitante dañe la compra de otro, y que vuelva sola a su estado inicial cada noche.

**Arquitectura:** los mismos contenedores, con un archivo de Compose adicional para producción que no publica puertos, fija la configuración segura y pone límites. Un proxy HTTPS, en un proyecto de Compose aparte, solo alcanza a `web`; `web` ya reenvía `/api/*` a `gateway`. Un script reinicia los datos cada noche.

**Stack:** el actual, más la imagen oficial `caddy` (sin dependencias de npm en los servicios).

**Spec:** §4.3, §6, §6.1, §6.2, §9, §10 y §16 (puntos 1 a 3).

## Qué está aprobado y qué no

| Tema | Estado |
| --- | --- |
| Local primero y OVH al final, en un solo servidor (§4.3) | **Aprobado 2026-12-15** |
| Cookie `Secure`, login fijo apagado, proxy de confianza que sobrescribe `x-forwarded-for`, reinicio nocturno (§9) | **Aprobado 2026-12-15 y 2026-12-16** |
| Un circuito por vía, antes de publicar | **Aprobado 2026-12-27** |
| Parte local: lotes 1 a 4 y las decisiones que aplican (1 a 13 y 16) | **Aprobado 2026-12-27** |
| Lo que solo afecta al servidor (decisiones 14 y 15, lotes 5 y 6) | **Propuesto** |
| Servidor exacto, dominio, accesos y horario | **Pendiente**: [preguntas abiertas](#preguntas-abiertas) |

## Qué se hace en local y qué necesita el servidor

| Parte | Dónde | Qué necesita del propietario |
| --- | --- | --- |
| Lotes 1 a 3 (T1 a T6): código, configuración y scripts | Local | Aprobar el plan |
| Lote 4 (T7): ensayo completo con HTTPS local, reinicio y límites | Local | Permitir la descarga de la imagen `caddy` |
| Lote 5 (T8): revisar y preparar el servidor | Servidor | Respuestas, acceso y DNS |
| Lote 6 (T9 y T10): publicar, comprobar y cerrar | Servidor | Un sí explícito a publicar |

Los lotes 1 a 4 sirven aunque F9 se recorte: corrigen el límite conocido del README.

## Decisiones de este plan

Las marcadas con ⚑ van como [preguntas abiertas](#preguntas-abiertas).

1. **La vía la decide `demoFault`, no la cola.** Cobros con `none` usan el circuito `normal`; con `fail` o `slow`, el circuito `demo`. Así un mensaje reentregado con `pnpm demo:redeliver`, que entra por `pagos.commands`, tampoco los mezcla. Sigue habiendo un par de circuitos por réplica, en memoria.
2. **⚑ El circuito de demo se cierra solo 60 s después de abrirse, si nadie lo prueba.** Hoy, semiabierto, espera un pago exitoso para cerrarse, y lo dan las compras normales. Separado, solo lo cerraría alguien con «Lentitud». Sin este cambio quedaría semiabierto por horas y el siguiente visitante con «Hacer fallar pagos» vería un intento en vez de cuatro. 60 s es la ventana en que el circuito ya olvida las fallas. El circuito normal no cambia.
3. **⚑ Enfriamiento de 30 a 10 s.** Con 30 s y circuitos separados, un visitante solo no alcanza a ver `circuit_open`: el circuito se abre cerca del segundo 7 y dura 15 s. Con 10 s puede repetir con la falla activa entre los segundos 10 y 22. El costo es que la cola `pagos.demo` crece más rápido si varios insisten, y solo afecta a quienes usan fallas.
4. **La consola muestra el peor estado de los dos circuitos** (abierto, semiabierto, cerrado), sin cambiar el contrato del latido. Para distinguirlos, la métrica `ticketera_circuit_state` gana la etiqueta `lane`.
5. **Un usuario de RabbitMQ por servicio,** con permisos por cola, exchange y clave de ruteo. Hoy todos usan la credencial de administración: si alguien compromete `gateway`, podría publicar un `payment.approved` falso.
6. **`reservas` arranca después de que `pagos` esté sano.** En el primer arranque, `pagos` crea la cola `pagos.demo`; si `reservas` publica antes, RabbitMQ descarta ese cobro. Con el reinicio nocturno, «primer arranque» ocurre cada día.
7. **⚑ Solo se expone `web`.** Es más estricto que §9, que permite `web` y `gateway`. El navegador ya usa `/api/*` en el mismo origen, así que publicar `gateway` no aporta nada.
8. **La configuración segura va escrita en `compose.prod.yaml`, no en `.env`.** `COOKIE_SECURE=true`, `TRUST_PROXY=true`, `FIXED_LOGIN_ENABLED=false` y `LOAD_USERS_COUNT=0` no dependen de que alguien se acuerde. `.env` guarda solo secretos.
9. **El proxy es otro proyecto de Compose.** El reinicio nocturno borra los volúmenes de la demo. Si los certificados estuvieran ahí, se pedirían de nuevo cada noche y la autoridad certificadora limita las emisiones repetidas. Aparte, además, puede mostrar un aviso durante el reinicio.
10. **Dos redes.** `default` pasa a ser interna, sin salida a internet, y une los servicios. `ticketera-edge` une solo el proxy y `web`. El puerto de métricas 9464 queda fuera del alcance del proxy. No se comparte una red con contenedores de otros proyectos: un servicio ajeno llamado `gateway` se confundiría con el nuestro.
11. **⚑ El reinicio borra y recrea toda la pila** (`down -v` y `up`), en vez de vaciar tablas. Usa el mismo camino que un arranque limpio, ya probado, y no hay que mantener una lista de tablas, colas y claves. El costo es un corte breve, que T7 mide.
12. **Cada reinicio cambia `JWT_SECRET`.** La sesión dura 12 h y el usuario invitado se borra: con la misma clave, una cookie vieja seguiría siendo válida para alguien que ya no existe.
13. **⚑ Sin copias de seguridad de la demo.** Los datos son ficticios y se borran cada noche; los secretos se generan de nuevo. Lo que hay que conservar ya está en Git.
14. **⚑ Las imágenes se construyen en el servidor** desde el repo público, con el commit como etiqueta. No hace falta un registro ni una credencial de GitHub. Las de la versión anterior se conservan para volver atrás.
15. **No se mide carga en el servidor.** `load:sale` exige encender el login fijo y subir los límites, justo lo que en público debe estar apagado. Los resultados publicados siguen siendo los del portátil.
16. **`prom-client` se mantiene.** Solo lo usa `packages/observability/src/metrics.ts`, y no queda expuesto.

## Restricciones globales

- **Repo público:** IP, usuario, rutas, proveedor de DNS, otros proyectos del servidor y datos de acceso van solo en `docs/privado/infra-y-deploy/`. El dominio aparece en el repo solo después de publicar.
- Ningún script imprime secretos, ni siquiera al fallar. `.env` del servidor con permisos 600.
- En el servidor solo se toca lo de este proyecto. Prohibidos `docker system prune`, `volume prune` e `image prune -a`; reiniciar Docker o el servidor, y cambiar un proxy o un firewall existentes sin un sí específico.
- Nombre del proyecto en el servidor: `ticketera-demo`. En local, `ticketera-f9`, con `down -v --rmi local` al terminar.
- Los scripts que usan la pila corren por turnos, porque comparten puertos. `test:int`, de a un paquete.
- Un archivo de prueba nuevo o cambiado se ve fallar antes de implementar.
- Fuera de F9: Grafana, CI/CD, varias máquinas, cuentas reales, cambios en la saga o en la interfaz más allá del texto del circuito.

## Foco de revisión

1. **Un invitado insiste con «Hacer fallar pagos» mientras otro compra:** la compra normal se aprueba. Lo fijan T1, T3 y T6.
2. **Un visitante manda su propio `x-forwarded-for`:** no consigue otro cupo de invitados. Lo fija T6.
3. **Alguien vuelve después del reinicio con la cookie vieja:** recibe 401 y puede entrar de nuevo. Lo fijan T5 y T7.
4. **El reinicio falla a mitad de la noche:** se reintenta, queda registrado y el proxy muestra un aviso, no un error crudo. Lo fijan T5 y T7.
5. **La consola en vivo detrás del proxy:** recibe eventos sin que el proxy los acumule. Lo fija T6.

## Antes del lote 1 (sesión)

- [ ] Con el plan aprobado, actualizar el spec: §6 (fila del circuito), §6.1 (enfriamiento y cierre del circuito de demo), §6.2 (circuito por vía) y §9 (solo `web` expuesto, usuarios de RabbitMQ). Marcar cada cambio con su fecha de aprobación.
- [ ] Crear la rama y actualizar la fila F9 de la hoja de ruta.

## Lote 1

### Tarea 1: un circuito por vía (`services/pagos`)

**Archivos**
- Crear: `services/pagos/src/charges/circuit-lanes.ts`, `services/pagos/test/circuit-lanes.test.ts`
- Modificar: `services/pagos/src/charges/{circuit-breaker,charge.executor}.ts`, `services/pagos/src/{app.module,telemetry,config}.ts`
- Pruebas que cambian: `services/pagos/test/{circuit-breaker,charge.executor,config}.test.ts`, `services/pagos/test/{demo-lane,charge-resilience,metrics,telemetry,refund}.int.test.ts`

**Interfaces que produce**

```ts
// circuit-lanes.ts
export type CircuitLane = 'normal' | 'demo';
export type CircuitLanes = Record<CircuitLane, CircuitBreaker>;
export function laneOf(demoFault: DemoFault): CircuitLane; // 'none' → 'normal'; el resto → 'demo'
export function worstState(lanes: CircuitLanes): DemoBreaker; // open > half_open > closed
```

- `CircuitBreaker` acepta `resetMs?: number`. Sin él, se comporta como hoy.
- El token `CIRCUIT_BREAKER` pasa a `CIRCUIT_BREAKERS` y entrega `CircuitLanes`. El tercer parámetro de `ChargeExecutor`, `createPagosMetrics` y `createPagosTelemetry` reciben `CircuitLanes`.
- Variable `CIRCUIT_DEMO_RESET_MS`, entera positiva, 60000 por defecto. Solo se pasa al circuito `demo`.
- Métrica `ticketera_circuit_state{lane,state}`: 6 series por réplica.

**Pasos**
- [ ] `circuit-breaker.test.ts`, con reloj inyectado y `openMs` 15 000, `resetMs` 60 000. Abierto en t=0: `observedState()` es `half_open` en 15 000 y `closed` en 60 000; `tryAcquire()` en 60 000 devuelve `true` y deja `state()` en `closed`; hacen falta otras 4 fallas para abrir. Una prueba fallida en 20 000 vuelve a abrir y cuenta los 60 s desde ahí. Sin `resetMs`, en 600 000 sigue `half_open`.
- [ ] `circuit-lanes.test.ts`: `laneOf` para `none`, `slow` y `fail`; `worstState` para las combinaciones de estados distintos, en ambos órdenes.
- [ ] `demo-lane.int.test.ts`: reemplazar «un cobro con falla abre el circuito y el siguiente normal recibe circuit_open» por «un cobro con falla no afecta al normal». Tras el `fail` (4 pedidos a la pasarela, `gateway_error`), uno `none` se **aprueba** (5 pedidos) y otro `fail` recibe `circuit_open` (siguen 5). Agregar: un `fail` publicado en `pagos.commands` tampoco abre el circuito `normal`.
- [ ] Correrlas: FALLAN. Implementar. `ChargeExecutor.execute` elige el circuito una vez, al empezar, con `laneOf(command.payload.demoFault)`.
- [ ] Ajustar las pruebas que cambian de contrato. En `charge-resilience` y `telemetry`, el cobro que espera `circuit_open` pasa a ser `fail`; el que lo cierra, `slow` con `SLOW_ATTEMPT_DELAY_MS` menor que el timeout, para que apruebe al primer intento. En `refund`, se espía el circuito `demo`. En `metrics`, se comprueban las dos vías.
- [ ] `pnpm --filter @ticketera/pagos typecheck`, `lint`, `test` y `test:int`: PASA.

**Criterios de aceptación**
- CA1.1 `pending.reconciler.ts` y `refunds/` no cambian: anular y reembolsar no pasan por el circuito.
- CA1.2 Con la pasarela caída de verdad, los cobros normales abren el circuito `normal`, igual que hoy.

### Tarea 2: enfriamiento y texto de la consola

**Archivos**
- Modificar: `services/gateway/src/config.ts`, `compose.yaml` (solo ese valor por defecto), `.env.example`, `apps/web/src/components/BreakerBadge.tsx`
- Pruebas que cambian: `services/gateway/test/{config.test,fault-cooldown.int.test}.ts`, `apps/web/src/components/BreakerBadge.test.tsx`, `apps/web/e2e/visual/__screenshots__/consola-circuito-abierto-*.png` (6 archivos)

**Pasos**
- [ ] `DEMO_FAULT_CHARGE_COOLDOWN_SECONDS`: 10 por defecto en los tres archivos. En `fault-cooldown`, el tope esperado de `Retry-After` pasa a 10.
- [ ] Texto exacto con el circuito abierto: «Protege la pasarela: por unos 15 s rechaza pagos al instante. Las fallas de la demo tienen su propio circuito y no frenan las compras normales.» Es cierto en las dos vías.
- [ ] Verificar: unitarias de `gateway` y `web`, y `test:int` de `gateway`. PASA.
- [ ] Regenerar **solo** las 6 capturas y mirarlas una por una. En este equipo las demás fallan por el dibujo de letras (referencias de otro sistema): no se actualizan. El encargo lo anota como desviación conocida.

## Lote 2

### Tarea 3: smokes y E2E con circuitos separados

**Archivos**
- Modificar: `scripts/smoke-f4.mjs`, `scripts/smoke-f6.mjs`, `scripts/smoke-f7.mjs`, `apps/web/e2e/demo.e2e.ts`

**Pasos**
- [ ] `smoke-f4`, chequeo 4: A con `fail` termina en `gateway_error`; B **normal** queda `CONFIRMED` de inmediato; C con `fail` recibe `circuit_open`. Quitar la espera de 16 s.
- [ ] `smoke-f6`: donde hoy espera «que no esté abierto» o «cerrado», esperar `closed` hasta 75 s. Un pago lento con el circuito semiabierto lo volvería a abrir.
- [ ] `smoke-f7`: `circuitOf(replica, lane)` lee la etiqueta `lane`. `closeBreakers` compra solo si el circuito `normal` está semiabierto y espera hasta 75 s a que `demo` cierre solo. El paso 4 compara la consola con el peor de los dos.
- [ ] `smoke-f7`, paso 7: con «Hacer fallar pagos» se exigen **12 de 12** compras normales aprobadas y 0 con `circuit_open`. Se agrega una fase con 4 insistentes a la vez (los 3 invitados y Bruno) mientras compra Ana: también 12 de 12.
- [ ] `demo.e2e.ts`: `closeCircuit` espera «Circuito cerrado» hasta 90 s, sin comprar. Corregir los comentarios que dicen que el circuito es compartido.
- [ ] Con la pila limpia (`ticketera-f9`): `smoke:f3`, `smoke:f4`, `smoke:f6`, `smoke:f7` y `test:e2e`: PASA.

### Tarea 4: usuarios de RabbitMQ y orden de arranque

**Archivos**
- Crear: `infra/rabbitmq/setup.mjs`, `infra/test/rabbitmq-permissions.int.test.ts`
- Modificar: `compose.yaml`, `.env.example`, `infra/package.json`, `pnpm-lock.yaml`

**Interfaces que produce**
- Servicio `rabbitmq-setup` en `compose.yaml`: `node:22-alpine`, corre `setup.mjs` y termina. Usa la API de administración con `RABBITMQ_USER` y `RABBITMQ_PASSWORD`. Se puede repetir sin efectos. Los 6 servicios dependen de él con `service_completed_successfully`.
- Variables: `GATEWAY_MQ_PASSWORD`, `EVENTOS_MQ_PASSWORD`, `RESERVAS_MQ_PASSWORD`, `PAGOS_MQ_PASSWORD`, `ENTRADAS_MQ_PASSWORD`, `PASARELA_MQ_PASSWORD`. Van dentro de una URL: solo letras y números. Si falta una, `setup.mjs` termina con código 1 y nombra la variable, sin su valor.
- `reservas` depende además de `pagos` con `service_healthy`.
- El administrador queda para `demo:redeliver`, `smoke:f5` y el propio `setup.mjs`.

**Permisos** (usuario = nombre del servicio; toda expresión va anclada con `^…$`)

| Usuario | Configurar | Escribir | Leer |
| --- | --- | --- | --- |
| `gateway` | `demo\.traces`, `amq\.gen-.+` | `amq\.gen-.+` | `demo\.traces`, `amq\.gen-.+` |
| `eventos`, `pasarela-simulada` | `demo\.traces` | `demo\.traces` | nada |
| `reservas` | `ticketera`, `demo\.traces`, `reservas\..+` | igual | `ticketera`, `reservas\..+` |
| `pagos` | `ticketera`, `demo\.traces`, `pagos\..+` | igual | `ticketera`, `pagos\..+` |
| `entradas-avisos` | `ticketera`, `demo\.traces`, `entradas-avisos\..+` | `demo\.traces`, `entradas-avisos\..+` | `ticketera`, `entradas-avisos\..+` |

| Usuario | Claves que publica en `ticketera` | Claves que puede recibir |
| --- | --- | --- |
| `reservas` | `payments\.(charge\|charge\.demo\|refund)`, `reservation\.[a-z_]+` | `payment\.(approved\|rejected\|refunded)` |
| `pagos` | `payment\.(approved\|rejected\|refunded)` | `payments\.(charge\|charge\.demo\|refund)` |
| `entradas-avisos` | ninguna | `reservation\.(confirmed\|demo_expired)` |

En `demo.traces`, cada servicio publica solo `(trace|heartbeat)\.<su nombre>`.

**Pasos**
- [ ] Prueba con un RabbitMQ real (Testcontainers), corriendo `setup.mjs` dos veces. Se rechaza con 403: `gateway` publica `payment.approved` en `ticketera`; `pasarela-simulada` consume `pagos.commands`; `pagos` publica `payments.charge`; `eventos` publica `heartbeat.pagos` en `demo.traces`. Se acepta: `reservas` publica `payments.charge.demo` y `pagos` la recibe en su cola; `gateway` recibe un latido de `eventos` en una cola temporal.
- [ ] Verla fallar, implementar y verla pasar: `pnpm --filter @ticketera/infra test:int`.
- [ ] `docker compose --env-file .env.example up --build --wait` desde cero termina con código 0, aunque `rabbitmq-setup` ya haya salido. Luego `smoke:f3`, `smoke:f5` y `smoke:f6`: PASA. Ningún log dice `ACCESS_REFUSED`.

**Criterios de aceptación**
- CA4.1 Ningún servicio de aplicación recibe `RABBITMQ_USER` ni `RABBITMQ_PASSWORD`.
- CA4.2 `docker compose stop rabbitmq` y `start rabbitmq` siguen funcionando como dice el README.

## Lote 3

### Tarea 5: producción, reinicio y proxy

**Archivos**
- Crear: `compose.prod.yaml`, `infra/prod/create-env.sh`, `infra/prod/check-config.mjs`, `infra/prod/reset.sh`, `infra/prod/deploy.sh`, `infra/proxy/compose.yaml`, `infra/proxy/Caddyfile`

**`compose.prod.yaml`**
- `name: ticketera-demo`. Todos los `ports` de `compose.yaml` se quitan con `!reset []` (requiere Compose 2.24.4 o posterior).
- `default` con `internal: true`; `edge`, externa, con nombre `ticketera-edge`. Solo `web` está en ambas, con el alias `ticketera-web`.
- Valores fijos de la decisión 8, en `gateway` y, para el login, también en `web`.
- Imágenes `ticketera-demo/<servicio>:${RELEASE}`. Todos con `restart: unless-stopped` (menos `rabbitmq-setup`) y registros de 10 MB × 3 archivos.
- Límites iniciales, **sin medir**; T7 los ajusta. Suman unos 3,2 GB con el proxy (128 MB):

| Contenedor | Memoria | CPU |
| --- | --- | --- |
| `postgres`, `rabbitmq` | 512 MB cada uno | 1 |
| `web` | 384 MB | 1 |
| Los 6 servicios de NestJS | 256 MB cada uno | 0,5 |
| `redis`, `mailpit` | 64 MB cada uno | 0,25 |

**Aprobado (2026-12-27), tras medir en T7.** Reemplaza la tabla: `rabbitmq` 384 MB; `postgres`, `gateway` y `web` 256 MB; los otros cinco servicios de NestJS 192 MB; `redis` y `mailpit` 64 MB; las CPU no cambian. Suman 2240 MB en marcha. Todos con `oom_score_adj: 500` y `cpu_shares: 256`, para que la demo ceda ante los otros proyectos del servidor. Como el servidor ya tiene un proxy en 80 y 443, `web` publica un puerto solo en `127.0.0.1` (`compose.host-proxy.yaml`) y `check-config` lo admite como única excepción.

**Scripts** (`sh`, con Docker, Git y `openssl`; el servidor no necesita Node)
- `create-env.sh`: crea `.env` con permisos 600 y un `openssl rand -hex 32` por secreto. Se niega si el archivo ya existe. Incluye `COMPOSE_FILE=compose.yaml:compose.prod.yaml`, `EVENTOS_TIMEOUT_MS=2000`, `LOG_LEVEL=info` y vacías las contraseñas de usuarios fijos y de carga.
- `check-config.mjs`: recibe por la entrada estándar `docker compose config --format json` y corre en un contenedor `node:22-alpine`. Falla, nombrando el servicio y la variable pero nunca el valor, si: algún servicio publica puertos; otro que no sea `web` está en `edge`; falta un límite de memoria; un valor de la decisión 8 no es el esperado; un secreto contiene `change-me` o tiene menos de 32 caracteres.
- `reset.sh`: con `flock`, para que no corran dos a la vez. `down -v --remove-orphans` y `up -d --wait --no-build` del proyecto `ticketera-demo`, con un `JWT_SECRET` nuevo solo en el entorno. Si el `up` falla, un reintento; si vuelve a fallar, código 1. Una línea con fecha por paso.
- `deploy.sh`: exige un árbol de Git limpio, escribe `RELEASE` (commit corto) en `.env`, corre `check-config`, construye si faltan las imágenes de ese commit y llama a `reset.sh`. Volver atrás es `git checkout <commit anterior>` y `deploy.sh`.

**Proxy** (proyecto `ticketera-proxy`, volumen propio para los certificados)
- `caddy`, con una versión exacta. Dirección por `SITE_ADDRESS`; puertos por `HTTP_PORT` y `HTTPS_PORT`, 80 y 443 por defecto. Solo en la red `ticketera-edge`.
- Envía todo a `ticketera-web:3000`, con `X-Forwarded-For` **sobrescrito** por la IP de la conexión y sin proxies de confianza por delante.
- Cuerpo máximo de 1 MB. Cabeceras `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin` y `X-Frame-Options: DENY`. `Strict-Transport-Security` con `HSTS_MAX_AGE`, 0 por defecto: activarlo en `localhost` afectaría a otros proyectos del equipo.
- Si `web` no responde: 503 con «La demo se está reiniciando. Vuelve en unos minutos.» y `Retry-After: 120`.

**Pasos**
- [ ] `check-config` pasa con un `.env` de `create-env.sh` y falla en cada uno de estos casos: un puerto publicado, `gateway` en `edge`, `TRUST_PROXY: "false"`, un servicio sin límite y un secreto `change-me`.
- [ ] Levantar proxy y demo en local. `docker compose ps` no muestra puertos publicados fuera del proxy.
- [ ] `docker compose up --build --wait` sin `compose.prod.yaml` funciona como antes.

### Tarea 6: `pnpm smoke:public`

**Archivos**
- Crear: `scripts/smoke-public.mjs`
- Modificar: `package.json` (solo `scripts`)

Uso: `PUBLIC_URL=https://… pnpm smoke:public`. Solo módulos de Node y solo pedidos públicos: sin Docker ni SSH. Crea 5 invitados y agota el cupo de la IP por 10 minutos: lo avisa al empezar.

| Paso | Exige |
| --- | --- |
| 1. HTTPS | Certificado válido; `http://` redirige a `https://` (se omite si el puerto no es 443); cabeceras de T5 |
| 2. Cerrado | `POST /api/auth/login` da 404; `/api/metrics` da 404; `/login` no trae el formulario de contraseña |
| 3. Sesión | Cookie con `Secure`, `HttpOnly` y `SameSite=Lax` |
| 4. Consola | El invitado A recibe por `/api/demo/stream` un estado en menos de 5 s y otro en los 5 s siguientes, con los 6 servicios arriba |
| 5. Compra | A compra: `CONFIRMED` y entrada con QR |
| 6. Falla ajena | B paga con «Hacer fallar pagos» y se rechaza; durante los 15 s siguientes, A compra y queda `CONFIRMED` |
| 7. Acaparamiento | 7 asientos: 400. Segunda retención en el mismo evento: 409. Más de 30 escrituras por minuto: 429 |
| 8. IP real | Se crean invitados hasta el 429, que llega tras el quinto. Repetir con `x-forwarded-for` inventado sigue dando 429 |
| 9. Puertos | Sin conexión TCP a 3000, 4000 a 4004, 4010, 5432, 5433, 5672, 6379, 6380, 8025, 1025, 9464 y 15672. Se omite en `localhost` |

- [ ] Paso 7: comprobar también el código de error de `packages/contracts/src/api.ts` (`active_hold_exists`, `rate_limited`). Lo hace un tercer invitado, para no gastar el cupo de escrituras de A y B; el paso 8 crea los dos que faltan.
- [ ] Paso 9: nombrar cada puerto abierto. Si es de otro proyecto del servidor, se anota en el documento privado y se excluye con `ALLOWED_PORTS`.
- [ ] El script suelta sus retenciones y apaga la falla al terminar, también si falla. No imprime cookies.
- [ ] Contra la pila normal por HTTP falla en el paso 1 con un mensaje claro. El resultado en verde lo da T7.

## Lote 4

### Tarea 7: ensayo local, medición y documentos (sesión)

**Archivos**
- Crear: `docs/mediciones/<fecha>-circuito-por-via.md`
- Modificar: `README.md`, `AGENTS.md`, `docs/arquitectura/README.md`; `compose.prod.yaml` solo si cambian los límites

- [ ] **Clon limpio** en una carpeta temporal, con las demás pilas abajo. `create-env.sh`, `docker network create ticketera-edge`, proxy con `SITE_ADDRESS=localhost` y puertos 8080 y 8443, y `deploy.sh`.
- [ ] `PUBLIC_URL=https://localhost:8443 pnpm smoke:public`: PASA, con `NODE_EXTRA_CA_CERTS` apuntando a la raíz local de Caddy. No se instala en el sistema.
- [ ] **Dos IP distintas:** desde dos contenedores en `ticketera-edge`, uno agota su cupo de invitados y el otro todavía puede entrar.
- [ ] **Aislamiento:** desde el contenedor del proxy, `web:9464` y `gateway:4000` no responden. Desde `pagos`, no hay salida a internet.
- [ ] **Reinicio:** comprar, guardar la cookie y correr `reset.sh` dos veces. 0 invitados, 0 reservas, 4 eventos; la cookie vieja da 401; el certificado es el mismo. Anotar cuánto dura el corte. Durante el corte se ve el aviso.
- [ ] **Reinicio fallido:** con `RELEASE` de una imagen inexistente, `reset.sh` sale con código 1 y se ve el aviso. `deploy.sh` lo recupera.
- [ ] **Caída de un proceso:** `docker compose exec pagos kill 1`; vuelve solo y una compra se aprueba.
- [ ] **Límites:** `docker stats` en reposo, durante `smoke:public` y durante una venta con 100 usuarios (para esta última, un archivo de Compose temporal, fuera del repo, que vuelve a encender el login y los usuarios de carga). Ningún contenedor con `OOMKilled` ni por encima del 80 % de su memoria; si no, subir su límite. Anotar además el espacio que ocupan las imágenes y la construcción.
- [ ] **Medición del circuito:** `smoke:f7` tres veces sobre una pila limpia y con todo commiteado. El informe copia las salidas, con fecha, commit y hardware. El de F7 no se toca.
- [ ] **README:** la fila «Circuit breaker» (repetir el pago con la falla activa entre 10 y 20 s después), «espera 10 segundos», el límite conocido corregido con la cifra nueva y las variables nuevas de `.env`. Hacer los pasos tal como quedaron escritos.
- [ ] `AGENTS.md`: `smoke:public` y los scripts de `infra/prod/`.
- [ ] Limpiar: pilas, red, volúmenes e imágenes del ensayo, y el clon.
- [ ] **Revisión final** por un subagente Opus, con foco en seguridad, antes de tocar el servidor.

**Verificación:** `pnpm typecheck && pnpm lint && pnpm test:all`, los smokes de T3 y T4 y `test:e2e`: PASA.

## Lote 5

### Tarea 8: revisar y preparar el servidor (sesión y propietario)

**Archivos**
- Crear: `docs/privado/infra-y-deploy/<fecha>-publicacion-f9.md` (repo privado), con los datos del servidor, lo autorizado y lo hecho

- [ ] **Propietario:** responder las preguntas 1 a 8 y dar el acceso acordado.
- [ ] **Solo lectura,** con su sí: sistema y arquitectura, memoria y disco libres, versiones de Docker y Compose, qué ocupa los puertos 80 y 443, firewall, zona horaria, y si hay otros proyectos que no se deben afectar.
- [ ] **Condiciones para seguir:** Compose 2.24.4 o posterior; memoria libre de al menos la suma de límites más 1 GB; disco libre de al menos el doble de lo medido en T7; misma arquitectura que el ensayo o repetir ahí la construcción. Si algo no se cumple, parar y consultar.
- [ ] **Elegir la entrada** según lo que haya en 80 y 443:
  - *Libres:* el proxy de T5.
  - *Ocupados por un proxy existente:* se reutiliza y no se levanta el nuestro. Debe cumplir lo mismo que el de T5: sobrescribir `X-Forwarded-For`, no acumular los eventos de `/api/demo/stream` y aceptar conexiones de 15 minutos. Se conecta a `ticketera-edge` si es un contenedor; si corre en el sistema, `web` publica un puerto solo en `127.0.0.1` con un archivo local y `check-config` lo admite como única excepción. El cambio en ese proxy se muestra antes y lo aprueba el propietario.
- [ ] **Propietario:** crear el registro DNS `A` del subdominio. Sin `AAAA`, salvo que se compruebe que la IP real llega también por IPv6: si no, todos esos visitantes compartirían un mismo cupo.
- [ ] **Propietario:** abrir 80 y 443 en el firewall, si no lo están.

## Lote 6

### Tarea 9: publicar y comprobar (sesión, con el sí del propietario)

- [ ] Merge de `feat/f9-publicacion` a `main` y push, **con su sí explícito.**
- [ ] En el servidor: clonar el repo público, `create-env.sh`, crear la red, levantar la entrada y `deploy.sh`.
- [ ] Desde el equipo del propietario: `PUBLIC_URL=https://<subdominio> pnpm smoke:public`: PASA los 9 pasos.
- [ ] **Propietario:** con el cupo de esa IP agotado, entrar desde el teléfono con datos móviles. Entra: cada visitante tiene su propio límite. Comprar y mirar la consola.
- [ ] Correr `reset.sh` a mano una vez y repetir la compra.
- [ ] Programar `reset.sh` a la hora elegida, con zona horaria explícita y salida a un registro. **Al día siguiente:** el registro termina bien, no quedan invitados del día anterior y `smoke:public` vuelve a pasar.
- [ ] Vigilancia externa: `https://<subdominio>/api/health/ready` y `/login`, con una pausa durante el reinicio.
- [ ] Con dos noches en verde, subir `HSTS_MAX_AGE` a 2592000 (30 días).
- [ ] Comprobar que los demás proyectos del servidor siguen respondiendo como antes de empezar.

**Si algo sale mal:** `git checkout <commit anterior>` y `deploy.sh`. Para retirar la demo: `down` de los dos proyectos y quitar la tarea programada y el DNS. No hay datos que migrar.

### Tarea 10: cierre (sesión)

**Archivos**
- Modificar: `README.md` (enlace a la demo y aviso de que se reinicia cada noche), `docs/hoja-de-ruta.md`, `docs/00-inicio.md`

- [ ] Actualizar los tres documentos y la bitácora privada. Merge y push con el sí del propietario.
- [ ] Borrar del servidor lo que ya no haga falta, por su nombre exacto.

## Cómo se comprueba F9 completa

| Criterio «Terminada cuando» (hoja de ruta) | Prueba |
| --- | --- |
| La demo responde en el subdominio público | T9: `smoke:public`, pasos 1 a 5, y la compra desde el teléfono |
| Se reinicia sola cada noche | T9: registro y comprobación del día siguiente |
| Nada más queda expuesto | T5: `check-config`. T9: `smoke:public`, pasos 2 y 9 |
| Los límites contra el acaparamiento se comprueban ahí | T9: `smoke:public`, pasos 7 y 8 |
| Un circuito por vía (Aprobado 2026-12-27) | T1, T3 y T7: 12 de 12. T9: paso 6 |

## Preguntas abiertas

Las 1 a 8 hacen falta para el servidor (lote 5) y siguen **pendientes**. Las 9 a 11 quedaron **aprobadas el 2026-12-27** como se recomendó.

1. **¿Qué servidor de OVH exactamente, y tiene otros proyectos?** Recomendación: uno que ya tengas, si cumple las condiciones de T8. La demo pide unos 3,2 GB de memoria como máximo, y sus límites evitan que le quite recursos a lo demás. Si queda justo, conviene otro servidor antes que bajar los límites.
2. **¿Qué subdominio?** Recomendación: `ticketera.<un dominio tuyo>`. Es gratis, el certificado es automático y suma a tu portafolio. Falta saber dónde se administra ese DNS y si pasa por un servicio intermedio como Cloudflare: en ese caso la IP real llega de otra forma y hay que ajustar el proxy.
3. **¿Ya hay un proxy en los puertos 80 y 443?** Recomendación: si lo hay, reutilizarlo; dos no pueden usar los mismos puertos y reemplazarlo pone en riesgo lo demás. Si están libres, Caddy, porque obtiene y renueva los certificados solo.
4. **¿Qué acceso das?** Recomendación: una llave SSH propia para esta tarea, con un usuario que pueda usar Docker, y retirarla al terminar. Ese permiso equivale a ser administrador del servidor: por eso la primera visita es solo de lectura y cada cambio se pide. La alternativa es que tú ejecutes los comandos y me pases el resultado: es más lento, pero no das acceso.
5. **¿Qué pasos haces tú?** Recomendación: DNS, firewall, todo lo que pida `sudo`, la prueba desde el teléfono y el sí final. La sesión hace el resto.
6. **¿A qué hora se reinicia?** Recomendación: 05:00 de Chile (`America/Santiago`), borrando y recreando todo. Es cuando menos visitas se esperan. Alternativa: vaciar tablas sin corte, con más código que mantener y más formas de dejar algo a medias.
7. **¿Sin copias de seguridad?** Recomendación: sí, sin copias. Los datos son ficticios y se borran cada noche. No cambia las copias que ya tenga el servidor para otros proyectos.
8. **¿Construir las imágenes en el servidor?** Recomendación: sí, por simplicidad y porque no agrega credenciales. Si el servidor tiene poca CPU o disco, se construyen en tu equipo y se copian por SSH.
9. **¿Enfriamiento de 10 s y cierre automático del circuito de demo a los 60 s?** Recomendación: ambos. Sin el primero, un visitante solo no puede ver el circuito abierto en acción; sin el segundo, el circuito de demo queda semiabierto hasta que alguien use «Lentitud».
10. **¿Exponer solo `web`?** Recomendación: sí. Todo lo público de `gateway` ya pasa por `/api`, y queda una puerta menos que cuidar.
11. **¿Autorizas las descargas?** La imagen oficial `caddy` y `amqplib` en `infra`, que ya usa el proyecto. Recomendación: sí. Sin Caddy no se puede ensayar el HTTPS en local.

## Encargos

| Encargo | Tarea | Quién | Lote |
| --- | --- | --- | --- |
| E109 | T1 circuito por vía | Implementador | 1 |
| E110 | T2 enfriamiento y texto | Implementador | 1 |
| E111 | T3 smokes y E2E | Implementador | 2 |
| E112 | T4 usuarios de RabbitMQ y arranque | Implementador | 2 |
| E113 | T5 producción, reinicio y proxy | Implementador | 3 |
| E114 | T6 `smoke:public` | Implementador | 3 |
| — | T7 ensayo local y documentos | Sesión | 4 |
| — | T8 revisar y preparar el servidor | Sesión y propietario | 5 |
| — | T9 publicar · T10 cierre | Sesión y propietario | 6 |

## Lotes

| Lote | Tareas | Archivos que tocan | Pruebas existentes que cambia | Depende de |
| --- | --- | --- | --- | --- |
| 1 | T1 circuito · T2 enfriamiento y texto | T1: `services/pagos/{src,test}/**`. T2: `services/gateway/src/config.ts`, `compose.yaml`, `.env.example`, `apps/web/src/components/BreakerBadge.tsx` y sus pruebas | `services/pagos/test/{circuit-breaker,charge.executor,config}.test.ts`, `services/pagos/test/{demo-lane,charge-resilience,metrics,telemetry,refund}.int.test.ts`, `services/gateway/test/{config.test,fault-cooldown.int.test}.ts`, `apps/web/src/components/BreakerBadge.test.tsx`, `apps/web/e2e/visual/__screenshots__/consola-circuito-abierto-*.png` | F8 en `main` y plan aprobado |
| 2 | T3 smokes y E2E · T4 RabbitMQ y arranque | T3: `scripts/smoke-{f4,f6,f7}.mjs`, `apps/web/e2e/demo.e2e.ts`. T4: `infra/rabbitmq/setup.mjs`, `infra/test/rabbitmq-permissions.int.test.ts`, `infra/package.json`, `pnpm-lock.yaml`, `compose.yaml`, `.env.example` | `apps/web/e2e/demo.e2e.ts` | Lote 1 |
| 3 | T5 producción y proxy · T6 `smoke:public` | T5: `compose.prod.yaml`, `infra/prod/{create-env.sh,check-config.mjs,reset.sh,deploy.sh}`, `infra/proxy/{compose.yaml,Caddyfile}`. T6: `scripts/smoke-public.mjs`, `package.json` (solo `scripts`) | — | Lote 2 |
| 4 | T7 ensayo local | `docs/mediciones/<fecha>-circuito-por-via.md`, `README.md`, `AGENTS.md`, `docs/arquitectura/README.md`, `compose.prod.yaml` (límites) | — | Lote 3 |
| 5 | T8 servidor | `docs/privado/infra-y-deploy/<fecha>-publicacion-f9.md` | — | Lote 4, preguntas 1 a 8 |
| 6 | T9 publicar; después, T10 cierre | `README.md`, `docs/hoja-de-ruta.md`, `docs/00-inicio.md` | — | Lote 5 y el sí a publicar |

## Dependencias nuevas

`amqplib` · `@types/amqplib`

Solo en `infra`, como dependencias de desarrollo y con la versión que ya usa `services/pagos`. Imagen de Docker nueva: `caddy`.
