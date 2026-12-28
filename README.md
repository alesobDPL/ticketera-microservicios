# ticketera-microservicios

Una ticketera con mapa de asientos hecha como microservicios, para ver y explicar cómo se coordinan servicios distribuidos **y qué hacen cuando algo falla**. Los pagos y los correos son simulados: no se cobra nada ni sale ningún correo de tu equipo.

Hecha con TypeScript, NestJS, Next.js, PostgreSQL, RabbitMQ y Redis.

![Compra completa con el modo demo activo: se eligen dos asientos, se paga, los cuatro pasos de la saga quedan en «Listo» y aparece la entrada con su código QR.](docs/demo/compra.gif)

## Qué demuestra

- **Ningún asiento se vende dos veces,** aunque muchos compradores pidan el mismo a la vez.
- **Saga con compensación** (una compra en varios pasos, con marcha atrás): si el pago falla, los asientos se liberan; si llega tarde, además se reembolsa.
- **Mensajes que no se pierden ni se procesan dos veces** sobre RabbitMQ: cada mensaje de la compra se guarda junto con el dato y se envía después (outbox), y quien lo recibe ignora las copias (idempotencia).
- **Resiliencia frente a la pasarela de pagos:** timeout, reintentos con esperas cada vez más largas (backoff) y circuit breaker, que deja de llamar a un servicio que está fallando.
- **Una consola en vivo** (con «Modo demo» aparece el panel «Detrás de escena») que muestra qué pasa entre los servicios mientras compras, con botones para provocar fallas.

![Pago lento: la consola muestra el primer intento con timeout, la reserva se vence a propósito y la pantalla termina en «Venció; el cobro fue reembolsado».](docs/demo/pago-tardio.gif)

## Cómo correrlo

Necesitas **Git** y **Docker con Compose**. Los comandos de la [tabla de patrones](#cómo-provocar-cada-patrón) piden además **Node 22**, sin instalar dependencias.

```bash
git clone https://github.com/alesobDPL/ticketera-microservicios.git
```

```bash
cd ticketera-microservicios
```

```bash
cp .env.example .env
```

```bash
docker compose up --build --wait
```

Si ya tenías un `.env` de antes, agrega las variables `*_MQ_PASSWORD` de `.env.example` (cada servicio entra a RabbitMQ con su propio usuario). La primera construcción descarga imágenes y dependencias y tarda varios minutos. Cuando termina:

- **Tienda:** <http://localhost:3000>. Pulsa «Entrar» y luego «Entrar como demo».
- **Correos:** <http://localhost:8025> (Mailpit).

La pila usa los puertos 3000, 4000, 4001, 4002, 5433, 5672, 6380, 8025, 1025 y 15672, todos solo en `127.0.0.1`. Si alguno está ocupado, cierra el programa que lo usa y repite el `up`. Para saber cuál es: `lsof -i :3000` (Linux y macOS) o `netstat -ano | findstr :3000` (Windows), cambiando el número de puerto. Solo los de PostgreSQL y Redis se pueden cambiar en `.env` (`POSTGRES_HOST_PORT`, `REDIS_HOST_PORT`).

Se permiten **5 entradas de invitado cada 10 minutos.** Si las agotas, entra con el formulario de correo y contraseña como `ana@demo.local` o `bruno@demo.local`; las contraseñas son `FIXED_USER_1_PASSWORD` y `FIXED_USER_2_PASSWORD` de tu `.env`.

Para bajar la pila conservando los datos:

```bash
docker compose down
```

Si levantaste Uptime Kuma, agrega `--profile ops` después de `compose`. Para bajarla y **borrar las bases de datos:**

```bash
docker compose down -v
```

## Recorrido de 2 minutos

**Una compra normal**

1. Entra como demo y abre **Gala de Verano**.
2. Activa el interruptor **Modo demo**.
3. Elige dos asientos, pulsa **Retener asientos** y luego **Pagar (simulado)**.
4. Mira el panel «Detrás de escena» (la consola; en pantallas angostas queda plegada abajo): Reservas, Pagos, Entradas y Avisos pasan a **Listo**, y la pantalla queda en **Pago aprobado** con la entrada y su QR.

**Un pago que llega tarde**

1. Vuelve a Eventos, abre otro evento y, en la consola, activa **Lentitud**. El panel sigue mostrando la compra anterior hasta que empieces esta.
2. Retén un asiento y paga.
3. En cuanto veas **Intento 1 de 4: timeout**, pulsa **Vencer reserva ya**, debajo del log (baja hasta él si no se ve). Tienes unos 7 segundos: si llegas tarde, el pago se aprueba; espera 10 segundos y repite.
4. La reserva vence, el cobro se aprueba después y la pantalla termina en **Venció; el cobro fue reembolsado**.

«Lentitud» se apaga sola a los 2 minutos, o al pulsarla otra vez.

Las compras de invitados vencen a los 30 minutos: los asientos se liberan y las entradas quedan como «Demo vencida».

## Arquitectura

```mermaid
flowchart LR
  web[web · Next.js] -->|HTTP + SSE consola| gw[gateway]
  gw -->|HTTP| ev[eventos]
  gw -->|HTTP| rs[reservas]
  gw -->|HTTP| ea[entradas-avisos]
  rs -- payments.charge / payments.refund --> mq[(RabbitMQ)]
  mq --> pg[pagos]
  pg -->|HTTP · timeout + breaker + clave| ps[pasarela-simulada]
  pg -- payment.approved / rejected / refunded --> mq
  mq --> rs
  rs -- reservation.confirmed --> mq
  mq --> ea
  ea --> mp[Mailpit]
  mq -.->|demo.traces| gw
  gw & ev & rs & pg & ea --- db[(PostgreSQL · 5 bases)]
  gw & rs --- rd[(Redis)]
```

| Componente | De qué se ocupa |
| --- | --- |
| `web` | Tienda y consola demo (Next.js). Solo habla con `gateway` |
| `gateway` | Sesiones, rate limit, rutas públicas y el stream de la consola |
| `eventos` | Catálogo y plano de asientos |
| `reservas` | Estado de cada asiento, retenciones y la saga de compra |
| `pagos` | Cobro con timeout, reintentos, circuit breaker y reembolso |
| `entradas-avisos` | Entrada con QR y correo |
| `pasarela-simulada` | Hace de proveedor de pagos externo, con fallas a pedido |

Los cinco servicios que guardan datos tienen cada uno su base y un usuario de PostgreSQL que no puede entrar a las de los demás.

## Cómo provocar cada patrón

Para los botones hace falta **Modo demo**. Los comandos se ejecutan en la carpeta del proyecto.

Entre dos pagos con falla activa («Hacer fallar pagos» o «Lentitud») **espera 10 segundos**: antes, la tienda responde «Demasiados intentos».

| Patrón | Pasos | Qué se ve |
| --- | --- | --- |
| Concurrencia de asientos | Abre el mismo evento en tu navegador y en una ventana de incógnito. Marca el mismo asiento en ambas y retenlo en una. Con carga: `node scripts/load-hold.mjs` | La otra avisa «Esos asientos ya no están disponibles». El script termina con `INVARIANTE OK` |
| Retención con vencimiento | Retén un asiento y pulsa «Vencer reserva ya» | El asiento vuelve a estar libre para todos |
| Idempotencia del pago | Abre las herramientas del navegador (F12, pestaña Red) y paga. Clic derecho en el pedido `pay` → «Copiar como fetch», pégalo en la consola de F12 y ejecútalo | El pedido repetido responde 202 con el estado actual y no hay un segundo cobro. El doble clic ni llega a repetirlo: el botón se bloquea |
| Saga con compensación | Activa «Hacer fallar pagos», retén y paga | «El pago fue rechazado»: no se cobra y los asientos se liberan |
| Circuit breaker | 1. Activa «Hacer fallar pagos», retén y paga. 2. Sin apagar la falla, retén otro asiento y paga entre 10 y 20 s después del primer «Pagar». 3. En una ventana de incógnito (otro comprador, sin falla), compra un asiento | Tras 4 fallas el circuito de la demo se abre y el segundo pago se rechaza al instante con «Circuito abierto: no se llamó a la pasarela». La compra sin falla se aprueba: va por otro circuito. A los 15 s el de la demo pasa a semiabierto y a los 60 s se cierra solo |
| Timeout y reintentos | Activa «Lentitud», retén y paga | Dos intentos con timeout y el tercero aprobado, con las esperas a la vista |
| Pago tardío y reembolso | El segundo [recorrido](#recorrido-de-2-minutos) | «Venció; el cobro fue reembolsado» |
| Consumidor idempotente | Haz una compra. `node scripts/demo-redeliver.mjs` lista los últimos mensajes; repítelo con al final el `messageId` de uno que tenga consumidor. El script sugiere `pnpm demo:redeliver`, que es lo mismo | El mensaje entra dos veces y se procesa una: «duplicado ignorado» |
| Outbox transaccional | Retén un asiento, ejecuta `docker compose stop rabbitmq`, paga y, antes de 2 minutos, `docker compose start rabbitmq` | El pago queda «Procesando pago» y se completa al volver la cola. Mientras tanto la consola muestra los servicios «Sin datos», porque su estado también viaja por RabbitMQ |
| Health checks | `docker compose stop eventos` y mira la consola; vuelve con `docker compose start eventos`. Opcional, Uptime Kuma: `node scripts/kuma-setup.mjs`, en <http://localhost:3001> (usuario `admin`, contraseña `KUMA_PASSWORD` de tu `.env`) | El servicio aparece «Caído» |
| Logs con correlation id | Haz una compra, copia el id de 8 caracteres que se repite en las líneas del log en vivo (no es el «Código de compra») y búscalo en `docker compose logs` | El mismo id en todos los servicios que participaron |
| Rate limit | `node -e "Promise.all(Array.from({length:320},()=>fetch('http://localhost:4000/events'))).then(r=>console.log(r.filter(x=>x.status===429).length,'respuestas 429'))"` | Las que pasan de 300 por minuto reciben 429 |
| Consumidores en competencia | `docker compose up -d --wait --scale pagos=2` y haz varias compras | Los cobros se reparten entre las dos réplicas (`docker compose logs pagos`) |

## ¿Por qué no un monolito?

Para este tamaño, **un monolito sería la opción razonable.** Se eligieron microservicios para mostrar la coordinación entre servicios, que es justamente lo que un monolito evita.

| Tema | Lo que se gana aquí | Lo que cuesta | Con un monolito |
| --- | --- | --- | --- |
| Datos | Cada servicio es dueño de sus tablas | No hay `JOIN` entre servicios; `gateway` compone las respuestas | Una base y una consulta |
| Consistencia | Cada paso se confirma por separado | Saga, compensaciones, outbox e idempotencia | Una transacción de base de datos |
| Fallas | Una pasarela lenta no bloquea el resto | Timeouts, reintentos, colas y circuit breaker que mantener | Menos piezas que puedan fallar |
| Despliegue | Cada servicio se puede reiniciar solo, y `pagos` puede correr con 2 réplicas | Varios contenedores, RabbitMQ y Redis | Un proceso y una base |
| Depuración | Trazas con un mismo id a través de los servicios | Sin ese id, un error cruza varios logs | Un solo stack trace |

La saga está **orquestada en `reservas`**: la máquina de estados vive en un lugar y se puede seguir. Con coreografía, cada servicio reaccionaría a los eventos de los otros y la compensación quedaría repartida.

Todo corre en **un solo servidor**: lo distribuido está en los procesos, las bases y la mensajería separados, no en tener varias máquinas.

## Resultados medidos

Medido el 2026-12-27 sobre el commit `18590b5`, en un AMD Ryzen 5 5500U (12 hilos) con 15 GiB de RAM. **Un solo portátil, con k6 en la misma máquina: no es la capacidad en un servidor.** Los límites por IP y por usuario se subieron para la prueba. Informe completo: [se abrió la venta](docs/mediciones/2026-12-27-se-abrio-la-venta.md).

Apertura de una venta de 112 asientos, 3 corridas por cada carga de 100, 300 y 500 usuarios:

| Usuarios | p95 de la retención, mediana (rango) |
| --- | --- |
| 100 | 381 ms (178 a 474) |
| 300 | 476 ms (382 a 575) |
| 500 | 790 ms (720 a 875) |

En las 9 corridas hubo **0 asientos repetidos y 0 respuestas 5xx**. Con 2 réplicas de `pagos`, 12 cobros se repartieron 7 y 5, 6 y 6, y 7 y 5 en tres pruebas.

## Límites conocidos

- **La falla de pagos se comparte entre quienes la prueban.** Los cobros con falla usan su propio circuit breaker: con un invitado insistiendo, las compras normales se aprobaron 12 de 12 ([medición](docs/mediciones/2026-12-27-circuito-por-via.md)). Pero si otra persona acaba de activar la falla, tu cobro de prueba puede ser frenado enseguida.
- **La demo pública tiene topes,** porque comparte servidor: por IP, 30 invitados nuevos al día, 36 asientos retenidos o comprados y 120 escrituras por minuto, y 600 escrituras por minuto entre todos. En local vienen apagados. Corre con una sola CPU como máximo ([medición](docs/mediciones/2026-12-27-una-cpu.md)).
- **Los pagos y los correos son simulados.**
- **Es un solo servidor,** sin Kubernetes, escalado automático ni alta disponibilidad.

## Desarrollo y documentación

- Comandos de pruebas y comprobaciones: [AGENTS.md](AGENTS.md).
- `apps/web` (Next.js), `services/` (un servicio por carpeta), `packages/` (contratos, mensajería y observabilidad), `infra/`, `load/k6/` y `scripts/`.
- [Diseño](docs/superpowers/specs/2026-12-15-ticketera-mvp-design.md), [hoja de ruta](docs/hoja-de-ruta.md) y [medición de carga](docs/mediciones/2026-12-27-se-abrio-la-venta.md), [del circuito](docs/mediciones/2026-12-27-circuito-por-via.md) y [con una CPU](docs/mediciones/2026-12-27-una-cpu.md).

El proyecto se desarrolló con agentes de IA bajo dirección y aprobación humana.

Licencia [MIT](LICENSE).
