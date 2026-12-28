# ADR 0001 — Nube para la demo educativa y para producción

| | |
|---|---|
| **Estado** | **Demo: Aceptado por el dueño, 2026-12-26.** **Producción: Propuesto** (no vigente hasta pasar a Aceptado) |
| **Fecha** | 2026-12-26 |
| **Reemplaza parcialmente** | D6 ([doc 05](../../05-arquitectura.md), [doc 06](../../06-decisiones-abiertas.md)), solo en hosting de cómputo e IA |
| **Relacionado** | [Arquitectura cloud checkpoint 01](../01-cloud-checkpoint-01.md), [doc 09](../../09-ia-en-el-producto.md) |

> **Agregado el 2026-12-27 (dueño).** La demo tiene tope de US$ 60 hasta la muestra, se publica una semana antes,
> se enciende solo para probar y esa semana, usa una sola copia de la API y la dirección gratuita. Se acepta perder
> hasta un día de datos; con clubes reales, hasta una hora. El login propio ya está implementado (ADR 0002).

> **Propuesta del 2026-12-28 (PR #33), a confirmar por el dueño.** El frontend de la demo no va en Static Web Apps:
> va en la misma réplica de Container Apps que la API (la imagen de nginx que ya se usa en local). Motivo: hace falta
> una sola dirección para las cookies y `/api/auth`, y enlazar una API a Static Web Apps exige el plan Standard, pago
> ([planes](https://learn.microsoft.com/azure/static-web-apps/plans)). Detalle en [infra/azure](../../../infra/azure/README.md).

> **Agregado el 2026-12-28 (PR #33): sin balanceador, la base de la demo tiene dirección pública.** El dueño pidió no
> tener balanceador; el entorno va sin red propia y PostgreSQL con acceso público, TLS obligatorio con verificación
> del certificado, claves generadas, límite de conexiones por rol y una sola regla de firewall, «servicios de Azure».
> **Riesgo:** esa regla admite conexiones desde recursos de Azure de **otros clientes**; los frena solo la clave. Vale
> **únicamente para la demo con datos inventados**; con clubes reales, red privada.

## Contexto

D6 se decidió como Next.js + Vercel + Supabase y luego se revisó (AID-006): el stack
vigente es React + Vite (`frontend/`) y Node + Express + Prisma + PostgreSQL
(`backend/`), con Vercel (SPA), Render (API/worker) y Supabase (Postgres, Auth,
Storage) según el [checkpoint 01](../01-cloud-checkpoint-01.md). La IA (D12) ya está
aislada en el módulo `ia/` detrás de una interfaz propia.

Quedan dos preguntas sin resolver: **dónde corre la demo del TPI** y **dónde corre
producción**, que tienen restricciones distintas. La demo es educativa y de bajo
costo. Producción maneja datos personales de socios (incluidos menores) y dinero de
clubes (reglas 1–4 de [CLAUDE.md](../../../CLAUDE.md)), y necesita un responsable
contractual claro.

## Decisión

**Se descartan Render, Supabase y Vercel. Todo va a Azure** (decisión del dueño, 2026-12-26):

| Pieza | Servicio Azure |
|---|---|
| API y worker | Azure Container Apps |
| Base de datos | Azure Database for PostgreSQL |
| Frontend | Azure Static Web Apps |

Reemplazo de Supabase Auth: **se decide en un ADR 0002 aparte**. Hasta entonces la
identidad sigue sin cambios.

**Plan de corte:** primero Azure andando y verificado (API, base, frontend, login);
recién después se apagan los servicios viejos. Nunca se apaga uno antes de verificar su reemplazo.

Detalle de la demo y de producción:

1. **Demo educativa en Azure**, con créditos de estudiante, para cómputo de la API y
   el worker. **La demo se muda a Azure antes de la muestra de febrero de 2027.** Es un
   entorno descartable: sin clientes reales y con datos **100 % inventados**.
2. **Producción después, en una suscripción paga a nombre del responsable** (persona
   o entidad que firma los términos con los clubes), no en una cuenta de estudiante.
3. **La IA de la demo prueba primero un modelo barato** (DeepSeek como primer
   candidato) detrás de la interfaz del módulo `ia/`, con el **proveedor elegible por
   configuración**. Si el rendimiento no alcanza, se pasa a un modelo mejor, como Claude
   por la API directa de Anthropic. No se usa Bedrock, Vertex AI ni Foundry para el modelo.
   - **Criterio de pasaje:** correr ambos modelos sobre el **mismo conjunto de casos
     inventados** y medir **acierto** y **costo**. Se elige con esos números, no por intuición.
4. **La IA de la muestra son IA-1 (importador de padrón) e IA-2 (conciliación de pagos).**
   El asistente de consultas queda para el futuro.

### Justificación

| Criterio | Razonamiento |
|---|---|
| **Costo** | Los créditos de estudiante bajan el costo de la demo (monto y vigencia: ver R1). Un modelo barato primero reduce el gasto de IA durante las pruebas. En producción el costo es por consumo en una cuenta paga; no se estima acá (verificar en calculadora oficial de cada proveedor). |
| **Portabilidad** | El backend es un proceso Express en contenedor y la base es Postgres estándar: corre igual en Azure, Render o cualquier otra nube. Con el proveedor de IA elegible por configuración detrás de la interfaz de `ia/`, cambiar de modelo o de hosting no obliga a tocar el resto del código. |
| **Cumplimiento** | Separar demo (datos inventados) de producción (cuenta propia del responsable) evita que datos de clubes queden en una cuenta con créditos que vencen o que pertenece a una institución educativa. Cada proveedor de IA suma un tercero para datos personales y, según dónde procese, una transferencia internacional. Ver R3 y R6. |

## Alternativas consideradas

Precios: **no se citan**. Donde corresponde, "verificar en calculadora oficial".
Las alternativas A–C son formas de **alojar Claude** en otra nube; solo aplican si la demo
pasa a Claude. Para el primer candidato (DeepSeek) no hay equivalente en estas nubes
que se haya evaluado.

### A. AWS (Claude vía Bedrock)

- **Ventaja:** facturación, IAM y logging unificados con el resto de la infraestructura; control de región; sin cuenta adicional con otro proveedor de IA.
- **Costo de implementación:** medio-alto. Otro SDK y modelo de autenticación (IAM) en `ia/`, y la curva de AWS para el resto del stack (descartado en D6 por costo de oportunidad).
- **Riesgo:** el catálogo de modelos y las funciones nuevas pueden llegar con desfase respecto de la API directa (verificar disponibilidad vigente). Sin créditos de estudiante conocidos para este uso. Costo: verificar en calculadora oficial.

### B. GCP (Claude vía Vertex AI)

- **Ventaja:** integración con IAM y facturación de Google Cloud; posible uso de créditos del programa educativo si aplican.
- **Costo de implementación:** medio-alto, por razones análogas a A (otro SDK y autenticación en `ia/`).
- **Riesgo:** elegibilidad de créditos para modelos de terceros, no verificada. Mismo posible desfase de funciones que en A. Costo: verificar en calculadora oficial.

### C. Azure Foundry para Claude

- **Ventaja:** si la demo ya está en Azure, concentra facturación y gobierno en una sola nube y encaja con la opción de créditos.
- **Costo de implementación:** medio. Un SDK/endpoint más en `ia/`; el resto de Azure ya se asume.
- **Riesgo:** **no verificado** si una suscripción de estudiante puede desplegar y consumir Claude en Foundry; si no, la ventaja desaparece. Además, mismo posible desfase de funciones. Costo: verificar en calculadora oficial.

### D. Mantener Vercel + Render + Supabase para todo — **descartada por el dueño (2026-12-26)**

- **Ventaja:** ya está definido y versionado en `infra/`; cero trabajo nuevo.
- **Por qué se descartó:** tres consolas y costos base ya reconocidos en el checkpoint 01; no aprovecha créditos de estudiante. Ya no es el valor por defecto: si falla algo de Azure se corrige en Azure.

## Qué queda igual

- **RLS por `club_id`** en Postgres, ahora sobre Azure Database for PostgreSQL. La identidad queda a cargo del ADR 0002.
- La separación `frontend/` + `backend/`, el módulo `ia/` con interfaz propia y las reglas no negociables de [CLAUDE.md](../../../CLAUDE.md).
- La IA propone y el humano confirma; si falla, el flujo manual sigue ([doc 09](../../09-ia-en-el-producto.md)).

## Qué cambia

- API y worker en Azure Container Apps, base en Azure Database for PostgreSQL y frontend en Azure Static Web Apps.
- Se apagan Render, Supabase y Vercel **después** de verificar Azure.
- `infra/` y `infra/environments.md` suman el entorno Azure; se actualiza el diagrama del checkpoint 01.
- Se crea la suscripción paga de producción a nombre del responsable, con un plan de migración demo → producción (datos de demo no se migran).
- `ia/` expone una interfaz única con **proveedor elegible por configuración** (DeepSeek primero, Claude por la API de Anthropic como reemplazo), con una clave por proveedor y entorno, guardada como secreto.
- Se arma un conjunto de casos inventados para IA-1 e IA-2 y se compara acierto y costo de ambos modelos.
- El asistente de consultas no entra en esta decisión: queda para el futuro.
- Se anota el cambio en D6 (doc 05 y doc 06) y en [AI-DECISIONS.md](../../../AI-DECISIONS.md).
- El reemplazo de Supabase Auth **no se decide acá**: va en el ADR 0002.

## Riesgos y supuestos verificables

| # | Supuesto o riesgo | Estado | Cómo verificarlo |
|---|---|---|---|
| R1 | Monto y vigencia de los créditos de Azure para estudiantes alcanzan para la demo hasta la muestra de febrero de 2027 | **No verificado** | La página pública (https://azure.microsoft.com/free/students/, consultada 2026-12-26) dice: "$100 credit" para usar "within 12 months", solo para estudiantes universitarios de tiempo completo, con renovación anual; al agotarse los créditos Microsoft ofrece pasar a pago por uso y, si se rechaza, la suscripción se deshabilita. El dueño informa que Microsoft publica hoy montos y vigencias distintos, con vencimientos que pueden ser de 90 días: **el valor real se confirma en el portal del dueño** (monto, fecha de vencimiento, servicios elegibles) y se registra acá |
| R2 | Una suscripción de estudiante puede usar Claude en Azure Foundry | **No verificado** | Intentar el despliegue en la suscripción real o consultar la documentación oficial. Solo afecta a la alternativa C; la decisión propuesta no depende de esto |
| R3 | Enviar datos personales de socios a un proveedor de IA (transferencia a un tercero, potencialmente fuera de Argentina) es compatible con la Ley 25.326 (art. 12, transferencia internacional) | **Requiere revisión legal** | Revisión por una persona habilitada; confirmar si el país destino ofrece nivel adecuado o si corresponde contrato/consentimiento. **No bloquea la demo** (datos 100 % inventados). **Sí bloquea activar la IA con datos reales.** Hasta entonces se mantiene la ofuscación y minimización de [doc 09](../../09-ia-en-el-producto.md) |
| R4 | La cuenta paga de producción exige un titular con capacidad contractual para firmar con los clubes | Supuesto | Definir quién es el responsable (ver preguntas abiertas) |
| R6 | Con DeepSeek, los datos se procesan en una jurisdicción y bajo términos que hay que conocer | **No verificado** | Antes de usarlo con datos reales, revisar dónde se procesan y retienen los datos y sus términos de uso; entra en el dictamen de R3. En la demo no aplica (datos inventados) |
| R7 | El modelo barato alcanza para IA-1 e IA-2 | **No medido** | Comparar con el modelo mejor sobre el mismo conjunto de casos inventados, midiendo acierto y costo |
| R5 | Los costos de producción son tolerables para el modelo de negocio | **No estimado** | Calculadora oficial de cada proveedor con el volumen esperado de [doc 01](../../01-vision-y-negocio.md) |

## Condiciones de aceptación

La demo está aceptada por el dueño; producción sigue en **Propuesto**. Se separa lo que habilita la demo de lo que habilita producción.

### Demo en Azure (aceptada por el dueño el 2026-12-26; esto es lo que falta verificar antes de la muestra de febrero de 2027)

1. Monto, vigencia y servicios elegibles de los créditos de Azure, confirmados en el portal del dueño, con captura o enlace (R1). Debe alcanzar hasta la muestra.
2. Azure andando y verificado (Container Apps, PostgreSQL, Static Web Apps) antes de la muestra y antes de apagar Render, Supabase y Vercel. Los servicios ya los fijó el dueño.
3. Conjunto de casos inventados y comparación de acierto y costo entre DeepSeek y el modelo mejor (R7), para decidir con cuál queda la demo.
4. Confirmación de que la demo usa solo datos inventados. Con eso la revisión legal (R3) **no** la bloquea.
5. Si se quiere considerar la alternativa C: confirmar que Foundry para Claude está disponible en la suscripción de estudiante (R2). Si no, se descarta explícitamente.

### Para aceptar producción y activar la IA con datos reales

1. Dictamen legal sobre R3 (Ley 25.326 art. 12) y cláusula resultante para los términos con los clubes; si el proveedor es DeepSeek, incluye dónde procesa los datos (R6).
2. Nombre del responsable titular de la suscripción paga de producción y acuerdo de las personas del equipo (R4).
3. Estimación de costo de producción con calculadora oficial para el volumen esperado (R5).
4. ADR 0002 con el reemplazo de Supabase Auth.

Si falla el punto 1 de demo, se ajusta el plan dentro de Azure (la alternativa D está descartada). Si falla el dictamen legal, la IA no se activa con datos reales, pero la demo con datos inventados no se ve afectada.
