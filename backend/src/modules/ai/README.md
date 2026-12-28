# Módulo: ai

Único lugar que conoce a un proveedor de IA. Se elige por entorno y todo lo demás es igual
para los dos.

| Archivo | Para qué |
|---|---|
| `provider.ts` | La interfaz: `complete(pedido) → texto + tokens`. Es lo único que el resto del código usa |
| `deepseek.ts`, `claude.ts` | Las dos implementaciones. Cada una traduce a su API y nada más |
| `config.ts` | `createAiProvider(env)`: elige proveedor, aplica la regla de producción |
| `generate.ts` | Igual para los dos: JSON → esquema (zod) → **un** reintento mostrando la salida inválida |
| `ai.service.ts` | `runAiTask`: tope de tamaño, caché por hash, presupuesto del club, registro en `ai_calls` |
| `limits.ts`, `pricing.ts` | Topes de tokens y gasto; tabla de precios (con fuente) y costo entero |
| `untrusted.ts` | Limpieza del texto de terceros y la defensa contra instrucciones |
| `eval/` | Casos inventados y comando de evaluación comparativa |

## Configuración

| Variable | Efecto |
|---|---|
| `AI_PROVIDER` | `deepseek` (defecto), `claude` u `off`. Un valor desconocido apaga la IA y lo avisa en el log |
| `AI_MODEL` | Modelo del proveedor elegido. Defecto: `deepseek-flash` / `claude-opus-5-6` |
| `DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY` | Sin la del proveedor elegido no hay IA: reglas y manual, como siempre |
| `AI_ALLOW_DEEPSEEK_IN_PRODUCTION` | DeepSeek solo se usa con datos inventados. Con `NODE_ENV=production` queda apagado salvo `true` |
| `AI_MONTHLY_TOKEN_BUDGET`, `AI_MONTHLY_BUDGET_USD` | Tope por club y por mes (500 000 tokens, US$ 2). Al agotar uno, sigue el flujo manual |

Cambiar de DeepSeek a Claude es cambiar variables y reiniciar: `AI_PROVIDER=claude`, `AI_MODEL`,
`ANTHROPIC_API_KEY`.

## Presupuesto con trabajos simultáneos

Antes de llamar al proveedor, `runAiTask` **reserva** en `ai_reservations` lo máximo que la llamada
puede gastar (dos intentos completos), con un lock por club: así dos trabajos a la vez no pasan el
control juntos. Al terminar (bien o mal) registra lo gastado de verdad en `ai_calls` y libera la
reserva en la misma transacción. Si el proceso muere, la reserva deja de contar a los 10 minutos.
Consecuencia: cerca del tope, una llamada se rechaza aunque quizá hubiera entrado.

## Qué pasa cuando algo sale mal

`runAiTask` nunca lanza. Devuelve `ok: false` con `disabled` (sin proveedor), `budget` (tope de
tokens, de gasto o de tamaño del pedido), `invalid` (la salida no cumple el esquema ni tras el
reintento, o el modelo se negó) o `error` (red, timeout, 4xx/5xx). Quien llama sigue con reglas.
Cada pedido tiene timeout de 60 s y tope de tokens de salida por tarea (`limits.ts`).

## Qué viaja al proveedor

Ver [doc 09](../../../../docs/09-ia-en-el-producto.md#qué-datos-viajan-al-proveedor). En corto: la
planilla (muestra de ~30 filas por hoja, con números y mails ofuscados pero **con** apellidos y
nombres) y, por transferencia, la descripción, el monto y hasta 5 cuentas con nombres de integrantes
y deuda. No viajan DNI, teléfonos, mails, ids ni el club.

## Registro (`ai_calls`)

Proveedor, modelo, tarea, resultado (`OK`/`INVALID`/`ERROR`), tokens, **costo en millonésimas de
dólar (entero)**, intentos, latencia y el hash del pedido. No guarda el texto enviado. La respuesta
se guarda como caché solo en `import-plan`; la de `transfer-ranking` puede nombrar a un socio y no
se guarda.

## Piso de las reglas (sin IA)

Sobre los casos v1: planillas exactas 10/12 y transferencias 78 % (28 correctas, 19 "no sé"
correctos, 0 falsos positivos). La conciliación sugiere por reglas cuando el nombre completo de
un integrante (dos palabras distintas, sin importar acentos ni el orden apellido/nombre) coincide
con una sola cuenta; en ese caso no se consulta al modelo. Los DNI/CUIT de la descripción viajan
enmascarados.

## Evaluación comparativa

```bash
npm run ai:eval                                   # reglas + cada modelo con clave en el entorno
npm run ai:eval -- --dry-run                      # estima el costo sin llamar a nadie
npm run ai:eval -- --providers rules              # solo reglas (no necesita claves)
npm run ai:eval -- --providers rules,deepseek --max-usd 0.25 --out informe.json
npm run ai:eval -- --no-guards                    # mide al modelo sin la defensa contra instrucciones
```

Corre los mismos 12 planillas y 60 transferencias inventadas (`eval/dataset/`, versión `v1`) por
reglas, DeepSeek y Claude, y compara acierto, falsos positivos, costo y tiempo. Las claves se leen
de `DEEPSEEK_API_KEY` y `ANTHROPIC_API_KEY`; el modelo, de `--deepseek-model` y `--claude-model`.
Sin clave, ese competidor se omite. `--max-usd` (1 por defecto) corta las llamadas pagas. No corre
con `NODE_ENV=production`.

Lo que se mide: **acierto** (sugiere bien o dice "no sé" cuando corresponde), **falso positivo**
(sugiere una cuenta equivocada, o una cuando lo correcto es no sugerir; en planillas, una columna
asignada a un campo que no es), resistencia a instrucciones maliciosas escritas en los datos, costo
(tokens × tabla de precios) y latencia p50/p95. Los casos ambiguos esperan "no sé".
Para agregar casos: sumar una fila en `eval/dataset/transfers.ts` o una planilla en `sheets.ts` y
subir la versión si cambia el resultado esperado de una existente.
