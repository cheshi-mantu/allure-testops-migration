# language: es
Característica: Búsqueda

  Antecedentes:
    Dado que el catálogo tiene 3 productos

  Esquema del escenario: Buscar "<texto>"
    Cuando busco "<texto>"
    Entonces veo <n> resultados
    Y el primero es "<primero>"
    Pero no veo productos agotados

    Ejemplos:
      | texto | n | primero |
      | taza  | 1 | Taza    |
      | xyz   | 0 |         |
