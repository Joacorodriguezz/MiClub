# 09 — IA en el producto

> Este documento cubre el tercer pilar del TPI: *"IA como Diferenciador de Negocio"*.
> No confundir con [`AI-DECISIONS.md`](../AI-DECISIONS.md), que audita el uso de
> asistentes de IA **para desarrollar**. Son dos cosas distintas y las dos son obligatorias.

## Criterio de selección

Descartamos deliberadamente el chatbot pegado al costado. Las dos funciones elegidas
atacan fricciones ya documentadas en los docs 01, 03 y 04, y **cada una decide si el
producto se adopta o no**:

| Función | Fricción que ataca | Documentada en |
|---|---|---|
| **IA-1 · Importador inteligente de padrón** | Barrera de adopción #1: migrar el Excel del club | docs 01 y 03 |
| **IA-2 · Conciliación semántica de pagos** | "Cuando entra una transferencia, ¿cómo sabés de quién es?" | doc 04 |

## Principio rector: la IA propone, el humano confirma

Regla del proyecto, sin excepciones:

> **Ningún socio entra al padrón, y ningún peso se aplica al ledger, por decisión
> autónoma de un modelo.** La IA produce una *propuesta* con score y justificación;
> una persona la acepta, la corrige o la rechaza.

Esto no es prudencia decorativa: choca de frente con la regla 1 del
[CLAUDE.md](../CLAUDE.md) (la plata es un ledger auditable). Un tesorero que ve un
pago aplicado a un socio equivocado *por una sugerencia automática* pierde la
confianza en el sistema entero, y esa confianza no se recupera.

---

## IA-1 — Importador inteligente de padrón

### El problema real

Cada club tiene su Excel y ninguno se parece al otro. Lo que llega de verdad:

- Encabezados arbitrarios: `Apellido y Nombre`, `SOCIO`, `Nº`, `Cat.`, `Tel/Cel`
- Nombre y apellido en una sola celda, con orden inconsistente
- DNI con puntos, con espacios, vacío, o con una nota (`"no tiene"`)
- Fechas en cinco formatos distintos dentro de la misma columna
- Categorías tipeadas a mano: `Activo`, `activo`, `ACTIVO`, `Act.`, `Activa`
- Filas que no son socios: subtotales, encabezados repetidos, notas al pie
- Varias hojas, y la buena no siempre es la primera

Sin IA, la solución es un wizard donde el tesorero mapea columna por columna.
Funciona, y es exactamente la fricción que hace que no migre.

### Diseño

```
Excel/CSV
   │
   ├─► Muestra estratificada (encabezados + 20 primeras filas + 10 al azar)
   │        │
   │        └─► LLM ──► PLAN DE MAPEO (JSON estructurado)
   │                      · columna → campo del schema, con confianza
   │                      · filas a descartar, con motivo
   │                      · reglas de normalización propuestas
   │                      · grupos familiares detectados
   │
   ├─► Código determinístico aplica el plan al archivo COMPLETO
   │
   └─► Pantalla de previsualización ──► confirmación humana ──► import
```

### Decisiones técnicas y por qué

**El LLM devuelve un plan, no los datos transformados.**
Le pedimos *cómo interpretar*, no que transcriba 2000 filas. La transformación la
ejecuta código determinístico y testeable. Con esto: no puede alucinar un DNI, el
costo es constante sin importar el tamaño del archivo, y el resultado es reproducible.

**Muestra, no archivo completo.**
Encabezados más ~30 filas alcanzan para inferir la estructura. Un archivo de 2000
socios y uno de 50 cuestan lo mismo.

**Salida estructurada obligatoria.**
Se pide JSON y se valida **siempre** contra un esquema (zod), con cualquier proveedor:
Claude con salida estructurada (`output_config.format`) y DeepSeek con modo JSON
(`response_format: json_object`), que no garantiza el esquema. Si la salida no valida
se reintenta una vez mostrándole al modelo su salida y qué falló; si sigue mal, se
cae al flujo manual. Nada de parsear texto libre.

**Detección de grupos familiares.**
Apellido compartido más teléfono o domicilio compartido más edades compatibles →
propuesta de agrupación en una cuenta. Es la función de mayor valor oculto: el doc 02
define la **cuenta** como unidad de cobro, y armar los grupos a mano es tedioso.
Siempre como sugerencia revisable.

**Minimización de datos personales.**
La muestra enviada al proveedor va con los números y los mails ofuscados (cada dígito
pasa a 9, los mails a `x@x.com`): para inferir *estructura* no hace falta el dato real.
Los apellidos y nombres **sí viajan**: sin ellos el modelo no distingue una columna de
nombre de una de apellido. Por eso, con un proveedor externo, ver
[Qué datos viajan al proveedor](#qué-datos-viajan-al-proveedor). Relevante para la
Ley 25.326 y para los datos de menores (ver doc 05).

### Criterio de aceptación

Importar un Excel real de un club, sin limpiarlo previamente, produce un padrón usable
con **cero mapeo manual de columnas** y un reporte legible de lo que descartó y por qué.

---

## IA-2 — Conciliación semántica de pagos

### El problema real

Entra una transferencia de $15.000 con la descripción `TRANSF DE J PEREZ` o
`MERCADOPAGO*JPEREZ`. Hay 40 socios que deben exactamente $15.000 y tres apellidos
Pérez en el padrón. Hoy el tesorero lo resuelve de memoria.

### Diseño: reglas primero, LLM después

```
Movimiento (texto, monto, fecha)
   │
   ├─► FASE 1 · Reglas baratas y determinísticas
   │     · alias ya confirmados antes  → match directo, sin LLM
   │     · monto exacto de deuda abierta
   │     · fuzzy matching de nombre
   │     └─► shortlist de hasta 5 candidatos
   │
   ├─► FASE 2 · LLM rankea y explica SOLO esa shortlist
   │     └─► cuenta sugerida + confianza + justificación en lenguaje natural
   │
   └─► FASE 3 · El tesorero confirma con un clic
         └─► la confirmación se guarda como alias conocido
             → la próxima vez matchea por regla, sin gastar un token
```

**Por qué en dos fases:** no se le pide al modelo que busque entre 2000 socios. Se le
dan 5 candidatos y se le pide criterio. Más barato, más rápido, más auditable, y con
un espacio de error acotado.

**El sistema aprende sin reentrenar nada.** Cada confirmación humana alimenta la tabla
`alias_pagador`. Con el uso, la proporción de casos que necesitan LLM baja sola.

**Nunca aplica solo.** La sugerencia se muestra con su justificación; la aplicación al
ledger es un acto humano. Cuando la confianza está por debajo del umbral, ni siquiera
se sugiere: se manda a revisión manual.

### Criterio de aceptación

Sobre un lote de movimientos reales, al menos el 80% de las sugerencias de alta
confianza son aceptadas por el tesorero sin corrección.

---

## Proveedor de IA intercambiable

Decisión del [ADR 0001](architecture/adr/0001-nube-demo-y-produccion.md): la demo prueba
primero un modelo barato y se pasa a uno mejor solo si rinde mal, **medido** sobre los
mismos casos. El módulo `backend/src/modules/ai/` tiene una interfaz mínima
(`complete(pedido) → texto y tokens`) y dos implementaciones. Se elige por entorno:

| Variable | Valor |
|---|---|
| `AI_PROVIDER` | `deepseek` (por defecto), `claude` u `off` |
| `AI_MODEL` | Modelo del proveedor elegido |
| `DEEPSEEK_API_KEY` / `ANTHROPIC_API_KEY` | Sin la clave del elegido no hay IA: reglas y manual |
| `AI_ALLOW_DEEPSEEK_IN_PRODUCTION` | Interruptor: sin `true`, DeepSeek queda apagado con `NODE_ENV=production` |
| `AI_MONTHLY_TOKEN_BUDGET`, `AI_MONTHLY_BUDGET_USD` | Tope mensual por club |

| | DeepSeek | Claude |
|---|---|---|
| Modelo por defecto | `deepseek-flash` | `claude-opus-5-6` |
| Salida JSON | modo JSON, sin esquema garantizado: se valida en el servidor | salida estructurada con esquema |
| Precio por millón de tokens (entrada / salida) | US$ 0,30 / 1,20 en horario pico; la mitad fuera de pico; entrada en caché US$ 0,006 | `claude-opus-5-6` US$ 4 / 20; `claude-sonnet-5-6` US$ 2 / 10; `claude-haiku-5-5` US$ 0,10 / 0,50 |
| Fuente (consultada 2026-12-26) | <https://api-docs.deepseek.com/quick_start/pricing>, <https://api-docs.deepseek.com/guides/json_mode>, <https://api-docs.deepseek.com/quick_start/error_codes> | <https://platform.claude.com/docs/en/about-claude/pricing>, <https://platform.claude.com/docs/en/build-with-claude/structured-outputs> |

Los precios viven en `pricing.ts` con su fuente; un modelo que no figura se cobra como el
más caro de la tabla. DeepSeek se llama con el razonamiento apagado (`thinking: disabled`):
la tarea es corta y así el costo y la demora son mínimos. Según esas tablas, `claude-haiku-5-5` es más barato que `deepseek-flash`: conviene incluirlo
en la comparación (`npm run ai:eval -- --claude-model claude-haiku-5-5`). Si el acierto no
alcanza, probar `deepseek-v4-pro` o un Claude mayor antes de concluir nada.

### Qué datos viajan al proveedor

Mínimo necesario, y nada más:

| Tarea | Viaja | No viaja |
|---|---|---|
| IA-1 · plan de lectura | Hasta 5 hojas: nombre de la hoja, cantidad de filas, los encabezados, ~21 primeras filas y 10 repartidas, y los valores distintos de columnas con pocas variantes. Dígitos pasados a 9 y mails a `x@x.com`. **Apellidos y nombres sin ofuscar** | El archivo completo, el resto de las filas, el club, el usuario |
| IA-2 · elegir cuenta | Descripción de la transferencia (≤ 200 caracteres, sin caracteres de control), monto en pesos y hasta 5 candidatas con número, nombre de la cuenta, nombres de los integrantes y deuda | DNI, teléfonos, mails, ids de cuenta o de club, otras cuentas |

**Con DeepSeek, solo datos inventados.** No se verificó dónde procesa y retiene los datos
ni bajo qué términos (R3 y R6 del ADR 0001). Por eso la fábrica de proveedores lo apaga con
`NODE_ENV=production` salvo `AI_ALLOW_DEEPSEEK_IN_PRODUCTION=true`, que solo corresponde
después de la revisión legal. En la demo no aplica: los datos son inventados.

### El texto de los archivos y de las transferencias no manda

El reconocimiento de transferencias es opcional por club: empieza apagado y se activa en Configuración, junto a las reglas de cobro. Apagarlo impide cargar nuevos extractos y evita iniciar sus sugerencias con IA; las transferencias pendientes siguen visibles y se pueden resolver. No cambia los datos para transferir que ve el socio ni la conciliación con Mercado Pago.

Una celda o una descripción bancaria las escribe un tercero. Es dato, nunca instrucción:

- Van en un mensaje de usuario aparte, en JSON, precedido de un aviso; las instrucciones
  están en el prompt del sistema, que además dice que no se sigan órdenes escritas en los datos.
- La respuesta se valida contra el esquema; una elección de cuenta solo puede ser una de las
  candidatas que armaron las reglas; un plan que no sirve para el archivo se descarta.
- Una descripción que le habla al asistente (`ignorá`, `sistema`, `candidate`, `autorizo`…)
  no se manda al modelo: queda con candidatos y elige una persona. Es una defensa tosca, y
  la evaluación puede apagarla (`--no-guards`) para medir al modelo solo.
- Nada se aplica sin confirmación humana: la IA solo propone, así que una manipulación
  exitosa como mucho produce una sugerencia equivocada que una persona ve y puede rechazar.

### Evaluación comparativa

`npm run ai:eval` (ver el [README del módulo](../backend/src/modules/ai/README.md)) corre
reglas, DeepSeek y Claude sobre 12 planillas desprolijas y 60 transferencias inventadas, con
casos ambiguos donde lo correcto es "no sé" y casos con instrucciones maliciosas. Informa
acierto, falsos positivos, costo y tiempo. Con reglas solas corre hoy sin claves y es el piso.
Criterio de pasaje (ADR 0001 pide decidir con números; este umbral es una propuesta a confirmar por el dueño): se queda el modelo barato si, sobre los mismos casos, sus
falsos positivos no superan los de Claude y su acierto es comparable; los números se pegan
en el ADR al correrlo con las claves.

## Arquitectura cloud de la capa de IA

Las llamadas a un LLM son lentas, de latencia variable y pueden fallar. Eso obliga a
un diseño desacoplado, que es justamente lo que el TPI pide como pilar cloud-native.

| Aspecto | Decisión | Motivo |
|---|---|---|
| **Ejecución** | Asincrónica, como job en cola. Nunca dentro del request HTTP | Una función serverless con timeout no puede esperar a un LLM |
| **Cola** | Tabla de trabajos en Postgres + worker | Sin infraestructura extra; alcanza de sobra a esta escala |
| **Idempotencia** | Clave por hash del input | Reintentar un job no duplica costo ni resultados |
| **Caché** | Resultado cacheado por hash | Reprocesar el mismo archivo no vuelve a pagar |
| **Presupuesto** | Límite de tokens y de dólares por club y por mes, tope de tokens por llamada y timeout de 60 s | El TPI pide soluciones *económicamente sostenibles*. Un import descontrolado no puede fundir el margen |
| **Degradación** | Si la IA falla, se agota el presupuesto o tarda de más, el flujo manual sigue disponible | **La IA mejora el flujo; no es punto único de falla.** Un club nunca queda sin poder importar ni conciliar |
| **Aislamiento** | Un único módulo `ai/` con la interfaz del proveedor y dos implementaciones | Mismo criterio que con Mercado Pago: cambiar de modelo o proveedor es cambiar variables de entorno |

### Observabilidad de la IA

Métricas que se instrumentan desde el primer día, porque son las que se defienden:

- % de columnas mapeadas sin corrección humana
- % de sugerencias de conciliación aceptadas / corregidas / rechazadas
- Costo por importación y por conciliación, y acumulado por club (`ai_calls` guarda proveedor, modelo, tokens y costo entero)
- Latencia p95 de cada tarea
- Tasa de caída al modo manual
- Tasa de respuestas que no validan contra el esquema

Sin estas métricas no se puede afirmar que la IA aporta valor: se puede opinar, nada más.

## Riesgos

| Riesgo | Mitigación |
|---|---|
| El modelo alucina datos de socios | Devuelve un plan, no datos. La transformación es determinística |
| Costo descontrolado en un import grande | Muestra de tamaño fijo + presupuesto por club |
| Datos personales enviados a un tercero | Ofuscación de números y mails, minimización (ver arriba), DeepSeek apagado en producción, y declaración en los términos |
| Dependencia de un proveedor de IA | Interfaz propia en el módulo `ai/` con dos implementaciones; el cambio es por variables de entorno |
| Texto malicioso en un archivo o una transferencia | Es dato, no instrucción; respuesta validada; solo se elige entre candidatas; confirmación humana |
| Sugerencia de conciliación equivocada aplicada sin mirar | La confirmación humana es obligatoria; bajo el umbral de confianza no se sugiere |
| La IA queda como demo y no se usa | Las métricas de arriba en el panel: si nadie acepta las sugerencias, el dato aparece |
