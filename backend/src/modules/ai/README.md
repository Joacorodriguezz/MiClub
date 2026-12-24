# Módulo: ai

Único lugar que conoce a Claude. `provider.ts` es la interfaz, `claude.ts` la implementación y
`ai.service.ts` la forma de usarla: valida la respuesta contra un esquema, guarda el resultado
por hash para no pagar dos veces, registra tokens y demora, y corta al agotar el presupuesto
mensual del club. Ante cualquier falla devuelve `ok: false` y quien llama sigue con reglas.
