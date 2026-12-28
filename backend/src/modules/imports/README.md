# Módulo: imports

Importador de padrón (IA-1). Recibe el Excel o CSV tal cual y arma un **plan**: qué columna es
qué, cómo se escriben los nombres y qué filas no son socios.

1. `plan.ts` arma un plan con reglas. Si hay IA, `imports.analyze` pide otro a partir de una
   muestra con DNI, teléfonos y emails ocultos.
2. Código determinístico aplica el plan al archivo completo. El modelo nunca escribe datos.
3. La persona corrige columnas, separa familias, excluye filas y confirma. Se crea todo en una
   transacción, o nada.
