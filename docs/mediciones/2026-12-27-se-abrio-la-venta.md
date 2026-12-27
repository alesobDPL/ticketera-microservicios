# Se abrió la venta · 2026-12-27

[Hoja de ruta](../hoja-de-ruta.md) · [Diseño, sección 10](../superpowers/specs/2026-12-15-ticketera-mvp-design.md)

Medición final de F7 sobre el commit `18590b5`, en una pila levantada desde cero. Cada cifra de este documento está en las salidas copiadas abajo.

## Qué muestra

- **Ningún asiento quedó en dos reservas:** la consulta de invariante salió sin filas en las 9 corridas, y cada respuesta 201 tenía asientos distintos.
- **Sin errores 5xx** con 100, 300 y 500 usuarios que parten a la vez sobre un evento de 112 asientos. Los 409 son el resultado esperado: otra persona tomó el asiento primero.
- **La latencia sube con los usuarios** (mediana del p95: 381, 476 y 790 ms). La variación entre corridas es grande, sobre todo con 100 usuarios (178 a 474 ms).

## Cómo leerlo

- Es **un solo portátil de desarrollo**, con k6 compitiendo por la misma CPU que los servicios. No es la capacidad del sistema en un servidor.
- No hay umbral de latencia: es una medición.
- Los límites por IP y por usuario se subieron para la prueba.

## Informe de k6

Generado por `pnpm load:sale`. «Node en el script» es el del equipo que lanza la prueba.

- Fecha: 2026-12-27T15:06:33.577Z
- Commit: 18590b5
- CPU: AMD Ryzen 5 5500U with Radeon Graphics (12 hilos)
- RAM: 15 GiB
- Sistema: Debian GNU/Linux 13 (trixie), Linux 6.12.122+deb13-amd64 (x64)
- Docker 29.10.2, Compose 5.8.1
- k6 v0.57.0 (commit/50afd82c18, go1.23.6, linux/amd64)
- Node: v22.24.0 en los servicios, v26.15.1 en el script
- Evento: Festival Rock del Sur, 112 asientos
- Límites subidos para la prueba: RATE_LIMIT_WRITE=100000/60, RATE_LIMIT_READ=100000/60, RATE_LIMIT_GUEST=100000/60, RATE_LIMIT_LOGIN=100000/60
- k6 corre en la misma máquina que los servicios.
- Calentamiento descartado: 100 usuarios, una corrida.

**Resultado:** INVARIANTE OK en todas las corridas

### 100 usuarios (3 corridas)

| Medida | Mediana | Rango |
| --- | --- | --- |
| Respuestas 201 | 55 | 54 – 62 |
| Respuestas 409 | 184 | 114 – 198 |
| Respuestas 5xx | 0 | 0 – 0 |
| 5xx al leer asientos | 0 | 0 – 0 |
| Asientos vendidos (retenidos, de 112) | 112 | 112 – 112 |
| p95 de POST /reservations (ms) | 380.69 | 178.05 – 474.13 |
| p99 de POST /reservations (ms) | 484.2 | 203.72 – 520.86 |
| Duración hasta agotar (ms) | 1750 | 1141 – 1964 |

Invariante: sin filas en 3 de 3 corridas completas.

### 300 usuarios (3 corridas)

| Medida | Mediana | Rango |
| --- | --- | --- |
| Respuestas 201 | 61 | 58 – 65 |
| Respuestas 409 | 275 | 243 – 282 |
| Respuestas 5xx | 0 | 0 – 0 |
| 5xx al leer asientos | 0 | 0 – 0 |
| Asientos vendidos (retenidos, de 112) | 112 | 112 – 112 |
| p95 de POST /reservations (ms) | 476.45 | 381.92 – 575.26 |
| p99 de POST /reservations (ms) | 529.26 | 435.89 – 644.19 |
| Duración hasta agotar (ms) | 2055 | 1850 – 2114 |

Invariante: sin filas en 3 de 3 corridas completas.

### 500 usuarios (3 corridas)

| Medida | Mediana | Rango |
| --- | --- | --- |
| Respuestas 201 | 61 | 58 – 69 |
| Respuestas 409 | 436 | 368 – 450 |
| Respuestas 5xx | 0 | 0 – 0 |
| 5xx al leer asientos | 0 | 0 – 0 |
| Asientos vendidos (retenidos, de 112) | 112 | 112 – 112 |
| p95 de POST /reservations (ms) | 790.44 | 719.97 – 875.18 |
| p99 de POST /reservations (ms) | 838.47 | 767.14 – 944.15 |
| Duración hasta agotar (ms) | 2862 | 2840 – 3020 |

Invariante: sin filas en 3 de 3 corridas completas.

## Dos réplicas de `pagos` y cobros con falla

Tres corridas seguidas de `pnpm smoke:f7`, sobre la misma base que la venta.

| Medida | Corrida 1 | Corrida 2 | Corrida 3 |
| --- | --- | --- | --- |
| Reparto de 12 cobros entre las 2 réplicas | 7 y 5 | 6 y 6 | 7 y 5 |
| Compra normal con 3 cobros lentos delante (mediana / máximo de 5) | 0,5 / 0,5 s | 0,5 / 1,0 s | 0,5 / 1,0 s |
| Invitado insistente con «Lentitud»: compras normales aprobadas | 12 de 12 | 12 de 12 | 12 de 12 |
| Invitado insistente con «Hacer fallar pagos»: compras normales aprobadas | 8 de 12 | 8 de 12 | 10 de 12 |
| Con «Hacer fallar pagos»: rechazadas con `circuit_open` | 4 | 4 | 2 |
| Con «Hacer fallar pagos»: tiempo con el circuito abierto | 28 % | 28 % | 13 % |

El tiempo con el circuito abierto se lee de la consola, que se entera del paso a semiabierto en el siguiente latido (hasta 5 s después): la cifra sale algo alta.

### Limitación conocida

Con una sola réplica, un invitado que insiste con «Hacer fallar pagos» **todavía hace rechazar compras normales**. La cola aparte separa la espera, pero las dos colas comparten el circuito de la réplica: un cobro con falla suma las 4 fallas que lo abren durante 15 s, y una compra que llega en esa ventana se rechaza sin cobrar y libera sus asientos. No daña datos. Su corrección es requisito para publicar la demo en F9 (**Aprobado 2026-12-27**).

## Barrido de compras demo (`EXPLAIN`)

Sobre la misma base, dentro de una transacción deshecha con `ROLLBACK`, con 448 reservas `CONFIRMED` (el máximo de asientos vendibles) y 50 000 `DEMO_EXPIRED`. La consulta tarda menos de 3 ms, lejos del umbral de 50 ms: **no se agrega índice**.

```text
    status    | count
--------------+-------
 CANCELLED    |   591
 CONFIRMED    |   448
 DEMO_EXPIRED | 50000
(3 rows)

--- ninguna vencida ---
                                                                               QUERY PLAN
------------------------------------------------------------------------------------------------------------------------------------------------------------------------
 Limit  (cost=733.79..735.04 rows=100 width=46) (actual time=0.151..0.160 rows=0 loops=1)
   Buffers: shared hit=22
   ->  LockRows  (cost=733.79..739.31 rows=442 width=46) (actual time=0.148..0.154 rows=0 loops=1)
         Buffers: shared hit=22
         ->  Sort  (cost=733.79..734.89 rows=442 width=46) (actual time=0.145..0.149 rows=0 loops=1)
               Sort Key: confirmed_at
               Sort Method: quicksort  Memory: 25kB
               Buffers: shared hit=22
               ->  Index Scan using reservations_status_expires_at_idx on reservations  (cost=0.41..716.89 rows=442 width=46) (actual time=0.133..0.135 rows=0 loops=1)
                     Index Cond: (status = 'CONFIRMED'::text)
                     Filter: ((buyer_type = 'guest'::text) AND (confirmed_at <= (now() - '00:30:00'::interval)))
                     Rows Removed by Filter: 448
                     Buffers: shared hit=22
 Planning:
   Buffers: shared hit=18
 Planning Time: 0.204 ms
 Execution Time: 0.197 ms
(17 rows)

UPDATE 448
--- todas vencidas ---
                                                                                QUERY PLAN
--------------------------------------------------------------------------------------------------------------------------------------------------------------------------
 Limit  (cost=741.05..742.30 rows=100 width=46) (actual time=1.627..2.334 rows=100 loops=1)
   Buffers: shared hit=1000
   ->  LockRows  (cost=741.05..746.62 rows=446 width=46) (actual time=1.624..2.052 rows=100 loops=1)
         Buffers: shared hit=1000
         ->  Sort  (cost=741.05..742.16 rows=446 width=46) (actual time=1.615..1.743 rows=100 loops=1)
               Sort Key: confirmed_at
               Sort Method: quicksort  Memory: 53kB
               Buffers: shared hit=900
               ->  Index Scan using reservations_status_expires_at_idx on reservations  (cost=0.41..724.00 rows=446 width=46) (actual time=0.027..0.951 rows=448 loops=1)
                     Index Cond: (status = 'CONFIRMED'::text)
                     Filter: ((buyer_type = 'guest'::text) AND (confirmed_at <= (now() - '00:30:00'::interval)))
                     Buffers: shared hit=900
 Planning Time: 0.101 ms
 Execution Time: 2.515 ms
(14 rows)
```

## Tamaño de `outbox` y `processed_messages`

Al final de todo: la venta y las tres corridas de `smoke:f7`. No se borran filas.

| Base | Tabla | Filas | Tamaño |
| --- | --- | --- | --- |
| `entradas_db` | `outbox` | 0 | 24 kB |
| `entradas_db` | `processed_messages` | 166 | 64 kB |
| `pagos_db` | `outbox` | 215 | 192 kB |
| `pagos_db` | `processed_messages` | 215 | 72 kB |
| `reservas_db` | `outbox` | 1070 | 776 kB |
| `reservas_db` | `processed_messages` | 215 | 72 kB |

## Salidas de `smoke:f7`

### Corrida 1

```text
Paso 1 OK (Dos réplicas de pagos en la consola): dos filas de pagos en la consola: 7fe354fdd763=up/closed, 88a705579d79=up/closed
Paso 2 OK (Métricas internas): 6 servicios (7 contenedores) con sus métricas en 9464; :4000/metrics y :3000/api/metrics dan 404
Paso 3 OK (Cobros repartidos): 12 compras de 5 compradores CONFIRMED en 1.1 s; reparto de payments.charge: 7fe354fdd763=7, 88a705579d79=5
Paso 4 OK (Un circuito por réplica): consola y /metrics: 7fe354fdd763=open, 88a705579d79=closed
Paso 5 OK (Réplica detenida con un cobro en curso): 88a705579d79 detenida con el cobro en curso; 7fe354fdd763 lo terminó, reserva CONFIRMED y 1 cobro aprobado en la pasarela
Paso 6 OK (Compra normal con cobros lentos delante): compra normal con 3 lentas delante, 5 veces: mediana 0.5 s, máximo 0.5 s
  Con Lentitud: 12 de 12 compras normales aprobadas, espera máxima 0.5 s, 0 con circuit_open, circuito abierto 0 % del tiempo (cobros con falla del invitado: 4 iniciados y 10 frenados)
  Con Hacer fallar pagos: 8 de 12 compras normales aprobadas, espera máxima 0.5 s, 4 con circuit_open, circuito abierto 28 % del tiempo (cobros con falla del invitado: 4 iniciados y 10 frenados)
Paso 7 OK (Invitado insistente): con Lentitud todas las compras normales se aprobaron; Hacer fallar pagos, solo medido
Paso 8 OK (Invariante de asientos): invariant.sql sin filas
SMOKE F7 OK
```

### Corrida 2

```text
Paso 1 OK (Dos réplicas de pagos en la consola): dos filas de pagos en la consola: 7fe354fdd763=up/closed, ed1372e97d00=up/closed
Paso 2 OK (Métricas internas): 6 servicios (7 contenedores) con sus métricas en 9464; :4000/metrics y :3000/api/metrics dan 404
Paso 3 OK (Cobros repartidos): 12 compras de 5 compradores CONFIRMED en 1.1 s; reparto de payments.charge: 7fe354fdd763=6, ed1372e97d00=6
Paso 4 OK (Un circuito por réplica): consola y /metrics: 7fe354fdd763=open, ed1372e97d00=closed
Paso 5 OK (Réplica detenida con un cobro en curso): ed1372e97d00 detenida con el cobro en curso; 7fe354fdd763 lo terminó, reserva CONFIRMED y 1 cobro aprobado en la pasarela
Paso 6 OK (Compra normal con cobros lentos delante): compra normal con 3 lentas delante, 5 veces: mediana 0.5 s, máximo 1.0 s
  Con Lentitud: 12 de 12 compras normales aprobadas, espera máxima 0.5 s, 0 con circuit_open, circuito abierto 0 % del tiempo (cobros con falla del invitado: 4 iniciados y 11 frenados)
  Con Hacer fallar pagos: 8 de 12 compras normales aprobadas, espera máxima 0.5 s, 4 con circuit_open, circuito abierto 28 % del tiempo (cobros con falla del invitado: 4 iniciados y 10 frenados)
Paso 7 OK (Invitado insistente): con Lentitud todas las compras normales se aprobaron; Hacer fallar pagos, solo medido
Paso 8 OK (Invariante de asientos): invariant.sql sin filas
SMOKE F7 OK
```

### Corrida 3

```text
Límite de invitados alcanzado: se espera 118 s.
Paso 1 OK (Dos réplicas de pagos en la consola): dos filas de pagos en la consola: 7fe354fdd763=up/closed, a91066cf6e69=up/closed
Paso 2 OK (Métricas internas): 6 servicios (7 contenedores) con sus métricas en 9464; :4000/metrics y :3000/api/metrics dan 404
Paso 3 OK (Cobros repartidos): 12 compras de 5 compradores CONFIRMED en 1.1 s; reparto de payments.charge: 7fe354fdd763=7, a91066cf6e69=5
Paso 4 OK (Un circuito por réplica): consola y /metrics: 7fe354fdd763=open, a91066cf6e69=closed
Paso 5 OK (Réplica detenida con un cobro en curso): a91066cf6e69 detenida con el cobro en curso; 7fe354fdd763 lo terminó, reserva CONFIRMED y 1 cobro aprobado en la pasarela
Paso 6 OK (Compra normal con cobros lentos delante): compra normal con 3 lentas delante, 5 veces: mediana 0.5 s, máximo 1.0 s
  Con Lentitud: 12 de 12 compras normales aprobadas, espera máxima 0.5 s, 0 con circuit_open, circuito abierto 0 % del tiempo (cobros con falla del invitado: 4 iniciados y 10 frenados)
  Con Hacer fallar pagos: 10 de 12 compras normales aprobadas, espera máxima 0.5 s, 2 con circuit_open, circuito abierto 13 % del tiempo (cobros con falla del invitado: 4 iniciados y 10 frenados)
Paso 7 OK (Invitado insistente): con Lentitud todas las compras normales se aprobaron; Hacer fallar pagos, solo medido
Paso 8 OK (Invariante de asientos): invariant.sql sin filas
SMOKE F7 OK
```
