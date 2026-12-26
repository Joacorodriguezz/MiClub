# 14 — Propuestas de mejora y plan de muestra (febrero 2027)

**Fecha:** 2026-12-26 · **Base de revisión:** `origin/development` @ `8aa43e3`
**Relacionados:** doc 01 (visión), doc 03 (MVP), doc 07 (roadmap), doc 08 (descubrimiento), doc 10 (TPI), doc 11 (traspaso y revisión), docs 12 (testing) y 13 (asistente de consultas), ambos en curso.
**Estado:** propuesta para discusión. No es decisión de diseño; las decisiones que lo sean van a ADR.

> **Nota sobre fuentes.** El doc 11 no existe en `development`: está en el commit `6d28342` de la rama `Joacorodriguezz/repo-code-quality-review`. Se leyó desde ahí. Los docs 12 y 13 todavía no están mergeados; se referencian solo por número y no se describe su contenido.

---

## Resumen ejecutivo

- El producto que existe hoy en `development` cubre **padrón básico, períodos, ledger con pagos manuales y cuenta corriente**, con RLS y tests de aislamiento. **No** cubre el cobro al socio: no hay link público, ni OAuth de Mercado Pago, ni webhooks, ni tabla `accounts`.
- Casi todo lo que la muestra necesita para mostrar "el socio paga" vive en el **PR #17** (+8.790 líneas, abierto desde el 24/12, sin revisar). Su autor declara que no verificó la firma de MP, OAuth, Claude ni un padrón real. La muestra depende de cómo se resuelva ese PR.
- **Propuesta de fecha para la muestra: viernes 12/02/2027**, con un corte de congelamiento de funcionalidades el 05/02/2027. Es una propuesta: **no** asumimos que la fecha de la muestra coincida con la entrega del TPI (ver Parte C).

---

## Parte A — Propuestas de mejora, por usuario

Convenciones: **Esfuerzo** S (≤ 1 semana de una persona part-time), M (1–3 semanas), L (> 3 semanas o depende de algo externo). **Momento**: `Muestra` (entra en febrero), `Después` (post-muestra o post-defensa).

Competidores: la búsqueda web dio resultados sobre todo de **agregadores** (Capterra, GetApp, Mercado Libre). Precios y funciones se marcan como **no verificados en el sitio del proveedor** salvo que se indique lo contrario.

### A1. Tesorero del club (usuario principal)

| # | Problema | Propuesta concreta | Valor | Esfuerzo | Momento |
|---|---|---|---|---|---|
| T1 | La cuenta corriente pide pegar el **UUID de la cuenta** (`development`). Inviable para alguien de 50+ años. | Buscador de socios por nombre o DNI que resuelve la cuenta. Ya está en PR #19. | Alto | S | Muestra |
| T2 | La sesión no se restaura: hay que volver a ingresar email, contraseña y club en cada visita. | Sesión persistente con Supabase Auth y selección de club desde una lista de los clubes del usuario (no UUID). PR #19. | Alto | S | Muestra |
| T3 | La primera pantalla que ve es técnica (estado de `/health` con timestamps ISO). | Pantalla de inicio con tres números (cobrado del mes, emitido, morosos) y el próximo paso sugerido. | Alto | S | Muestra |
| T4 | Los cargos vencidos se validan pero no se muestran. | Lista de morosos ordenada por días de atraso, con filtro por categoría. Ya está en el alcance del MVP (doc 03). | Muy alto | S | Muestra |
| T5 | Un pago en efectivo cambia el saldo sin explicación; el tesorero deja de confiar. | **Diferenciador.** Cada movimiento de la cuenta corriente muestra "por qué cambió": cargo emitido, pago aplicado a qué cargo, contraasiento y quién lo hizo. Reutiliza el ledger. | Muy alto | M | Muestra (versión mínima) |
| T6 | Los importes están a 0.9 rem y los botones miden ~36 px: difícil de leer y tocar en celular. | Tokens de tamaño mínimo (botón ≥ 44 px, importe ≥ 1 rem), contraste AA ya cumplido. | Medio | S | Muestra |
| T7 | Recordar a los socios morosos es manual, uno por uno, en WhatsApp. | Generar mensajes `wa.me` en lote con el link personal de cada cuenta. Ya en doc 03 (cierre). Costo cero, sin API oficial de WhatsApp. | Muy alto | M | Después (requiere link de pago) |
| T8 | Si el tesorero se va, el conocimiento se va con él. | Registro de auditoría legible por el club: quién emitió, quién cobró, quién revirtió, con fecha en zona horaria de Buenos Aires. | Alto | M | Después |

### A2. Socio (paga desde el celular, muchas veces por link)

| # | Problema | Propuesta concreta | Valor | Esfuerzo | Momento |
|---|---|---|---|---|---|
| S1 | El socio no tiene forma de pagar sin pedirle el dato al tesorero. | Link público por cuenta: ve cuánto debe, por qué (cuotas, meses) y paga con Checkout Pro. Sin login. Doc 03, criterio "gama baja con 3G". | Muy alto | L | Muestra (en sandbox) |
| S2 | El socio no sabe si el pago se registró. | Página de estado tras el pago ("Recibido", "Acreditado") que se actualiza sin que el socio recargue. Dependencia: webhook + reconciliación. | Alto | M | Muestra |
| S3 | Un link de pago que pide login o instalar una app se abandona. | Medir en un celular de gama baja con red throttled: tiempo hasta ver el importe. Presupuesto de peso de la página (sugerido: ≤ 150 KB de JS inicial; **a validar**). | Alto | S | Muestra |
| S4 | El socio que paga en efectivo o transferencia no tiene constancia. | Comprobante descargable (PDF simple) por pago aplicado. Doc 03 lo recorta a "comprobante simple". | Medio | M | Después |
| S5 | Los socios de un mismo grupo familiar pagan por separado. | Un link por cuenta familiar que muestra todos los integrantes y su deuda, con un solo pago. Depende de D4 (cuenta familiar). | Alto | M | Después |
| S6 | Lo que el socio ve de su deuda no coincide con lo que dice el club. | Mostrar el mismo detalle que ve el tesorero (cargos y pagos de la cuenta), sin datos de otros socios. | Medio | S | Muestra |

### A3. Administración / secretaría (padrón, altas, bajas, consultas)

| # | Problema | Propuesta concreta | Valor | Esfuerzo | Momento |
|---|---|---|---|---|---|
| A1 | Migrar el Excel es la barrera de adopción número uno (doc 09). | **Importador inteligente (IA-1)** con previsualización: muestra qué entendió de cada columna y qué descartó, y deja corregir antes de confirmar. Está en PR #17 sin revisar. | Muy alto | L | Muestra (si PR #17 se aprueba) |
| A2 | Dar de baja a un socio borra su historial o lo deja inconsistente. | Baja lógica con motivo, fecha y usuario (regla 6). Sin pérdida de cargos ni pagos. | Alto | S | Muestra |
| A3 | Dos socios con el mismo DNI o mail quedan duplicados. | Detección de duplicados en el importador y al dar de alta, con confirmación humana. Doc 09 (IA-1). | Alto | M | Muestra (dentro de A1) |
| A4 | Las consultas del socio ("¿qué debo?", "¿cómo pago?") llegan a secretaría. | **Diferenciador.** Respuesta automática con el link personal y el estado de cuenta, generada desde el ledger. Doc 13 (asistente) cubre parte de esto; no duplicar. | Alto | M | Después |
| A5 | Alta de socio nuevo con categoría y precio vigente, a mano. | Alta con categoría por defecto según la fecha de alta y el precio vigente en esa fecha. | Medio | S | Muestra |

### A4. Comisión directiva / dirigencia (informes, decisiones)

| # | Problema | Propuesta concreta | Valor | Esfuerzo | Momento |
|---|---|---|---|---|---|
| D1 | La comisión decide sin números confiables y los pide al tesorero por WhatsApp. | Resumen mensual de cierre (emitido, cobrado, morosidad, variación) exportable a PDF, con fecha de corte. | Muy alto | M | Muestra (versión de tres números + export) |
| D2 | Nadie puede auditar un período cerrado. | **Diferenciador.** Cierre de período inmutable con hash del listado de cargos y firma de quién lo cerró. Regla 1 y 6 del CLAUDE.md. | Alto | M | Después |
| D3 | Cambiar el valor de la cuota pisa lo que ya se cobró. | Precios con vigencia (doc 03): el cambio aplica desde una fecha, sin tocar cargos ya emitidos. | Alto | S | Muestra (si el modelo de precios ya lo soporta; **verificar**) |
| D4 | No hay forma de ver cuánto cuesta la morosidad en el tiempo. | Serie mensual de tasa de cobranza (métrica norte, doc 01). | Medio | S | Después |

### A5. Operador de MiClub (soporte, onboarding, operación)

| # | Problema | Propuesta concreta | Valor | Esfuerzo | Momento |
|---|---|---|---|---|---|
| O1 | Dar de alta un club requiere que el equipo meta mano (señal de no-SaaS, doc 07). | Alta de club en una sesión: datos del club, owner, conexión de Mercado Pago y carga del padrón, con checklist de estado. | Muy alto | M | Muestra (flujo guiado, no self-service) |
| O2 | No hay forma de saber si un club tiene la conexión de MP sana. | **Diferenciador operativo.** Panel interno por club con: MP conectada, último webhook, último job de reconciliación, cargos sin conciliar. Sin datos personales (doc 10, observabilidad). | Alto | M | Muestra (vista mínima) |
| O3 | Un error del tesorero se resuelve por mail con el dueño de la base. | Acciones de soporte auditadas (anular, revertir con contraasiento) desde panel interno, con motivo obligatorio. | Alto | M | Después |
| O4 | El número de "clubes activos" se confunde con clubes que pagan. | Métrica de activación: club con al menos un período cobrado. | Medio | S | Después |

### A6. Competencia: qué existe y en qué nos diferenciamos

Fuentes: resultados de búsqueda sobre agregadores (Capterra, GetApp, Mercado Libre). **Ninguno de estos datos fue verificado en el sitio del proveedor.** Los precios se citan solo como referencia y pueden estar desactualizados.

| Producto | Lo que se informa (no verificado) | Grieta que deja abierta |
|---|---|---|
| **Clubbi** | Socios, cuotas, cobro con Mercado Pago y avisos por WhatsApp; plan gratis hasta 60 socios; planes pagos desde ~ARS 25.000/mes según un listado | Sin débito automático mencionado; sin diferencial de auditoría visible |
| **ClubAr** | Cuotas y pago online con Mercado Pago, credencial QR; plan "Esencial" desde ~ARS 28.000/mes hasta 200 socios (fuentes distintas) | Precio fijo por tramo de socios; sin trazabilidad de ledger mencionada |
| **Clubin** | Padrón, cuotas con Mercado Pago o efectivo, factura electrónica ARCA, carnet QR; plan Pro ~ARS 109.000/mes con débito automático (otro listado da ~ARS 69.000 para un plan "Club": **precios contradictorios**) | Precio alto para clubes chicos; no queda claro si el débito es por plan o por socio |
| **Forzapp** | Cobros recurrentes con Mercado Pago, reservas, control de acceso con QR; dice operar con ~20 entidades (dato de Mercado Pago) | Orientado a gimnasios y clubes deportivos, no a cuota de socio de club de barrio |
| **CuotaQ** | Cobranza recurrente con Mercado Pago, WhatsApp Business API; empresa de 2024 (dato propio) | Enfoque en recurrencia; sin datos de precio |
| **Gestión Socios** | Padrón, cuotas y carnets digitales; en comparadores para Argentina y Latinoamérica | No se encontró precio ni integración de cobro confirmada |
| **Excel + WhatsApp + alias** | Gratis, ya funciona | No escala, no audita (doc 01) |

**Lo que MiClub puede defender como diferencial, y que ninguna de estas referencias menciona claramente:**

1. **Ledger explicable para el tesorero** (T5) y **cierre auditable para la dirigencia** (D2): la plata se explica movimiento por movimiento.
2. **Importador que muestra lo que entendió** (A1), con confirmación humana y reporte de descartes.
3. **Aislamiento multi-club probado en CI** (RLS), relevante para quien administra varios clubes o para una federación futura.
4. **Plata en la cuenta de Mercado Pago del club** (D1 de doc 06): MiClub no custodia fondos.

Pendiente de verificar: si alguno de los competidores ya ofrece trazabilidad de movimientos o cierre de período. Se verifica con prueba gratuita o con la documentación pública de cada uno, no con listados.

---

## Parte B — Priorización

### B1. Matriz valor vs. esfuerzo y riesgo

| | Esfuerzo/riesgo bajo | Esfuerzo/riesgo alto |
|---|---|---|
| **Valor alto** | **Quick wins:** T1, T2, T4, T6, A2, S3, D1 (versión mínima), O1 | **Apuestas:** S1 (link de pago), A1 (importador), T5 (explicación de movimientos), S2 (estado en vivo) |
| **Valor bajo** | Relleno: T3, A5, D4 | Evitar en la muestra: S4, S5, O3, D2, A4 |

Riesgo alto = depende de PR #17, de Mercado Pago en sandbox (I1–I3 sin resolver) o de la API de Claude.

### B2. Las 10 más importantes, en orden

1. **T1 + T2 — Buscador de socios y sesión restaurada** (PR #19). Sin esto, el tesorero no puede usar lo que ya existe. *S, bloqueante para cualquier demo.*
2. **T4 — Lista de morosos** con días de atraso. Es la pregunta que el tesorero viene a responder.
3. **S1 — Link público de pago por cuenta en Checkout Pro sandbox.** Es la historia que valida el modelo de negocio. *L, depende de PR #17, OAuth, webhook y tabla `accounts`.*
4. **A1 — Importador inteligente con previsualización.** Ataca la barrera de adopción. *L, depende de PR #17 y de un padrón real o de ejemplo.*
5. **T5 — Explicación de cada movimiento de la cuenta.** Es el diferencial visible y la defensa del ledger. *M.*
6. **S2 — Estado del pago en vivo**, con webhook idempotente y reconciliación. Sin esto el socio no confía. *M.*
7. **D1 — Resumen mensual de cierre exportable.** La comisión directiva es quien aprueba la compra. *M, versión mínima.*
8. **O1 + O2 — Alta de club guiada y panel mínimo de salud de MP.** Sin esto cada club nuevo nos cuesta una tarde. *M.*
9. **A2 — Baja lógica con motivo.** Requisito de la regla 6; barato y evita pérdida de historial. *S.*
10. **T6 + S3 — Tamaños táctiles y presupuesto de peso del link.** Baratos y decisivos para el socio con 3G. *S.*

---

## Parte C — Plan para la muestra de febrero de 2027

### C1. Historias de usuario que la muestra debe cubrir

Todas se ejecutan en el **entorno de demo** (Azure o Vercel/Supabase, según la decisión de nube de doc 11), con **datos ficticios** y **Mercado Pago sandbox**.

**H1 — Tesorero importa un padrón de ejemplo.**
Entra con su usuario, elige el club desde una lista, sube `padron-ejemplo-500.xlsx` (datos sucios: DNI faltante, mails repetidos, nombre en una celda), ve la previsualización del importador, corrige dos filas y confirma. Resultado: padrón usable y reporte de descartes. *Depende de A1 y T1/T2.*

**H2 — Tesorero emite el período de febrero y ve morosos.**
Emite el período; el sistema muestra resumen de impacto (cargos a crear, total) y pide confirmación. Vuelve a emitir el mismo período: no se duplica nada. Abre la lista de morosos ordenada por días de atraso. *Depende de la emisión ya existente y de T4.*

**H3 — Tesorero registra un pago en efectivo y entiende el cambio de saldo.**
Busca a un socio por nombre (no por UUID), registra un pago en efectivo, y en la cuenta corriente ve cada movimiento con su explicación. Revierte un pago con contraasiento y el saldo cambia con la razón visible. *Depende de T1, T5 y PR #13 (contraasientos).*

**H4 — Socio paga con link de prueba en sandbox.**
Recibe (en la muestra, por pantalla o por QR de la presentación) el link personal. Lo abre en un celular, ve cuánto debe y por qué, paga con una tarjeta de prueba de Mercado Pago. La página pasa a "Acreditado" sin recargar; el tesorero ve el cargo cancelado en la lista de morosos. *Depende de S1, S2, PR #17 (webhook con firma), tabla `accounts`.*

**Historia de soporte (opcional, si hay tiempo) H5:** el operador da de alta un club nuevo con el checklist y ve el estado de MP en el panel interno (O1, O2).

### C2. Qué NO se muestra, y cómo se presenta

| No se muestra | Cómo se presenta |
|---|---|
| Clubes reales ni padrones reales | Club ficticio "Club Demo Barrio" con 500 socios generados. Se dice en voz alta al inicio. |
| Pagos reales de Mercado Pago | Sandbox con tarjetas de prueba. Se muestra la pantalla de sandbox. |
| Débito automático / suscripciones | Fuera de alcance (doc 03, fase 1.5). Se menciona como próximo paso. |
| Portería / QR de acceso | Fase 2. Se muestra un mockup marcado como tal, o no se muestra. |
| Eventos y venta de entradas | Fase 3. No se menciona salvo en el roadmap. |
| Portal de autogestión del socio con login | Fuera de alcance (doc 03). El link sin login es la respuesta. |
| Factura AFIP/ARCA | Investigar antes de prometer. MVP emite recibo. |
| WhatsApp Business API | Fuera de alcance; el envío es `wa.me` semi-manual. |
| Predicción de morosidad | Descartada (doc 06, D12). No se muestra. |
| IA-2 (conciliación semántica) | Solo si está mergeada y probada con datos ficticios. Si no, se muestra como "en desarrollo" con la pantalla de propuesta mockeada y rotulada. |
| Métricas de IA y costo | Se mencionan en la defensa; no se muestran en la muestra. |

### C3. Cronograma desde hoy (26/12/2026) hasta la muestra

Las semanas empiezan en lunes. La semana 1 es parcial (26/12 a 03/01). **Este cronograma asume dedicación part-time y no contempla el receso de enero del equipo**: si lo hay, se corre todo y se reduce el alcance.

| Semana | Fechas | Trabajo | Depende de | Riesgo |
|---|---|---|---|---|
| S1 | 26/12 – 03/01 | Revisión por commit de **PR #17**. Decidir: partir en PRs chicos o cerrar. Resolver `accounts` (tabla con FK compuesta). | — | **PR #17 sin revisar: 8.790 líneas.** |
| S2 | 04/01 – 10/01 | Mergear PR #19 (UX: T1, T2, T3). Test de aislamiento para `charges`, `payments`, `billing_periods`, `payment_allocations` (doc 11, seguridad). | S1 | Test de aislamiento incompleto |
| S3 | 11/01 – 17/01 | `requireRole` en rutas de finanzas (OWNER ≠ ADMIN). Quitar `UPDATE(role)` de membresías. Lista de morosos (T4). | S2 | Modelo de roles sin decidir (doc 03: dos roles) |
| S4 | 18/01 – 24/01 | Mercado Pago **sandbox**: OAuth con `state`, creación de preferencia, firma de webhook. Cerrar I1 e I2 por escrito. | S1 | **MP sin verificar en sandbox** (I1–I3 pendientes) |
| S5 | 25/01 – 31/01 | Webhook idempotente (tabla de eventos con unique) + job de reconciliación + link público (S1, S2). | S4 | Reconciliación sin cron en Render/Vercel (doc 11) |
| S6 | 01/02 – 07/02 | Importador IA-1 sobre el padrón de ejemplo (H1). Resumen de cierre (D1). **Congelamiento de funcionalidades el 05/02.** | S1, S3 | Claude API sin verificar con padrón real; emisión con posible timeout (doc 11) |
| S7 | 08/02 – 12/02 | Ensayo de H1–H4 en el entorno de demo, datos de ejemplo cargados, guion. **Muestra el 12/02.** | S1–S6 | Sin tiempo de corrección si algo falla |

**Lo que se corta primero si se atrasa:** IA-1 pasa a demo grabada; S2 se muestra con recarga manual; D1 se reduce a tres números sin exportar.

**Dependencias críticas:** PR #17 → S1, S4, S5, S6. Sin PR #17 aprobado no hay H4 real.

### C4. Riesgos

| Riesgo | Probabilidad | Impacto | Mitigación |
|---|---|---|---|
| PR #17 con errores de firma o de aislamiento | Alta | Alto | Revisión por commit en S1; partir en PRs; test de aislamiento antes de mergear |
| Mercado Pago sandbox distinto de lo documentado | Media | Alto | Probar en S4 con cuenta de prueba; si falla, la muestra usa un stub del proveedor rotulado como tal |
| Falta de tabla `accounts` (cuentas sin FK) | Alta | Medio | Migración en S1 con FK compuesta |
| Emisión de períodos supera el timeout de 5 s | Media | Medio | Medir con 500 socios en S3; set-based SQL si hace falta |
| Test de aislamiento incompleto | Alta | Alto | Ampliar en S2; bloqueante en CI |
| Costo de la API de Claude sin presupuesto | Media | Bajo | Límite por club y entorno de demo con cuota fija |
| Equipo part-time y receso de enero | Alta | Alto | Alcance congelado el 05/02; cortes definidos en C3 |
| Fecha del TPI distinta de la muestra | Desconocida | Alto | Ver C5 |

### C5. Fecha de entrega del TPI: pregunta a la cátedra

Los hitos del doc 10 (28/09, 09/11 y 30/11/2026) ya pasaron. El doc 11 los marca como vencidos. **No asumimos** que la cátedra haya cambiado las fechas, ni que la muestra de febrero coincida con una entrega académica.

**Pregunta para la cátedra:** ¿cuál es la fecha vigente de entrega y defensa del TPI, y se acepta una muestra funcional en febrero de 2027 en lugar de la defensa original?

Hasta tener respuesta: la muestra de febrero se planifica como hito del producto (doc 07), no como hito académico.

### C6. Criterios de éxito de la muestra (medibles)

1. **Las 4 historias H1–H4 se completan de punta a punta** en el entorno de demo, en una corrida ensayada, sin intervención manual de la base de datos.
2. **Emitir el mismo período dos veces no duplica cargos**: test automatizado en CI y verificación en la demo.
3. **Un webhook recibido 5 veces produce un solo pago**: test automatizado.
4. **El pago sandbox aparece en el sistema en menos de 60 segundos** sin acción manual (criterio de doc 03).
5. **Importación de 500 socios con datos sucios** termina en menos de 2 minutos y muestra un reporte de descartes (criterio de doc 03; el tiempo de 2 minutos es propuesta, **a validar**).
6. **El link de pago carga en un celular de gama baja con red 3G simulada** en menos de 5 segundos hasta mostrar el importe (propuesta, **a validar**).
7. **Suma de pagos aplicados = total liquidado en sandbox**: conciliación verificada en el entorno de prueba.
8. **Test de aislamiento multi-tenant cubre las 7 tablas con datos** y pasa en CI (bloqueante).
9. **Cero datos reales en el entorno de demo** (verificado con inventario de la base).
10. **Dos de tres tesoreros o personas no técnicas** completan H2 sin ayuda en menos de 5 minutos (prueba de usabilidad con 3 personas, propuesta, **a validar**).

---

## Parte D — Preguntas abiertas para el dueño del producto

1. **¿Cuál es el club de diseño (D3)?** Sin padrón real, el importador se diseña contra un ejemplo inventado. ¿Hay alguno que acepte ver su Excel en enero?
2. **¿Se aprueba PR #17 tal como está, o se parte?** Recomendación: partir en PRs de menos de 1.000 líneas, uno por módulo (importador, MP, webhook).
3. **¿Cómo se cobra a los clubes (D2)?** Sin decisión no se puede mostrar un precio en la muestra. Se propone mostrar "precio por socio activo" sin cifra hasta resolver I1 e I2.
4. **¿Qué se entrega a la cátedra y cuándo?** Ver C5.
5. **¿Se mantiene el alcance de doc 03 (dos roles, sin débito)?** Propuesta: sí, sin cambios para la muestra.
6. **¿Hay presupuesto para Claude API en la demo?** Propuesta: cuota fija mensual con límite por entorno.
7. **Legal (doc 11):** política de privacidad, T&C y DPA no existen. ¿Quién los redacta? La muestra con datos ficticios no los exige, pero un club real sí.
8. **¿Qué se responde si un club pregunta por ARCA (factura)?** Hoy: "recibo, no factura". ¿Se acepta?

### Texto propuesto para otros documentos (no editado por este PR)

- **docs/06 (D2):** agregar "Estado parcial: se propone precio por socio activo, sin cifra, hasta resolver I1 e I2 (ver doc 14, Parte D)".
- **docs/07 (Fase 1, cierre):** agregar el hito "Muestra funcional, 12/02/2027 (propuesta, sin confirmar con la cátedra)".
- **CLAUDE.md:** la línea "Estado: Fase 0 — definición. Todavía no hay código" está desactualizada. Proponer: "Estado: Fase 1 — MVP en desarrollo; ver doc 11 y doc 14".
- **AI-DECISIONS.md:** entrada propuesta: "Este documento (doc 14) fue redactado con asistencia de IA; las cifras de competidores provienen de búsqueda web sobre agregadores y no fueron verificadas en sitios de proveedores."
