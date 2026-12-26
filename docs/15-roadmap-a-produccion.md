# 15 — Roadmap a producción

> Estado al **2026-12-26**. Complementa el [doc 07](07-roadmap.md) (fases de producto) con los hallazgos de las revisiones de `development` y el camino a un entorno de nube real. Las fechas son estimaciones: se recalculan cuando se cierre cada fase.

## 1. Hitos

| Hito | Fecha objetivo | Criterio de salida |
|---|---|---|
| **H1 · PRs base mergeados** | enero 2027 | #24, #23, #19 (corregido), #21 y #22 en `development`, CI verde |
| **H2 · Muestra en entorno de demo** | congelamiento **05/02/2027**, demo **12/02/2027** (propuesta, sin confirmar con la cátedra) | Recorrido de [doc 14](14-propuestas-y-muestra.md) funcionando en Azure (demo) |
| **H3 · Producción sin clubes reales** | abril 2027 (estimada) | Entorno de producción con backups, observabilidad y permisos por club; sin datos reales |
| **H4 · Piloto con un club real** | después de H3 y de la revisión legal | Un club cobrando con su propia cuenta de Mercado Pago |

## 2. Fases

### Fase A · Consolidar lo que ya está (enero)

- Mergear en este orden: **#24 seguridad → #23 calidad → #19 UX → #21 testing → #22 diseño IA → #20 producto**. Razón: #24 y #23 tocan `modules/auth`; hay que rebasear el segundo.
- Antes de mergear #19: corregir las etiquetas de rol (ver Fase B).
- Medir la línea base de la suite de tests (el doc 12 no la midió).
- Agregar lint en CI como PR aparte.

### Fase B · Permisos y seguridad (enero)

- **Modelo de permisos por club.** El owner asigna permisos a roles administrativos (tesorero, cobrador). Hoy #24 deja `requireRole(OWNER, ADMIN)`, que no refleja esto. Es el cambio de mayor impacto de producto y debe ir antes de la muestra.
- Cerrar `UPDATE(deleted_at)` en membresías, y decidir 2FA (`aal`) para roles de dinero.
- Decidir si la tabla `accounts` lleva FK (decisión de dominio, queda en #24).
- Auditoría de grants y RLS en Supabase (incidente de septiembre por RLS mal configurado en otros proyectos).
- Rotar tokens solo si la revisión manual de Vercel muestra accesos no reconocidos.
- Permisos mínimos y pin por SHA en GitHub Actions; `npm audit` en CI.
- Prisma CLI con advisory high sin versión estable que lo corrija: seguir el upstream y registrar la excepción.

### Fase C · Cobranza y pagos (enero–febrero)

- **Emisión de cuotas:** medir con 300, 1.500 y 5.000 cuentas antes de decir que el timeout de 30 s alcanza. Es una hipótesis (doc 12).
- **Revisar PR #17** (padrón, Mercado Pago, webhooks, importador, IA): +8.790 líneas, sin revisión, con claims no verificados. Dos revisores, porque toca el esquema compartido.
- **Mercado Pago:** pruebas en sandbox del flujo de link de pago (S1 del doc 14). Verificar idempotencia real con webhooks duplicados y desordenados.
- **Reconciliación:** job que consulta a MP como fuente de verdad (regla 4 de CLAUDE.md). Hoy no existe.
- Decidir `transfer-review.ts`.
- Validaciones pendientes: `dueDate` y concepto ya están en #23; revisar el resto de los formularios de cobranza.

### Fase D · Muestra de febrero (enero–febrero)

Según doc 14, en orden:

1. Búsqueda de socios y restauración de sesión (T1, T2).
2. Lista de deudores (T4).
3. Link de pago en sandbox de Mercado Pago (S1).
4. Vista previa del importador (A1).
5. Explicación de movimientos (T5).

- **Congelamiento 05/02/2027**; después solo correcciones.
- Confirmar fecha con la cátedra (pendiente).
- **Guía integrada:** confirmar en el enunciado si es requisito del TPI (pendiente). Si lo es, entra antes que el asistente.
- **Asistente de consultas (doc 13):** decisión de MVP pendiente (D13). Solo entra si la decisión es sí y si se resuelve la pregunta de datos personales (Fase F).
- Verificación manual de UX con Supabase Auth real: login, restauración de sesión, teclado. #19 no lo verificó.

### Fase E · Nube (enero–abril)

Decisión vigente en memoria: **demo en Azure con créditos de estudiante; producción después en suscripción paga a nombre del responsable.** Requiere un ADR que reemplace D6. Pendiente: monto real de créditos y elegibilidad de Foundry para Claude.

1. **ADR de nube** (reemplaza D6 en doc 06).
2. **Infraestructura como código** para todo el entorno (Bicep o Terraform, a decidir en el ADR). Sin cambios manuales en el portal.
3. **Entornos:** local, `staging` (demo) y `production`. Cada uno con su propia base y sus propias credenciales.
4. **Cómputo y base:** backend en contenedor con escala a cero para demo; PostgreSQL gestionado con backups automáticos y restauración probada. Verificar precios reales antes de decidir (las cifras de la revisión son aproximadas).
5. **Secretos** fuera del código y del repo (Key Vault o equivalente). Rotación documentada.
6. **Observabilidad:** logs estructurados, errores (Sentry ya está), alertas de jobs fallidos y del webhook de Mercado Pago. Un dashboard mínimo con SLOs (doc 14 y unidad 10 de la guía de estudio).
7. **Pipeline de despliegue:** CI bloqueante (tests de integración con Postgres real), despliegue a `staging` automático y a `production` con aprobación.
8. **Balanceador de carga:** no hace falta mientras la plataforma gestione el tráfico. Se reevalúa con carga real (card en pausa).
9. **Restauración probada:** un ensayo de restauración de backup antes de H3.

### Fase F · Legal y operación (en paralelo, antes de H4)

- Política de privacidad y términos de uso.
- Acuerdo de tratamiento de datos (DPA) con cada proveedor (Supabase, Render o Azure, Vercel, Sentry, proveedor de IA).
- **Transferencia internacional** si el texto de las consultas sale a un proveedor de IA (Ley 25.326, art. 12). Bloquea el asistente hasta resolverse.
- Datos de menores: los socios de un club pueden ser menores. Definir qué se guarda y quién lo ve.
- Cuenta de Mercado Pago a nombre del club (D1 ya decidido).
- Plan de pago de Vercel: el plan Hobby no permite uso comercial. Pasar a Pro antes de cobrar a un club.

### Fase G · Piloto con un club (después de H3)

- Elegir un club (D3 sigue en curso; ningún contacto confirmado).
- Migración del padrón desde Excel con el importador (A1) y revisión humana de cada alta.
- Soporte por canal acordado y un responsable por incidencias.
- Medir uso real y cobranza antes de sumar clubes.

## 3. Hallazgos y dónde se atienden

| Hallazgo | Revisión | Fase | Estado |
|---|---|---|---|
| Permisos: el owner no asigna roles administrativos | seguridad / UX | B | Pendiente, #24 lo deja mal |
| Escalada de rol (`UPDATE(role)`) | seguridad | B | En #24 |
| Dependencias vulnerables | seguridad | B | En #24 (Prisma CLI pendiente) |
| Aislamiento de tablas de dinero sin test | seguridad / testing | A | En #24 |
| Timeout de emisión con consulta por cuenta | calidad | C | En #23, sin medir |
| Idempotencia de pagos (`samePayment`) | calidad | C | En #23 |
| Formato de montos negativos | calidad | C | En #23 |
| Capas (`shared` depende de módulos) | calidad | A y revisión de arquitectura | En #23 parcial |
| TypeScript sin alinear entre backend y frontend | calidad | A | Pendiente (TS 7 rompe `ts-node-dev`) |
| Sin lint en CI | calidad | A | Pendiente |
| Flujo del tesorero, sesión, club sin UUID | UX | A | En #19, sin verificar con Auth real |
| Estado de la cuenta corriente con UUID | UX | D | Depende de la tabla `accounts` |
| Sin reconciliación de MP | producto / cloud | C | Pendiente |
| Estrategia de tests sin línea base | testing | A | Pendiente en #21 |
| Asistente de consultas: decisión de MVP y datos personales | IA / legal | D y F | Pendiente |
| Privacidad, DPA, menores | legal | F | Pendiente |
| Vercel Hobby no comercial | operación | F | Pendiente |

## 4. Qué no está en este roadmap

- **Balanceador de carga** y topologías multi-región: fuera de alcance mientras la plataforma gestione el tráfico.
- **Asistente de consultas** como entrega obligatoria: depende de D13 y de la revisión legal.
- **Costos exactos de nube:** se verifican en las calculadoras oficiales antes de la fase E. Las cifras de las revisiones son aproximadas.

## 5. Decisiones que bloquean

1. Modelo de permisos por club (Fase B).
2. Entrada del asistente de consultas al MVP (D13).
3. Fecha de demo con la cátedra (Fase D).
4. Monto y vigencia de los créditos de Azure, y ADR de nube (Fase E).
5. Tratamiento de consultas con datos personales hacia un proveedor de IA (Fase F).
