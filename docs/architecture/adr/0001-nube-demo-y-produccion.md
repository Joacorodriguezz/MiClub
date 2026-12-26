# ADR 0001 — Nube para la demo educativa y para producción

| | |
|---|---|
| **Estado** | **Propuesto** (no vigente hasta pasar a Aceptado) |
| **Fecha** | 2026-12-26 |
| **Reemplaza parcialmente** | D6 ([doc 05](../../05-arquitectura.md), [doc 06](../../06-decisiones-abiertas.md)), solo en hosting de cómputo e IA |
| **Relacionado** | [Arquitectura cloud checkpoint 01](../01-cloud-checkpoint-01.md), [doc 09](../../09-ia-en-el-producto.md) |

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

## Decisión propuesta

1. **Demo educativa en Azure**, con créditos de estudiante, para cómputo de la API y
   el worker. Es un entorno descartable: sin clientes reales ni datos reales.
2. **Producción después, en una suscripción paga a nombre del responsable** (persona
   o entidad que firma los términos con los clubes), no en una cuenta de estudiante.
3. **La IA llama directo a la API de Anthropic**, solo desde el módulo `ia/`. No se
   usa Bedrock, Vertex AI ni Foundry para el modelo.

### Justificación

| Criterio | Razonamiento |
|---|---|
| **Costo** | Los créditos de estudiante bajan a cero el costo de la demo. En producción el costo es por consumo en una cuenta paga; no se estima acá (verificar en calculadora oficial de cada proveedor). La API directa de Anthropic evita un intermediario entre el uso y la facturación del modelo. |
| **Portabilidad** | El backend es un proceso Express en contenedor y la base es Postgres estándar: corre igual en Azure, Render o cualquier otra nube. Llamar a Anthropic directo desde `ia/` evita acoplar el modelo a una nube, así que cambiar de hosting no obliga a cambiar de IA, ni al revés. |
| **Cumplimiento** | Separar demo (sin datos reales) de producción (cuenta propia del responsable) evita que datos de clubes queden en una cuenta con créditos que vencen o que pertenece a una institución educativa. La API directa deja un único tercero adicional para datos personales (Anthropic) en vez de dos (nube + modelo). Ver riesgo R3. |

## Alternativas consideradas

Precios: **no se citan**. Donde corresponde, "verificar en calculadora oficial".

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

### D. (Referencia) Mantener Vercel + Render + Supabase para todo

- **Ventaja:** ya está definido y versionado en `infra/`; cero trabajo nuevo.
- **Riesgo:** tres consolas y costos base ya reconocidos en el checkpoint 01; no aprovecha créditos de estudiante. Es el valor por defecto si este ADR se rechaza.

## Qué queda igual

Hasta que este ADR pase a Aceptado **no cambia nada**:

- **Supabase Auth y Postgres** (con RLS por `club_id`) siguen siendo la identidad y la base de datos.
- La separación `frontend/` + `backend/`, el módulo `ia/` con interfaz propia y las reglas no negociables de [CLAUDE.md](../../../CLAUDE.md).
- La IA propone y el humano confirma; si falla, el flujo manual sigue ([doc 09](../../09-ia-en-el-producto.md)).

## Qué cambia si se acepta

- El cómputo de la API y el worker de la demo pasa a Azure (servicio concreto a definir en el despliegue; no se elige acá).
- `infra/` y `infra/environments.md` suman el entorno Azure; se actualiza el diagrama del checkpoint 01.
- Se crea la suscripción paga de producción a nombre del responsable, con un plan de migración demo → producción (datos de demo no se migran).
- La implementación de `ia/` usa la API de Anthropic con una clave por entorno, guardada como secreto.
- Se anota el cambio en D6 (doc 05 y doc 06) y en [AI-DECISIONS.md](../../../AI-DECISIONS.md).
- Qué hacer con Supabase en producción (seguir o migrar) **no se decide acá**; requiere un ADR aparte.

## Riesgos y supuestos verificables

| # | Supuesto o riesgo | Estado | Cómo verificarlo |
|---|---|---|---|
| R1 | Monto y vigencia de los créditos de Azure para estudiantes alcanzan para la demo hasta la defensa | **No verificado** | Consultar el portal de la cuenta de estudiante y las condiciones del programa; registrar monto, fecha de vencimiento y servicios elegibles |
| R2 | Una suscripción de estudiante puede usar Claude en Azure Foundry | **No verificado** | Intentar el despliegue en la suscripción real o consultar la documentación oficial. Solo afecta a la alternativa C; la decisión propuesta no depende de esto |
| R3 | Enviar datos personales de socios a un proveedor de IA (transferencia a un tercero, potencialmente fuera de Argentina) es compatible con la Ley 25.326 (art. 12, transferencia internacional) | **Requiere revisión legal** | Revisión por una persona habilitada; confirmar si el país destino ofrece nivel adecuado o si corresponde contrato/consentimiento. Hasta entonces se mantiene la ofuscación y minimización de [doc 09](../../09-ia-en-el-producto.md) y la IA no se activa con datos reales |
| R4 | La cuenta paga de producción exige un titular con capacidad contractual para firmar con los clubes | Supuesto | Definir quién es el responsable (ver preguntas abiertas) |
| R5 | Los costos de producción son tolerables para el modelo de negocio | **No estimado** | Calculadora oficial de cada proveedor con el volumen esperado de [doc 01](../../01-vision-y-negocio.md) |

## Condiciones de aceptación

Para pasar a **Aceptado** se necesita:

1. Monto, vigencia y servicios elegibles de los créditos de Azure, con captura o enlace (R1).
2. Si se quiere considerar la alternativa C: confirmación de que Foundry para Claude está disponible en la suscripción de estudiante (R2). Si no, se descarta explícitamente.
3. Dictamen legal sobre R3 (Ley 25.326 art. 12) y cláusula resultante para los términos con los clubes.
4. Nombre del responsable titular de la suscripción de producción y acuerdo de las personas del equipo (R4).
5. Estimación de costo de producción con calculadora oficial para el volumen esperado (R5).
6. Acuerdo del equipo sobre el servicio de cómputo en Azure para la demo y fecha límite de migración desde Render, si corresponde.

Si el punto 1 o el 3 fallan, el ADR pasa a **Rechazado** o se reformula, y se sigue con la alternativa D.
