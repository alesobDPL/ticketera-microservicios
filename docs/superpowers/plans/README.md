# Planes de implementación

[Volver al inicio](../../00-inicio.md)

Planes creados con `superpowers:writing-plans` a partir de un diseño aprobado. Nombre: `YYYY-MM-DD-<tema>.md`. Cada plan enlaza su diseño e indica su estado (Propuesto o Aprobado, con fecha). Un plan Propuesto no autoriza implementar.

Cada tarea indica los archivos que crea o modifica, sus criterios de aceptación y sus verificaciones con el resultado esperado: con eso Sonnet redacta los encargos sin volver a diseñar. Además, el plan termina con una tabla de **lotes**:

| Lote | Tareas | Archivos que tocan | Pruebas existentes que cambia | Depende de |
| --- | --- | --- | --- | --- |
| 0 | Interfaces, tipos, esquemas y rutas compartidas | `…` | — | — |
| 1 | T2 · T3 · T4 (hasta 3, sin archivos en común) | uno distinto por tarea | `tests/{a,b}.test.js` | Lote 0 |
| 2 | … | … | — | Lote 1 |

- El **lote 0** existe solo si hay archivos o contratos compartidos: se resuelve antes de lanzar en paralelo.
- Dentro de un lote, ninguna tarea comparte archivos ni depende de otra. Máximo 3 encargos a la vez.
- Una tarea puede ser un encargo, o varias tareas pequeñas del mismo archivo pueden ir en un solo encargo.
- **Archivos que tocan** nunca va vacío: sin esa columna no se puede autorizar un hito.
- **Pruebas existentes que cambia**: rutas entre comillas invertidas (vale `{a,b}`) de las pruebas que ya existen y el plan modifica a propósito. Durante un hito, las demás pruebas existentes quedan congeladas: un encargo que las cambie no se integra solo. `—` si no cambia ninguna.

El plan termina con la sección:

```markdown
## Dependencias nuevas

`nombre-de-libreria` · `otra-libreria`
```

Solo las librerías que el plan necesita, por nombre y entre comillas invertidas (`—` si ninguna). Lo que no esté en la lista, Codex no lo instala.
