# Circuito por vía · 2026-12-27

[Hoja de ruta](../hoja-de-ruta.md) · [Plan de F9](../superpowers/plans/2026-12-27-f9-publicacion.md) · [Medición de F7](2026-12-27-se-abrio-la-venta.md)

`pnpm smoke:f7` sobre el commit `fd31232`, con las dos réplicas de `pagos`. Comprueba lo que antes era un límite conocido: que un invitado que insiste con «Hacer fallar pagos» no deje sin comprar a los demás.

## Qué muestra

- **Las compras normales ya no dependen de la falla de otro.** En las tres corridas completas, con un invitado insistiendo, y con cuatro a la vez, se aprobaron 12 de 12 compras normales, sin ningún `circuit_open`.
- **El circuito de demostración sí se abre,** entre el 78 % y el 82 % del tiempo mientras se insiste con la falla. Es lo que se quiere mostrar, y lo comparten todos los que activen la falla.
- Antes de separar el circuito se aprobaban 8, 8 y 10 de 12.

## Corridas

| Corrida | Pila | Resultado |
| --- | --- | --- |
| 1 | Levantada desde cero | 8 de 8 pasos |
| 2 | La misma | **Falló en el paso 7:** un 503 al vencer una retención de prueba |
| 3 | La misma | 8 de 8 pasos |
| 4 | La misma, detenida y vuelta a arrancar | 8 de 8 pasos |

**La corrida 2.** `reservas` respondió 503 con `Query read timeout`: la base no contestó dentro del límite de 1,5 s. PostgreSQL no registró errores, y el disco del equipo estaba bajo presión al terminar la corrida (37,9 % del tiempo esperando en los 10 s siguientes, frente a 1,6 % al empezar). La causa probable es el disco, no comprobada. Implica que, con un disco que se atasque, una petición suelta puede fallar.

## Cómo leerlo

- Un solo portátil de desarrollo (AMD Ryzen 5 5500U, 12 hilos, 15 GiB de RAM, Debian 13, Docker 29.10.2), con otros programas abiertos. No es un servidor.
- Los porcentajes y las esperas cambian entre corridas; lo que se comprueba es que las compras normales se aprueban.

## Salidas

### Corrida 1

```text
Paso 1 OK (Dos réplicas de pagos en la consola): dos filas de pagos en la consola: 037212bfad6b=up/closed, 0d4a9907114a=up/closed
Paso 2 OK (Métricas internas): 6 servicios (7 contenedores) con sus métricas en 9464; :4000/metrics y :3000/api/metrics dan 404
Paso 3 OK (Cobros repartidos): 12 compras de 5 compradores CONFIRMED en 1.2 s; reparto de payments.charge: 037212bfad6b=6, 0d4a9907114a=6
Paso 4 OK (Un circuito por réplica): consola y /metrics: 037212bfad6b=closed (normal closed, demo closed), 0d4a9907114a=open (normal closed, demo open)
Paso 5 OK (Réplica detenida con un cobro en curso): 037212bfad6b detenida con el cobro en curso; 0d4a9907114a lo terminó, reserva CONFIRMED y 1 cobro aprobado en la pasarela
Paso 6 OK (Compra normal con cobros lentos delante): compra normal con 3 lentas delante, 5 veces: mediana 1.0 s, máximo 1.0 s
  Con Lentitud: 12 de 12 compras normales aprobadas, espera máxima 1.1 s, 0 con circuit_open, circuito abierto 0 % del tiempo (cobros con falla insistentes: 7 iniciados y 7 frenados)
  Con Hacer fallar pagos: 12 de 12 compras normales aprobadas, espera máxima 1.0 s, 0 con circuit_open, circuito abierto 82 % del tiempo (cobros con falla insistentes: 7 iniciados y 7 frenados)
  Con 4 insistentes a la vez en Hacer fallar pagos: 12 de 12 compras normales aprobadas, espera máxima 1.1 s, 0 con circuit_open, circuito abierto 78 % del tiempo (cobros con falla insistentes: 28 iniciados y 26 frenados)
Paso 7 OK (Invitado insistente): todas las compras normales se aprobaron: con un insistente en Lentitud o en Hacer fallar pagos, y con 4 a la vez
Paso 8 OK (Invariante de asientos): invariant.sql sin filas
SMOKE F7 OK
```

### Corrida 2

```text
Paso 1 OK (Dos réplicas de pagos en la consola): dos filas de pagos en la consola: 0d4a9907114a=up/closed, fc5330f02928=up/closed
Paso 2 OK (Métricas internas): 6 servicios (7 contenedores) con sus métricas en 9464; :4000/metrics y :3000/api/metrics dan 404
Paso 3 OK (Cobros repartidos): 12 compras de 5 compradores CONFIRMED en 1.1 s; reparto de payments.charge: 0d4a9907114a=7, fc5330f02928=5
Paso 4 OK (Un circuito por réplica): consola y /metrics: 0d4a9907114a=open (normal closed, demo open), fc5330f02928=closed (normal closed, demo closed)
Paso 5 OK (Réplica detenida con un cobro en curso): fc5330f02928 detenida con el cobro en curso; 0d4a9907114a lo terminó, reserva CONFIRMED y 1 cobro aprobado en la pasarela
Paso 6 OK (Compra normal con cobros lentos delante): compra normal con 3 lentas delante, 5 veces: mediana 1.0 s, máximo 1.0 s
Paso 7 FALLÓ (Invitado insistente). Se esperaba HTTP 200 o 409 o 429 de POST http://127.0.0.1:4000/demo/reservations/95c8ab4c-faa5-4a1c-9875-04298f119b88/expire y se recibió HTTP 503.
```

### Corrida 3

```text
Paso 1 OK (Dos réplicas de pagos en la consola): dos filas de pagos en la consola: 0d4a9907114a=up/closed, 23bdbe7471fc=up/closed
Paso 2 OK (Métricas internas): 6 servicios (7 contenedores) con sus métricas en 9464; :4000/metrics y :3000/api/metrics dan 404
Paso 3 OK (Cobros repartidos): 12 compras de 5 compradores CONFIRMED en 1.1 s; reparto de payments.charge: 0d4a9907114a=7, 23bdbe7471fc=5
Paso 4 OK (Un circuito por réplica): consola y /metrics: 0d4a9907114a=open (normal closed, demo open), 23bdbe7471fc=closed (normal closed, demo closed)
Paso 5 OK (Réplica detenida con un cobro en curso): 23bdbe7471fc detenida con el cobro en curso; 0d4a9907114a lo terminó, reserva CONFIRMED y 1 cobro aprobado en la pasarela
Paso 6 OK (Compra normal con cobros lentos delante): compra normal con 3 lentas delante, 5 veces: mediana 1.0 s, máximo 1.1 s
  Con Lentitud: 12 de 12 compras normales aprobadas, espera máxima 1.3 s, 0 con circuit_open, circuito abierto 0 % del tiempo (cobros con falla insistentes: 7 iniciados y 7 frenados)
  Con Hacer fallar pagos: 12 de 12 compras normales aprobadas, espera máxima 1.1 s, 0 con circuit_open, circuito abierto 82 % del tiempo (cobros con falla insistentes: 7 iniciados y 7 frenados)
  Con 4 insistentes a la vez en Hacer fallar pagos: 12 de 12 compras normales aprobadas, espera máxima 1.1 s, 0 con circuit_open, circuito abierto 82 % del tiempo (cobros con falla insistentes: 28 iniciados y 22 frenados)
Paso 7 OK (Invitado insistente): todas las compras normales se aprobaron: con un insistente en Lentitud o en Hacer fallar pagos, y con 4 a la vez
Paso 8 OK (Invariante de asientos): invariant.sql sin filas
SMOKE F7 OK
```

### Corrida 4

```text
Paso 1 OK (Dos réplicas de pagos en la consola): dos filas de pagos en la consola: 0d4a9907114a=up/closed, 48a29808291f=up/closed
Paso 2 OK (Métricas internas): 6 servicios (7 contenedores) con sus métricas en 9464; :4000/metrics y :3000/api/metrics dan 404
Paso 3 OK (Cobros repartidos): 12 compras de 5 compradores CONFIRMED en 1.2 s; reparto de payments.charge: 0d4a9907114a=6, 48a29808291f=6
Paso 4 OK (Un circuito por réplica): consola y /metrics: 0d4a9907114a=open (normal closed, demo open), 48a29808291f=closed (normal closed, demo closed)
Paso 5 OK (Réplica detenida con un cobro en curso): 48a29808291f detenida con el cobro en curso; 0d4a9907114a lo terminó, reserva CONFIRMED y 1 cobro aprobado en la pasarela
Paso 6 OK (Compra normal con cobros lentos delante): compra normal con 3 lentas delante, 5 veces: mediana 1.1 s, máximo 3.5 s
  Con Lentitud: 12 de 12 compras normales aprobadas, espera máxima 0.6 s, 0 con circuit_open, circuito abierto 0 % del tiempo (cobros con falla insistentes: 7 iniciados y 7 frenados)
  Con Hacer fallar pagos: 12 de 12 compras normales aprobadas, espera máxima 0.5 s, 0 con circuit_open, circuito abierto 78 % del tiempo (cobros con falla insistentes: 7 iniciados y 7 frenados)
  Con 4 insistentes a la vez en Hacer fallar pagos: 12 de 12 compras normales aprobadas, espera máxima 0.6 s, 0 con circuit_open, circuito abierto 78 % del tiempo (cobros con falla insistentes: 27 iniciados y 25 frenados)
Paso 7 OK (Invitado insistente): todas las compras normales se aprobaron: con un insistente en Lentitud o en Hacer fallar pagos, y con 4 a la vez
Paso 8 OK (Invariante de asientos): invariant.sql sin filas
SMOKE F7 OK
```
