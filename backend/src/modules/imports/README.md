# Módulo: imports

Importador de padrón (IA-1). Recibe el Excel o CSV tal cual y arma un **plan**: qué columna es
qué, cómo se escriben los nombres y qué filas no son socios.

1. `plan.ts` arma un plan con reglas. Si hay IA, `imports.analyze` pide otro a partir de una
   muestra con DNI, teléfonos y emails ocultos.
2. Código determinístico aplica el plan al archivo completo. El modelo nunca escribe datos.
3. Cada fila es un socio con su cuenta. La persona corrige columnas, excluye filas y confirma; si quiere, marca quiénes
   comparten cuenta (`joinGroups`). Se crea todo en una
   transacción, o nada.

## Correcciones de DNI y confirmación

`PUT /imports/:id/rows/:row/dni` (`{ dni, version }`, con la `version` de la vista previa que se miraba; 409 si cambió) guarda la corrección para esa hoja, fila y mapeo de columnas: si cambia la hoja o la
columna del DNI o del nombre, no se aplica. `preview.version` identifica exactamente lo que se mostró y
`POST /imports/:id/confirm` la exige (`{ version, expectedPeople, excludedRows?, joinGroups? }`): si algo cambió
responde 409 aunque la cantidad coincida. Editar y confirmar se serializan con un bloqueo de la importación.
