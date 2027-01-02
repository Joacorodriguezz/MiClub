# AI Decision Log

Registro de auditoría del uso de asistentes de IA en el desarrollo de MiClub.
Requerido por la sección 3 del TPI (UTN FRLP — Desarrollo de Software Cloud, 2026).

> **No confundir con [`docs/09-ia-en-el-producto.md`](docs/09-ia-en-el-producto.md).**
> Ese documento describe la IA **dentro del producto**. Este audita la IA usada **para
> construirlo**. El TPI exige las dos cosas.

## Cómo se usa este log

Se agrega una entrada cuando un asistente de IA participa en una **decisión de diseño
o en código que llega a `main`**. No se registran autocompletados triviales.

Cada entrada lleva:

1. **Problema abordado** — el desafío técnico concreto.
2. **Prompt / Herramienta** — la instrucción enviada y el asistente empleado.
3. **Salida de la IA** — resumen de lo que propuso.
4. **Validación y corrección humana** — análisis crítico: qué se aceptó, qué se
   corrigió, qué alucinaciones, ineficiencias o riesgos de seguridad se detectaron.

Regla del equipo: **una entrada sin sección 4 escrita por una persona no cuenta.**
El valor del log está en la auditoría, no en el registro.

Convención de identificadores: `AID-NNN`, correlativo, nunca reutilizado.

## Estado de las entradas (revisado el 2026-12-27)

Lo que falta no se completó después: nadie puede reconstruir una revisión que no quedó registrada.

| Qué falta | Entradas |
|---|---|
| Revisión humana: la sección de validación dice «pendiente» o «a completar» | 008, 010 a 018, 019, 020 a 024, 027 a 039, 042, 043, 051 |
| Alguna parte de la validación sin completar o sin verificar | 006, 025, 026 |
| Responsable no registrado | 007, 024 |

**Numeración.** El log tuvo dos `AID-019` y dos `AID-023`. Quedó `AID-019` para el claim `exp` (se había
anotado como «019 bis»), `AID-023` para la reversión de pagos y el ledger pasó a `AID-051`. Las entradas
no están en orden numérico porque llegaron desde ramas distintas.

**Entradas que llegan con otros PR.** `AID-045` y `046` vienen con el PR #40, `047` y `048` con el #43, `053`
con los medios de cobro, `054` con las reglas de cobro y `055` con DNI y adelantos.

---

## AID-001 · Documentación del dominio y modelo de datos

**Fecha:** 2026-08-25 · **Responsable:** Joaquín

**Problema abordado**
Estructurar el dominio de cobranza de cuotas antes de escribir código: cómo
representar deuda, pagos y estado de un socio sin construir algo que se rompa cuando
aparezcan grupos familiares, pagos parciales o correcciones del tesorero.

**Prompt / Herramienta**
Claude Opus 5 vía Claude Code. Pedido de documentar la idea del proyecto como contexto
y señalar qué era clave entender para poder llevarlo a cabo.

**Salida de la IA**
Propuso: (a) ledger inmutable de `cargos` + `pagos` + `aplicaciones_pago` en lugar de
un campo `saldo` mutable; (b) la **cuenta corriente** como unidad de facturación en
lugar del socio, para soportar grupos familiares; (c) historial de precios con
vigencia más congelamiento del monto en el cargo al emitir; (d) estado "al día /
moroso" como proyección derivada, no como campo editable.

**Validación y corrección humana**
- **Aceptado:** el ledger inmutable y los montos en enteros. Es práctica estándar en
  sistemas financieros y el argumento de auditabilidad se sostiene.
- **Aceptado con reserva:** la abstracción "cuenta corriente". Es la propuesta que la
  IA hizo con **más confianza y menos evidencia** — no había ningún dato real de club
  sobre la mesa. Se dejó marcada como decisión **D4** y se abrió el
  [doc 08](docs/08-descubrimiento-club.md) para validarla con clubes reales antes de
  implementarla.
- **Detectado:** las reglas de negocio que la IA listó (prorrateo, mora, cuota
  familiar, exenciones) estaban planteadas como si fueran conocidas. Se reescribieron
  explícitamente como checklist de **incógnitas a relevar**, para no codificar
  supuestos inventados.

---

## AID-002 · Decisión de arquitectura de pagos (D1)

**Fecha:** 2026-08-25 · **Responsable:** Joaquín

**Problema abordado**
Definir en qué cuenta de Mercado Pago cae el dinero del socio: cuenta propia con
liquidación posterior, o cuenta de cada club vía OAuth.

**Prompt / Herramienta**
Claude Opus 5 vía Claude Code, en el marco de la documentación de pagos.

**Salida de la IA**
Recomendó el modelo marketplace (cuenta del club vía OAuth), con el argumento de que
cobrar en cuenta propia constituye custodia de fondos de terceros, con las
obligaciones regulatorias asociadas.

**Validación y corrección humana**
- **Aceptado** como decisión D1, por el argumento comercial más que por el técnico:
  ningún tesorero entrega la recaudación del club a un tercero desconocido.
- **Corrección importante:** la IA dio por sentado que el modelo marketplace es
  compatible con el producto de suscripciones de Mercado Pago. **No lo verificó.** Si
  las suscripciones no admiten comisión de aplicación, se cae la combinación "débito
  automático + cobro por comisión", que es el núcleo del modelo de negocio. Se
  registró como investigación bloqueante **I1** en el
  [doc 06](docs/06-decisiones-abiertas.md) en vez de asumirlo.
- **Riesgo de seguridad detectado en la revisión:** el modelo OAuth implica almacenar
  `access_token` y `refresh_token` de terceros. Se agregó al doc 04 la exigencia de
  cifrado en reposo, rotación y manejo explícito del caso "token revocado".

**Lección registrada:** las recomendaciones de arquitectura que dependen de las
capacidades de una API externa se tratan como hipótesis hasta verificarlas en sandbox.

---

## AID-003 · Verificación de un requisito del enunciado

**Fecha:** 2026-08-25 · **Responsable:** Joaquín

**Problema abordado**
Determinar si el TPI exige integrar IA **dentro del producto** o solo permite
desarrollar **con** asistentes de IA. La diferencia cambiaba el alcance del proyecto.

**Prompt / Herramienta**
Claude Opus 5 vía Claude Code, sobre el PDF del enunciado.

**Salida de la IA**
Afirmó que la integración de IA en el producto era mandatoria y que faltaba por
completo en la documentación.

**Validación y corrección humana**
Se **cuestionó la afirmación** por considerarla una posible sobreinterpretación. Se
exigió la cita textual, que se verificó contra la sección 1 del enunciado: la
integración de servicios de IA figura como pilar mandatorio del proyecto, separada de
la sección 3, donde el uso de asistentes de desarrollo aparece como fomentado.
Confirmado: son dos requisitos distintos y ambos aplican.

**Lección registrada:** toda afirmación de la IA sobre el enunciado se acompaña de
cita a la sección correspondiente. El costo de verificar es bajo; el de construir
sobre un requisito mal leído, no.

---

## AID-004 · Selección del stack (D6)

**Fecha:** 2026-08-25 · **Responsable:** Joaquín

**Problema abordado**
Cerrar la elección de stack con justificación técnica, requisito explícito de
evaluación del TPI.

**Prompt / Herramienta**
Claude Opus 5 vía Claude Code. Pedido explícito de ventajas y desventajas de cada
alternativa antes de decidir.

**Salida de la IA**
Comparativo de Next.js + TypeScript, Rails y Django, encuadrado por la composición
real del MVP (~60% CRUD administrativo, ~30% motor de dinero, ~10% portal público).
Señaló como riesgo técnico principal, común a los tres, la combinación de Row Level
Security con pooling de conexiones.

**Validación y corrección humana**
- **Decisión tomada:** Next.js + Vercel + Supabase, por cobertura completa de la
  matriz de componentes del TPI con servicios gestionados.
- **Corrección de sesgo detectada:** la IA presentó inicialmente Next.js como stack
  propuesto sin haber evaluado alternativas. Recién ante el pedido explícito de
  trade-offs expuso que el 60% de CRUD administrativo es **más lento** en ese stack
  que en Rails o Django. Se aceptó igual, pero con el costo conocido en vez de oculto.
- **Aceptado y escalado:** la advertencia sobre RLS y pooling se incorporó al doc 05
  como riesgo técnico principal, con test de aislamiento multi-tenant en CI.

---

## AID-005 · Diseño de la capa de IA del producto

**Fecha:** 2026-08-25 · **Responsable:** Joaquín

**Problema abordado**
Definir qué funciones de IA integrar de modo que resuelvan dolores reales del negocio
y no queden como una demo agregada al costado.

**Prompt / Herramienta**
Claude Opus 5 vía Claude Code, con la restricción explícita de no proponer un chatbot.

**Salida de la IA**
Cuatro alternativas evaluadas. Se eligieron dos: importador inteligente de padrón y
conciliación semántica de pagos. Propuso que el LLM devuelva un **plan de mapeo**
estructurado en lugar de los datos transformados, y un esquema de conciliación en dos
fases (reglas baratas primero, LLM solo sobre una shortlist).

**Validación y corrección humana**
- **Aceptado:** el patrón "el LLM devuelve un plan, el código determinístico lo
  ejecuta". Elimina la posibilidad de alucinar datos de socios y hace el costo
  independiente del tamaño del archivo.
- **Descartada** la predicción de morosidad, pese a que la IA la presentó como
  atractiva: **un MVP nuevo no tiene historial con qué entrenar**. Habría exigido
  datos sintéticos, es decir una demo que no predice nada real.
- **Agregado por decisión humana:** el requisito de ofuscar identificadores en la
  muestra enviada al proveedor. La IA no lo había planteado, y el padrón de un club
  incluye datos de menores.
- **Agregado por decisión humana:** presupuesto de tokens por club y degradación al
  flujo manual. Sin eso, la IA sería un punto único de falla y un costo sin techo.

---

## AID-006 · Revisión del stack (D6) y estructura inicial del proyecto

**Fecha:** 2026-09-18 · **Responsable:** Lucas

**Problema abordado**
Dejar preparada la estructura inicial de carpetas de MiClub (modular monolith
organizado por dominio) para empezar a codear. Al hacerlo surgió que el stack pedido
—React + Vite + Node/Express + Prisma + PostgreSQL, con split `frontend/` + `backend/`—
contradecía la decisión D6 ya cerrada (Next.js + Vercel + Supabase).

**Prompt / Herramienta**
Claude Opus 4.8 vía Claude Code. Pedido de generar únicamente el esqueleto de carpetas
y archivos base (sin implementar negocio, endpoints, Prisma completo, auth ni pagos).

**Salida de la IA**
Detectó el conflicto con D6 y frenó antes de crear archivos para pedir decisión
explícita en lugar de pisar la decisión documentada en silencio. Una vez confirmado el
cambio, generó: `backend/` (modular monolith con `modules/` por dominio,
`infrastructure/`, `shared/`, `config/`, `app.ts`/`server.ts`, `prisma/schema.prisma`
sin modelos, config base) y `frontend/` (React + Vite, `features/` + `layouts/` de los
tres contextos Platform/Organization/Portal + `shared/`), más `docs/architecture/`.

**Validación y corrección humana**
- **Aceptado:** el cambio de stack a Vite + Express + Prisma y la estructura por
  dominio. La separación FeePlan / Charge / Payment y platform / subscriptions quedó
  reflejada como módulos independientes, en línea con las reglas del proyecto.
- **Corregido:** _(a completar por una persona del equipo)_ — revisar que el
  `.gitignore` heredado (con líneas de Next/Vercel/Supabase, ya inertes) y el resto de
  docs 01–10 no queden inconsistentes con el nuevo stack.
- **Descartado:** mantener D6 sobre Next.js/Supabase y la opción de crear la estructura
  sin registrar el cambio en los docs.

---

## AID-007 · Documento cloud del checkpoint 01

**Fecha:** 2026-09-28 · **Responsable:** no registrado · **Herramienta:** ChatGPT / Codex
**Estado:** propuesta documentada; revisión humana del equipo pendiente en el PR.

**Problema abordado**
Documentar una arquitectura cloud coherente con el esqueleto React/Vite y
Express/Prisma de `development`, tras el cambio de D6, y distinguir el diseño
propuesto de la infraestructura efectivamente comprobada.

**Prompt / Herramienta**
Solicitud de revisar `development`, redactar el documento cloud, revisar su
contenido y aplicar las correcciones antes de abrir un PR. Se usó ChatGPT /
Codex, el repositorio, el PDF original del TPI y documentación oficial de los
proveedores. Los commits siguen el formato semántico del repositorio.

**Salida de la IA**
Documento [cloud del checkpoint 01](docs/architecture/01-cloud-checkpoint-01.md),
con Vercel, Render y Supabase como topología propuesta. Incluye un diagrama y
el estado comprobado en `ec016b3f44a2380e8ce08048e74a9a3e6b8441a5`.
La revisión asistida corrigió seis puntos: recepción durable del webhook antes
del acuse, rol de runtime sin bypass de RLS, claves públicas frente a secretas,
disparador periódico y reconciliación en el diagrama, requisitos del TPI frente
a compromisos internos, y eliminación de una conclusión prematura de cumplimiento.

**Validación y corrección humana**
El solicitante autorizó aplicar las correcciones y abrir el PR después de recibir
la revisión. Esa autorización no acredita una prueba de infraestructura ni la
elección final de proveedores o planes. Esta sección registra ese hecho y **no
sustituye la auditoría escrita por una persona del equipo**, exigida por este log.
El revisor debe dejar en el PR o completar aquí qué acepta, corrige o descarta
del diseño, especialmente proveedores, región, presupuesto y aislamiento.
Las comprobaciones de fuentes realizadas por el asistente son revisión asistida.

---

## AID-008 · Decisiones de despliegue CP1 (regiones, planes, presupuesto)

**Fecha:** 2026-09-28 · **Responsable:** Luca Giordani · **Herramienta:** Cursor Agent

**Problema abordado**
El checkpoint 01 exige setup de infraestructura con decisiones justificadas. La config
estaba versionada (`infra/render.yaml`, guía de provisión) pero faltaba cerrar las
decisiones de la sección 6.1 del doc cloud: proveedores, región, presupuesto y registro
de ambientes.

**Prompt / Herramienta**
Solicitud de cerrar el entregable CP1 completando [`infra/environments.md`](infra/environments.md),
un script de verificación reproducible y la actualización del estado en el doc de
arquitectura. Asistente: Cursor Agent.

**Salida de la IA**
- [`infra/environments.md`](infra/environments.md): decisiones cerradas (Vercel Hobby,
  Render Free, Supabase Free; DB en São Paulo, API en Oregon; USD 0/mes estimado).
- [`infra/verify-setup.sh`](infra/verify-setup.sh): curl a `/health` y frontend HTTPS.
- Actualización de sección 6 en
  [`docs/architecture/01-cloud-checkpoint-01.md`](docs/architecture/01-cloud-checkpoint-01.md).

**Validación y corrección humana**
- **Aceptado:** topología ya aprobada en AID-007; estas decisiones operativas son
  coherentes con el doc cloud y los free tiers del MVP.
- **Pendiente:** otro integrante debe validar región/presupuesto y completar URLs tras
  provisionar Supabase, Render y Vercel (~15 min). Las URLs no se inventan en el repo.

---

## AID-009 · Backend base operativo (Express, health, Prisma, test)

**Fecha:** 2026-10-08 · **Responsable:** Luca Giordani · **Herramienta:** Cursor Grok 4.6

**Problema abordado**
El checkpoint 02 pide backend operativo y una prueba de integración, compatible con
el Blueprint de Render (`npm run build` / `npm start` / `GET /health`). El esqueleto
tenía scripts y archivos vacíos, sin dependencias ni lockfile.

**Prompt / Herramienta**
Implementar el backend base en cinco pasos: toolchain Express+TypeScript, CORS y
errores, `/health`, cliente Prisma mínimo, Vitest+Supertest. Sin lógica de negocio,
sin secretos, sin tocar frontend/infra/docs/.github.

**Salida de la IA**
- `backend/package.json` + `package-lock.json` (Express 4, Prisma 6, TypeScript 5,
  Vitest 2) para correr en Node 18+ y en el build de Render.
- `createApp()` con `express.json`, CORS vía `CORS_ORIGIN`, 404 y error handler.
- `GET /health` → `{ status, uptime, timestamp }`.
- Cliente Prisma singleton sin modelos de dominio.
- Test de integración de `/health` (`npm test`).

**Validación y corrección humana**
- **Aceptado:** alcance prolijo (sin lógica de negocio), `npm ci` / build / test en
  local, commits convencionales y plantilla de PR. Cliente Prisma sin importadores ni
  modelos: base preparada, la conexión real se validará en un PR posterior con Postgres.
  `/health` sin DB alineado con liveness en Render.
- **Corregido (revisión cruzada):** CORS con lista separada por comas y patrón opcional
  (`CORS_ORIGIN_PATTERN`) para previews de Vercel; obligatorio `CORS_ORIGIN` si
  `NODE_ENV=production` (fallo al arrancar, sin default silencioso a localhost);
  middleware `cors` registrado antes de `express.json()` para no enmascarar 400 como
  error de CORS. Permisos de `node_modules` y `cache: false` en Vitest por EACCES local.
  Versiones fijadas Prisma 6 / Express 4 / Vitest 2 para Node 18+.
- **Descartado / fuera de este PR:** `/ready` con `SELECT 1`, test de integración contra
  Postgres, workflow de GitHub Actions y deduplicar `prisma generate` en `render.yaml`
  (seguimiento en PRs del Checkpoint 2).

---

## AID-010 · Schema multi-tenant, RLS, test de aislamiento y CI

**Fecha:** 2026-10-25 · **Responsable:** Joaquín · **Herramienta:** Claude Opus 5.5 vía Claude Code

**Problema abordado**
El aislamiento entre clubes es una regla no negociable (CLAUDE.md, regla 3) y el
doc 05 marca como riesgo técnico real la combinación de RLS con pooling de
conexiones. Hacía falta el primer schema con tenant, aislamiento aplicado en la base,
una prueba que lo demuestre y un CI que la haga bloqueante. El repo no tenía
modelos, migraciones ni GitHub Actions.

**Prompt / Herramienta**
Claude Code, sobre la rama del PR #6. Pedido: plan explicado y luego implementación
del schema mínimo (organizaciones, usuarios, membresías), RLS, contexto de tenant
por request, test de aislamiento contra Postgres real y workflow de CI.

**Salida de la IA**
- Modelos `Organization`, `User` y `OrganizationMembership` (rol `OWNER`/`ADMIN`),
  ids UUID, `deleted_at` para bajas lógicas. Nombres en inglés, como los módulos.
- Migración `init_tenancy`: tablas generadas por Prisma más SQL escrito a mano con
  RLS forzado (`FORCE ROW LEVEL SECURITY`), rol `miclub_app` sin `BYPASSRLS` y sin
  permiso de DELETE, y la función `app_current_organization_id()`.
- `withTenant(organizationId, fn)`: transacción con `SET LOCAL ROLE miclub_app` y
  `set_config('app.organization_id', id, true)`. El contexto muere con la
  transacción, lo que lo hace seguro con un pooler en modo transacción.
- Tests de integración: lectura cruzada, falla cerrado sin tenant, inserción y
  modificación cruzadas, DELETE prohibido y que el contexto no sobreviva a la
  transacción (13 tras la revisión del PR).
- `.github/workflows/backend-ci.yml`: Postgres 16 como servicio, typecheck, build,
  tests, migraciones, chequeo de drift entre schema y SQL, test de aislamiento.

Verificación hecha durante la sesión, contra Postgres 16 local:
- Todo el pipeline en el orden del workflow, en verde.
- Cada regresión hace fallar tests: desactivar RLS en `organization_memberships`,
  darle `BYPASSRLS` al rol de runtime o devolverle `INSERT` sobre membresías.
- La migración aplica con un usuario no superusuario con `CREATEROLE`, como el
  `postgres` de Supabase.
- Hallazgo: con `FORCE ROW LEVEL SECURITY`, ese mismo usuario no puede insertar
  sin tenant. Es lo buscado, pero los procesos administrativos (seed, alta de
  clubes desde la plataforma) van a necesitar un rol con `BYPASSRLS`.

**Validación y corrección humana**
- **Corregido (revisión de Luca Giordani en el PR #7):**
  - La IA había dado `INSERT` sobre `organization_memberships` al rol de negocio,
    con una política que solo exigía la organización propia. Un club podía
    sumarse como miembro a cualquier usuario por su id y, por la política de
    `users`, leer su email. Se verificó el ataque contra Postgres y se corrigió:
    el rol no puede crear membresías ni cambiar su `user_id` u
    `organization_id`; solo `role`, `updated_at` y `deleted_at`. El test cubre
    los dos intentos.
  - El test conectaba con el superusuario del contenedor. Las queries ya corrían
    como `miclub_app` dentro de `withTenant`, pero no se probaba el rol real de
    la API ni qué pasa con una query sin `withTenant`. Ahora hay un rol LOGIN de
    runtime (`miclub_runtime`) sin `SUPERUSER` ni `BYPASSRLS`, separado del rol
    de migraciones, y el test verifica sus atributos y que sin tenant no ve
    filas. La migración ya no le concede `miclub_app` al usuario que migra.
- _(A completar por Joaquín después de leer el código.)_ Puntos a validar:
  - Confirmar en el proyecto de Supabase si el rol `postgres` tiene `BYPASSRLS`
    (`select rolbypassrls from pg_roles where rolname = 'postgres'`) y decidir cómo
    se hacen las operaciones de plataforma.
  - Crear el rol LOGIN de runtime en Supabase, miembro de `miclub_app`, y usarlo
    en la `DATABASE_URL` de la API.
  - Confirmar que la API se conecta por el pooler de Supabase en modo transacción.
  - Revisar que nombrar el código en inglés (en lugar del español del CLAUDE.md
    original) sea la decisión del equipo.

## AID-051 · Ledger de cobranza: períodos, cargos, pagos y cuenta corriente

> Antes `AID-019` y después `AID-023`: los dos números ya tenían dueño. Renumerada el 2026-12-27.

**Fecha:** 2026-10-29 · **Responsable:** Joaquín · **Herramienta:** Claude Opus 5.5 vía Claude Code

**Problema abordado**
El Checkpoint 2 pide backend operativo y pruebas de integración. El núcleo de
MiClub es el ledger: emitir las cuotas de un período sin duplicar, registrar
pagos, aplicarlos a la deuda y derivar el saldo, cumpliendo las reglas 1, 2, 3, 5,
6 y 7 del CLAUDE.md. No había ninguna tabla de dinero.

**Prompt / Herramienta**
Claude Code, sobre la rama del PR #7. Pedido: implementar las tareas de M3
Cobranza para el CP2 (schema del ledger, emisión idempotente, pago manual con
aplicación a los cargos más viejos, saldo derivado y prueba de integración del
flujo), commitear y pushear.

**Salida de la IA**
- Modelos `BillingPeriod`, `Charge`, `Payment` y `PaymentAllocation`. Montos
  `BIGINT` en centavos, moneda `ARS`, vencimientos como `DATE` en hora de Argentina.
- Migración `finance_ledger`: el SQL de tablas lo generó el propio Prisma
  (`migrate diff` entre el schema anterior y el nuevo) y se le agregó a mano:
  checks de montos, triggers que prohíben UPDATE y DELETE en los registros de
  dinero (también para el dueño de las tablas), un trigger que impide aplicar más
  de lo que tiene el pago o le falta al cargo y exige misma cuenta, un trigger
  que impide que un período emitido vuelva a abierto, permisos de solo SELECT e
  INSERT para `miclub_app` y RLS forzado en las cuatro tablas.
- Emisión idempotente por índice único `(organization_id, account_id,
  billing_period_id, type)` con `ON CONFLICT DO NOTHING`. Reemitir no duplica.
- Aplicación FIFO como función pura (`allocateFifo`), con lock por cuenta
  (`pg_advisory_xact_lock`) para que dos pagos simultáneos no se pisen. El saldo a
  favor se aplica solo cuando se emiten cuotas nuevas.
- Cuenta corriente derivada: estado de cada cargo, deuda, saldo a favor, vencido
  y "al día / moroso". Nada de eso se guarda.
- Rutas bajo `/api/v1` que exigen `req.tenant`. Como el middleware de auth no
  existe todavía, hoy responden 401: nunca se toma el club de un header.
- 13 tests unitarios nuevos y 19 de integración (flujo completo, idempotencia,
  inmutabilidad, topes, aislamiento entre clubes y API por HTTP).

Verificación hecha durante la sesión, contra Postgres 16 local:
- Typecheck, build, tests unitarios (19) e integración (28, con los 9 de AID-010)
  en verde. En este entorno el binario de Prisma estaba bloqueado: los tests de
  integración corrieron con el motor WASM y el adaptador `pg`, con el mismo código
  de la app. El CI corre con el motor normal.
- Sacando el trigger de inmutabilidad, el de aplicaciones y la política RLS de
  `charges`, fallan 6 tests: detectan la regresión.
- Corrección durante la sesión: los triggers usaban SQLSTATE de clase 23, que
  Prisma traduce a sus propios códigos y pierde el mensaje. Quedaron con el código
  por defecto.

**Revisión del 20/11/2026 con Codex (Astra)**

Joaquín pidió revisar el módulo y preparar un PR a development. Se conservó la migración original y se añadió otra para la FK compuesta por club y período y la clave de operación del pago manual. La emisión toma los locks por cuenta en orden estable antes de consultar pagos. La cuenta corriente comparte esos locks para leer cargos y pagos coherentes. Cada ruta exige un actor y una transacción del rol de runtime.

PostgreSQL 16.16 efímero local: tres migraciones aplicadas, diff de Prisma sin diferencias, typecheck y build correctos, 19 pruebas unitarias y 34 de integración aprobadas. Los nuevos casos cubren pago durante la emisión, FK entre clubes y doble envío de efectivo. El test HTTP inyecta el contexto de autenticación. Falta integrar el JWT del PR #9 y resolver el usuario interno de la membresía. Se renumeró esta entrada para respetar las entradas del PR #9 y la rama de verificación CP1.

**Validación y corrección humana**
- _(A completar por Joaquín después de leer el código.)_ Puntos a validar:
  - `account_id` no tiene FK porque la tabla de cuentas es del módulo de padrón
    (Facundo). Acordar que su migración agregue la FK.
  - La emisión recibe el monto de cada cuenta desde quien llama. Acordar con el
    módulo de padrón cómo se calcula desde categoría y precio vigente.
  - Confirmar la regla FIFO (pagos más viejos a cargos más viejos) con un club.
  - Solo hay cargos `FEE` y `LATE_FEE`. Bonificaciones y anulaciones de cargos
    quedan para contraasientos, antes de la defensa.
  - Acordar con el módulo de Mercado Pago (Lucas) que el webhook registre el pago
    y llame a `allocateOpenBalance`.

---

## AID-011 · Aprovisionamiento de Supabase y Render, y rotación de credenciales

**Fecha:** 2026-11-21 · **Responsable:** Joaquín · **Herramienta:** Claude Sonnet 5.5 vía Claude Code

**Problema abordado**
Levantar el ambiente cloud (base y API) a partir de lo ya versionado en `development`
y dejar la conexión de la API a la base funcionando.

**Prompt / Herramienta**
Claude Code con los conectores de Supabase y Render. Se pidió levantar el proyecto en
ambos y después automatizar toda la configuración posible.

**Salida de la IA**
Creó el proyecto `miclub` en Supabase (São Paulo), aplicó la migración `init_tenancy`,
creó el rol `miclub_runtime`, registró la migración en `_prisma_migrations` y desplegó
`miclub-api` en Render desde `development`.

**Validación y corrección humana**
- **Corregido:** la primera `DATABASE_URL` usaba la conexión directa, que no resuelve
  por IPv4. Se probó el login contra los poolers y se cambió al session pooler
  (`aws-0-sa-east-1`, puerto 5432).
- **Corregido:** la contraseña inicial de `miclub_runtime` quedó en una conversación;
  se rotó y se verificó que la anterior es rechazada.
- **Corregido:** la IA afirmó al inicio que no había backend; estaba en
  `origin/development`, no en la rama de trabajo.
- **Pendiente de revisión humana:** la migración se aplicó con la herramienta de
  Supabase y se registró en Prisma con SQL a mano; confirmar con
  `prisma migrate status`. El advisor de Supabase marca `app_current_organization_id`
  con `search_path` mutable (WARN): corregirlo con una migración nueva, no con un
  cambio manual en la base. La API usa el pooler en modo session, no transaction como
  decía el pendiente de AID-010.

---

## AID-012 · GET /ready y generate único en el build de Render

**Fecha:** 2026-11-04 · **Responsable:** Luca Giordani · **Herramienta:** Cursor Grok 4.7

**Problema abordado**
`GET /health` no toca la base, a propósito: es el liveness de Render y tiene que
responder aunque Postgres no esté. El checkpoint 2 pide un backend operativo contra
la base. Faltaba un readiness check con `SELECT 1` y sacar el `prisma generate`
duplicado del Blueprint (AID-009 lo había dejado afuera).

**Prompt / Herramienta**
Cursor, sobre `feat/backend-ready` (desde `origin/development`). Paso 1: `GET /ready`
que ejecute `SELECT 1` (200 si responde, 503 si falla), test de integración, y
quitar el `npx prisma generate` extra de `infra/render.yaml`. Sin padrón, cobranza
ni Mercado Pago. Sin confirmar todavía qué rol usa `DATABASE_URL` en Render.

**Salida de la IA**
- `GET /ready` usa el cliente Prisma del proceso (`DATABASE_URL`) recién al atender
  el request, para que `/health` siga levantando sin base. 200 `{ status: "ok" }`,
  503 `{ status: "unavailable" }`. El cuerpo del 503 no incluye el error: Prisma
  puede meter el connection string en el mensaje.
- El 503 se prueba con una sonda inyectada (sin Postgres). El 200 de integración
  no inyecta sonda: pega a `SELECT 1` real.
- `buildCommand` de Render queda en `npm install && npm run build`. `prebuild` ya
  corre `prisma generate`.
- `healthCheckPath` sigue en `/health`.

**Validación y corrección humana**
- **Pendiente:** Luca revisa el diff antes de commitear. Esta entrada no marca el
  cambio como aceptado.
- El rol de `DATABASE_URL` en Render y en Supabase sigue sin confirmar. `/ready`
  solo prueba que esa URL responde; no demuestra que sea el rol de runtime sin
  `BYPASSRLS`. Eso queda para el middleware de auth.

---

## AID-013 · Frontend base que consulta /health y /ready

**Fecha:** 2026-11-04 · **Responsable:** Luca Giordani · **Herramienta:** Cursor Grok 4.7

**Problema abordado**
El frontend era un cascarón: `package.json` sin dependencias, `index.html` sin punto
de entrada y dos plantillas de entorno iguales. El checkpoint 2 pide una demo
desplegable. Hacía falta una SPA mínima que muestre si la API está viva y si la
base responde, leyendo la URL desde el entorno y sin hardcodearla.

**Prompt / Herramienta**
Cursor, paso 2 sobre `feat/backend-ready`. React + Vite + TypeScript, React Router,
cliente de `VITE_API_URL`, una pantalla que consulte `/health` y `/ready`,
`.env.example` y `vercel.json` solo si hacía falta. Sin login, sin padrón, sin
cobranza y sin inventar la URL de Render.

**Salida de la IA**
- App en `src/app`, pantalla en `src/pages/StatusPage.tsx`, cliente en
  `src/shared/api/client.ts`. Ruta `/` y un aviso en cualquier otra ruta.
- `VITE_API_URL` vacía o que no sea http(s) se muestra en la pantalla; no hay URL
  de producción escrita en el código. `.env.example` queda en `http://localhost:3000`
  y se borró el duplicado `frontend/env.example`.
- `vercel.json` ya reescribía a `index.html`. No se tocó.
- El build sigue siendo `tsc -b && vite build`, con `tsconfig` partido en app y node
  para que ese script typecheckee.

**Validación y corrección humana**
- **Pendiente:** Luca revisa el diff antes de commitear. Esta entrada no marca el
  cambio como aceptado.
- En Vercel hay que cargar `VITE_API_URL` con la URL real de Render, y en Render
  `CORS_ORIGIN` tiene que incluir el origen del frontend. Esas URLs no están en el
  repo.

---

## AID-014 · Middleware de JWT y tenant con rol de runtime

**Fecha:** 2026-11-04 · **Responsable:** Luca Giordani · **Herramienta:** Cursor Grok 4.7

**Problema abordado**
Había que validar el access token de Supabase Auth y fijar el club con `withTenant`,
sin usar el rol que migra. En Render no se pudo confirmar `DATABASE_URL`. El doc de
arquitectura dice que el navegador elige el club, pero la API solo lo acepta si el
usuario es miembro, y que la conexión de la API no tiene `BYPASSRLS`. El rol de
runtime no ve membresías hasta que el tenant está fijado: fijarlo antes de comprobar
la membresía abriría ese club.

**Prompt / Herramienta**
Cursor, paso 3 sobre `feat/backend-ready`. Reusar `withTenant`. El middleware recibe
un cliente armado como en el test de aislamiento (`RUNTIME_DATABASE_URL`). El test
de integración falla si `current_user` es superuser o tiene `BYPASSRLS`. Sin login
de frontend, sin Render y sin inventar un proyecto de Supabase.

**Salida de la IA**
- `GET /session` exige `Authorization: Bearer` y `X-Organization-Id`.
- El JWT se verifica en HS256 con emisor `${SUPABASE_URL}/auth/v1`, audiencia
  `authenticated`, vencimiento y `role = authenticated`. El email del token no se
  copia a la request ni a la respuesta.
- La membresía se consulta con `app_membership_role`, función `SECURITY DEFINER`
  que devuelve solo el rol. Después el handler lee la organización con `withTenant`
  y el cliente de runtime.
- Si ese cliente es privilegiado, la respuesta es 503 y no se leen datos del club.
- Sin `RUNTIME_DATABASE_URL` o sin secret, `/session` queda en 503. `/health` sigue
  abierto. No hay project ref de Supabase en el repo.

**Validación y corrección humana**
- **Pendiente:** Luca revisa el diff antes de commitear. Esta entrada no marca el
  cambio como aceptado.
- Quien tenga Supabase tiene que crear el rol LOGIN miembro de `miclub_app`, sin
  `SUPERUSER` ni `BYPASSRLS`, y cargar `RUNTIME_DATABASE_URL`, `SUPABASE_URL` y
  `SUPABASE_JWT_SECRET` en el proceso de la API. `DATABASE_URL` no reemplaza eso.

---

## AID-015 · Login de Supabase y token hacia la API

**Fecha:** 2026-11-04 · **Responsable:** Luca Giordani · **Herramienta:** Cursor Grok 4.7

**Problema abordado**
El backend ya valida el access token y el club en `GET /session`. Faltaba la
pantalla para que un administrador inicie sesión con Supabase Auth y mande ese
token. No hay proyecto de Supabase cargado: las variables pueden estar vacías o
en el placeholder del ejemplo.

**Prompt / Herramienta**
Cursor, paso 4 sobre `feat/backend-ready`. Login en el frontend y envío del token
al backend, aunque `VITE_SUPABASE_URL` y `VITE_SUPABASE_ANON_KEY` estén vacías.
Sin inventar un project ref ni una anon key.

**Salida de la IA**
- Ruta `/ingresar`: email, contraseña e id del club.
- Si falta la config, o sigue el placeholder `YOUR_PROJECT` / `your-anon-key`, la
  pantalla avisa y no crea el cliente de Supabase.
- Con config, `signInWithPassword` y después `GET /session` con
  `Authorization: Bearer` y `X-Organization-Id`. La pantalla muestra el id del
  club y el rol. No muestra el token ni repite el email.
- La contraseña se borra del estado al enviar el formulario.

**Validación y corrección humana**
- **Pendiente:** Luca revisa el diff antes de commitear. Esta entrada no marca el
  cambio como aceptado.
- Para probarlo contra el proyecto real hay que completar `.env.local` con la URL
  y la anon key de Supabase, y `VITE_API_URL` con la API. Esos valores no están
  en el repo.

---

## AID-016 · Pipeline de migraciones, Render y previews de Vercel

**Fecha:** 2026-11-04 · **Responsable:** Luca Giordani · **Herramienta:** Cursor Grok 4.7

**Problema abordado**
El checkpoint pide migraciones aplicadas por el pipeline, la API desplegada y un
preview de Vercel en cada PR. Backend CI ya migraba una Postgres efímera de tests.
No hay URL de Render, project id de Vercel ni connection string de Supabase, y
[`environments.md`](infra/environments.md) registra un solo ambiente, en la rama
`development`. El doc académico dice que producción es `main`.

**Prompt / Herramienta**
Cursor, paso 5 sobre `feat/backend-ready`. Extender Actions para migrar, disparar
Render y habilitar previews. Listar los secrets. No inventar URLs, DSN ni un
resultado de deploy.

**Salida de la IA**
- En push a `development`, después de los tests, `prisma migrate deploy` usa
  `MIGRATION_DATABASE_URL` y un POST al `RENDER_DEPLOY_HOOK_URL`. Esos valores no
  se imprimen. Si falta alguno, el job avisa y no llama a la base ni a Render.
- `main` no migra ni despliega. No hay una segunda base en el registro.
- El frontend construye en PR y en `main`/`development`. El preview (PR) y el
  publish del proyecto de Vercel (push a `development`) corren solo con
  `VERCEL_TOKEN`, `VERCEL_ORG_ID` y `VERCEL_PROJECT_ID`. Sin ellos no hay URL.
- El blueprint deja `autoDeploy: false` para que el hook corra después de migrar,
  y declara las env de auth. El patrón de CORS de los previews no es un secreto.

**Validación y corrección humana**
- **Pendiente:** Luca revisa el diff antes de commitear. Esta entrada no marca el
  cambio como aceptado.
- Quien tenga las cuentas sigue el orden de [`infra/README.md`](infra/README.md).
  Hasta entonces el workflow no desplegó nada.

---

## AID-017 · Logs estructurados con club_id y sin datos personales

**Fecha:** 2026-11-04 · **Responsable:** Luca Giordani · **Herramienta:** Cursor Grok 4.7

**Problema abordado**
El TPI pide una línea de log con `club_id` y sin datos personales, tokens ni el
contenido de un archivo importado. El proceso escribía texto con `console`, y el
fallo de `/ready` podía terminar registrando el error de la base.

**Prompt / Herramienta**
Cursor, paso 6 sobre `feat/backend-ready`. Log estructurado con el id del club y
sin DNI, nombre ni email. Sin Sentry: eso es el paso siguiente.

**Salida de la IA**
- Cada evento es una línea JSON. `club_id` está siempre; es null si no hay un
  UUID. El valor es el `organization_id` del tenant. El campo se llama `club_id`
  porque así lo nombra la observabilidad del TPI. El schema no se renombra.
- El logger solo copia nivel, mensaje, request id, club, método, path, status y
  duración. Un email, un nombre, un DNI o un token que llegue como campo extra
  no se serializa. El path se guarda sin query. Un email o un `Bearer` dentro
  del mensaje se reemplaza.
- El header de club se loguea solo si es un UUID. `/ready` registra que la base
  no respondió, sin el error original.

**Validación y corrección humana**
- **Pendiente:** Luca revisa el diff antes de commitear. Esta entrada no marca el
  cambio como aceptado.

---

## AID-018 · Sentry en la API y en el frontend, DSN por entorno

**Fecha:** 2026-11-04 · **Responsable:** Luca Giordani · **Herramienta:** Cursor Grok 4.7

**Problema abordado**
El TPI pide los errores en Sentry, agrupados por módulo. No hay organización ni
DSN de Sentry. El login pide email y contraseña: un SDK con breadcrumbs, replay
o variables locales se los llevaría.

**Prompt / Herramienta**
Cursor, paso 7 sobre `feat/backend-ready`. Sentry en backend y frontend con el
DSN desde el entorno. Sin inventar un DSN ni un proyecto.

**Salida de la IA**
- `SENTRY_DSN` y `VITE_SENTRY_DSN`. Vacío, http, o un placeholder con `YOUR_`:
  el SDK no arranca y no hay llamada de red.
- El backend no carga las integraciones por defecto (nada de HTTP, Prisma ni
  variables locales). El evento sale sin usuario, request, breadcrumbs ni
  `server_name`. Email, Bearer y URLs de Postgres del mensaje se reemplazan.
- El tag `module` sale de la ruta (`platform`, `auth`, o el primer segmento) y
  el fingerprint lo incluye. `club_id` solo si el header es un UUID. No se
  reportan los 4xx.
- El frontend no activa replay ni tracing. El diálogo de Sentry, que pide
  nombre y email, queda apagado. El DSN del browser va en Vercel, no en Actions.

**Validación y corrección humana**
- **Pendiente:** Luca revisa el diff antes de commitear. Esta entrada no marca el
  cambio como aceptado.
- Quien tenga la cuenta de Sentry sigue el orden de [`infra/README.md`](infra/README.md).
  Hasta entonces no se envió ningún evento.

---

## AID-019 · El access token exige el claim exp

**Fecha:** 2026-11-26 · **Responsable:** Luca Giordani · **Herramienta:** Cursor Grok 4.7

**Problema abordado**
En la review de la PR, `verifyAccessToken` documenta el vencimiento como
obligatorio, pero `jsonwebtoken.verify` solo rechaza un `exp` vencido cuando el
claim existe. Un JWT firmado en HS256 sin `exp` pasaba como sesión.

**Prompt / Herramienta**
Cursor, sobre `feat/backend-ready`. Pedido de la review: exigir que `exp` esté
presente y sea numérico, y agregar un test con un token válido sin ese claim.

**Salida de la IA**
- Después de `jwt.verify`, la función rechaza el payload si `exp` no es un número
  finito. Cubre el claim ausente y también `NaN` o `Infinity`, que la librería
  no trata como vencidos.
- El test firma un token con emisor, audiencia y `role` correctos, sin `exp`, y
  espera `UnauthorizedError`.

**Validación y corrección humana**
- **Pendiente:** Luca revisa el diff antes de commitear. Esta entrada no marca el
  cambio como aceptado.

---

## AID-020 · Correcciones de la review del PR #9 y validación del JWT con JWKS

**Fecha:** 2026-11-26 · **Responsable:** Joaquín · **Herramienta:** Claude Code (Claude Opus 5.5)

**Problema abordado**
La review del PR #9 pidió tres cambios bloqueantes: `/ready` probaba `DATABASE_URL`
y no la conexión de runtime, la API arrancaba en producción con la auth apagada, y
los tests del frontend no corrían en CI. Al preparar el ambiente, el JWKS del
proyecto Supabase (`/auth/v1/.well-known/jwks.json`) mostró que los access tokens
se firman con ES256. La API solo aceptaba HS256: todo login real iba a dar 401.

**Prompt / Herramienta**
Claude Code sobre `feat/backend-ready`: "decime qué falta para lanzar" y después
"hacelo vos". El asistente leyó la review, consultó Vercel, Render y Supabase por
sus conectores y aplicó los cambios.

**Salida de la IA**
- `/ready` usa `checkRuntimeDatabase`: rechaza superuser o BYPASSRLS y hace
  `SELECT 1` con el cliente de runtime. Timeout de 2 s y cache de 5 s, para que el
  health check de Render no golpee la base ni llene Sentry.
- `server.ts` termina el proceso con `NODE_ENV=production` si falta la auth.
- `verifyAccessToken` valida con `jose` contra el JWKS del proyecto (ES256/RS256)
  y deja de aceptar HS256. Se quita `SUPABASE_JWT_SECRET`. Sigue exigiendo `exp`
  (AID-019). Un JWKS inalcanzable responde 503, no 401.
- Frontend: script `npm test` (`node --test`) y paso en CI. CI de frontend en Node 22.
- `render.yaml`: health check en `/ready` y CORS de previews acotado al proyecto.

**Validación y corrección humana**
- **Pendiente:** revisión del equipo en el PR #9. Los tests unitarios pasan en local;
  los de integración corren en CI. Esta entrada no marca el cambio como aceptado.

---

## AID-021 · Preselección para revisar transferencias (IA-2)

**Fecha:** 2026-11-20 · **Responsable de revisión:** Joaquín (pendiente)

**Problema abordado.** Construir la fase determinística del doc 09 antes de integrar padrón, ledger y proveedor.

**Prompt / Herramienta.** Codex, implementar una pieza testeable de conciliación con revisión humana y salida manual.

**Salida de la IA.** Una función pura recibe un movimiento y una proyección de cuentas. Un alias confirmado del mismo club lleva a confirmación humana. Las coincidencias de palabras del nombre y monto exacto ordenan hasta cinco candidatos. Un empate en el corte o un alias ambiguo deriva a revisión manual. No hay persistencia, llamada a un modelo ni imputación de pagos.

**Validación y corrección humana.** Pendiente. Revisar con tesorería la prioridad de las señales y la normalización con movimientos reales. Quedan pendientes los adaptadores al padrón y ledger, job del proveedor, pantalla de confirmación y registro de alias. Las pruebas sintéticas no miden el criterio de aceptación del 80 %.

---

## AID-022 · Cobranza detrás de la auth real e Idempotency-Key con replay

**Fecha:** 2026-11-27 · **Responsable:** Joaquín

**Problema abordado**
Review del PR #10. Las rutas de cobranza leían `req.tenant`, que nadie setea; el middleware de `development` deja `req.auth` y `req.withTenant`, así que un usuario logueado recibía 401. Además, reintentar un pago con la misma `Idempotency-Key` respondía 409 en lugar del pago ya creado.

**Prompt / Herramienta**
Claude Code: resolver el conflicto de `backend/src/app.ts` con `development` y aplicar las dos correcciones de la review.

**Salida de la IA**
- `tenant-context.ts` pasa a ser un adaptador sobre el middleware de `auth` (`tenantGuard`): sin auth configurada responde 503, como `/session`. `currentUserId` resuelve `users.id` desde el `sub` del JWT dentro de `withTenant`, para las columnas de auditoría.
- `app.ts` toma la versión de `development` (readiness, logs, Sentry, `/session`) y monta los routers de cobranza con la misma auth. Queda un solo error handler: el 409 por índice único del PR más el reporte a Sentry de `development`.
- `recordManualPayment`, con la cuenta bloqueada, busca la clave antes de insertar. Misma clave y mismos datos: devuelve el pago y sus aplicaciones (200). Misma clave con otros datos: 409.
- El test HTTP usa un JWT firmado con clave local y la membresía real, en vez de simular `req.tenant`.

**Validación y corrección humana**
- Pendiente: revisión de LucaGio04 y del segundo revisor por el cambio de schema.

---

## AID-023 · Reversión íntegra de pagos manuales

**Fecha:** 2026-11-20 · **Responsable:** pendiente de revisión por el equipo

**Problema abordado**

Un pago manual cargado por error puede haber cubierto varias cuotas y dejado saldo a favor. La corrección debe poder reconstruirse y un reintento debe producir el mismo resultado.

**Prompt / Herramienta**

Codex recibió la instrucción de implementar la reversión íntegra de un pago manual inexistente y probar su aislamiento y auditoría.

**Salida de la IA**

Un asiento inmutable identifica al pago y compensa su importe completo y todas sus aplicaciones. Conserva el usuario del club, la fecha y el motivo. Los totales y los topes de aplicación consideran únicamente pagos vigentes. Al reabrirse deuda, el saldo de otros pagos se aplica por la regla FIFO existente. Una misma pareja pago/cargo puede recibir otra aplicación cuando queda saldo disponible por la reversión.

**Validación y corrección humana**

Pendiente. Las pruebas automatizadas en PostgreSQL 16 cubren la reversión concurrente, pagos aplicados a varios cargos, excedentes, redistribución de crédito, conservación de filas originales, aislamiento por club y rechazo de pagos de Mercado Pago.

---

## AID-024 · Consulta administrativa de cuenta corriente

**Fecha:** 2026-11-27 · **Responsable:** no registrado

**Problema abordado.** Tesorería necesita ver deuda, vencimientos, crédito y movimientos de una cuenta mientras sigue abierta la relación del padrón con las cuentas (D4).

**Prompt / Herramienta.** Claude Code y Codex: completar la pantalla de cobranza sobre el frontend y la API de `development` (auth del PR #9, endpoint `GET /api/v1/accounts/:accountId/statement` del PR #10).

**Salida de la IA.** Tras el ingreso en `/ingresar`, la pantalla consulta por UUID de cuenta. Cada consulta usa el token de la sesión y el club validado por `/session` (`Authorization` + `X-Organization-Id`). El cliente valida la forma de la respuesta del servidor y muestra los importes en centavos enteros, sin float. Los totales, cargos y pagos provienen del ledger. La pantalla no establece el vínculo de la cuenta con socios o familias.

**Validación y corrección humana.** Pendiente. Verificar con tesorería una cuenta con pagos parciales, una sin movimientos y el rechazo de acceso entre clubes.

---

## AID-028 · Cierre del MVP: padrón, cobro online, importador e interfaz

**Fecha:** 2026-12-24 · **Responsable:** pendiente de revisión por el equipo

**Problema abordado.** Faltaba casi todo el recorrido del doc 03: padrón, precios, emisión
desde el padrón, Mercado Pago, importador, conciliación, panel y todas las pantallas.

**Prompt / Herramienta.** Claude Code, con la instrucción de revisar el repositorio y sus ramas
y completar lo que faltara del plan.

**Salida de la IA.**
- Migración `20261224000000_mvp`: RLS forzada en todas las tablas nuevas, importes y asientos
  inmutables por trigger, y funciones `SECURITY DEFINER` acotadas para lo que ocurre antes de
  tener club (alta, link público, webhook, cola).
- Emisión con el precio vigente al vencimiento. Quien emite confirma el total que vio; si el
  padrón cambió en el medio, se rechaza.
- Webhook que solo encola: el pago se lee de la API de MP. Reconciliación cada tanto y a pedido.
- IA-1 devuelve un plan de lectura, nunca datos; IA-2 ordena hasta cinco candidatos. Con la IA
  apagada, sin presupuesto o con respuesta inválida sigue el flujo manual.
- Frontend completo. La página de pago se descarga sin Supabase ni Sentry.

**Correcciones durante la prueba en el navegador.**
- Al volver de MP el botón de pagar seguía visible antes de acreditarse: invitaba a pagar dos veces.
- Emitir un mes anterior al ingreso de los socios daba "0 cuotas" sin explicación.
- Con la base caída, el mensaje era "Auth no configurada".
- AID-021 descartaba a un candidato claro si había empate en el quinto lugar. Ahora descarta
  solo el grupo empatado.

**Validación y corrección humana.** Pendiente. Nadie del equipo lo revisó, y no se probó contra
Mercado Pago ni Claude reales. Para la defensa, cada módulo necesita que su dueño lo lea y lo
pueda explicar.

---

## AID-029 · El pipeline falla si no puede desplegar

**Fecha:** 2026-12-24 · **Responsable:** pendiente de revisión por el equipo

**Problema abordado.** Sin `MIGRATION_DATABASE_URL` el job avisaba y terminaba en verde. La API
publicada quedó en la versión del Checkpoint 1 y nadie lo notó.

**Prompt / Herramienta.** Claude Code, misma sesión que AID-028.

**Salida de la IA.** El job `deploy-api` termina en rojo si falta un secret. Se agregó un
Dockerfile, que CI construye, para no depender del runtime de un proveedor (doc 11).

**Reemplazada por AID-033:** el dueño descartó Render y el job `deploy-api` se quitó del workflow.
Queda el Dockerfile y su build en CI.

**Validación y corrección humana.** Pendiente.

---

## AID-030 · Rediseño de la interfaz

**Fecha:** 2026-12-24 · **Responsable:** pendiente de revisión por el equipo

**Problema abordado.** La interfaz funcionaba pero se veía básica: tablas que se cortaban en el
celular, formularios que empujaban la pantalla y un club nuevo sin un próximo paso claro.

**Prompt / Herramienta.** Claude Code, con la instrucción de mejorar solo la UI y la UX del frontend,
sin tocar la API ni las reglas de negocio.

**Salida de la IA.**
- Dirección visual basada en el talonario del club: cada cuota es un cupón y el color indica su
  estado. Tokens en `index.css` y estilos del panel aparte, para no cargar la página de pago.
- Tipografía Archivo recortada y servida por la app. Sin dependencias nuevas.
- Navegación lateral en escritorio e inferior en el celular. Inicio con pendientes concretos o, en un
  club nuevo, los pasos en orden.
- Registrar un pago muestra cómo queda la cuenta antes de confirmar, y el botón lleva el importe. Es una
  vista previa: el saldo sigue viniendo de la API.

**Correcciones durante la prueba en el navegador.**
- El panel no abría en Chrome reciente: `window.scrollTo` devuelve un valor y React lo tomaba como
  función de limpieza del efecto.
- Los filtros de socios pasaron a la dirección, así que cambiar de club ahora vuelve al inicio para no
  arrastrar una categoría del club anterior.

**Validación y corrección humana.** Pendiente.

---

## AID-031 · Confirmación de un pago parcial y dependencias

**Fecha:** 2026-12-24 · **Responsable:** pendiente de revisión por el equipo

**Problema abordado.** Quien pagaba solo algunas cuotas seguía viendo "Estamos confirmando tu pago"
después de acreditarse: la página pública solo conocía la deuda. Además, con una sesión inválida el
panel no ofrecía volver a ingresar, y `npm audit` marcaba avisos críticos en herramientas de test.

**Prompt / Herramienta.** Claude Code, con la instrucción de seguir con las correcciones.

**Salida de la IA.**
- La dirección de vuelta lleva el id del intento de pago y la API pública informa su estado, solo si
  es de la cuenta del link.
- Sentry y Vitest actualizados. Quedan cuatro avisos, todos de la herramienta de línea de comandos de
  Prisma 6: resolverlos exige pasar a Prisma 8, y se dejó para un cambio aparte.

**Validación y corrección humana.** Pendiente.

---

## AID-032 · Color propio por club

**Fecha:** 2026-12-24 · **Responsable:** pendiente de revisión por el equipo

**Problema abordado.** Toda la interfaz era verde. Para un club cuyo rival histórico es verde, eso
alcanza para rechazar el producto.

**Prompt / Herramienta.** Claude Code, con el pedido de que cada club elija su color en la configuración.

**Salida de la IA.**
- El club guarda un solo color. El frontend calcula el resto: texto oscuro o claro encima, tono de los
  links y fondos. Un test recorre 729 colores y exige contraste AA en los pares principales.
- Se elige al crear el club, no solo después, para que nadie vea primero el color equivocado.
- Los estados conservan verde, rosa y amarillo en todos los clubes: significan pagado, vencido y por hacer.
- La marca MiClub (ingreso y clubes sin color) pasó de verde a un gris neutro, por el mismo motivo.
- **Descartado:** oscurecer los colores claros para usar siempre texto blanco. Un amarillo oscurecido es
  marrón y deja de ser el color del club.

**Validación y corrección humana.** Pendiente.

---

## AID-025 · Roadmap a producción con hallazgos de las revisiones

**Fecha:** 2026-12-26 · **Responsable:** Joaquín Rodríguez

**Problema abordado.** Las revisiones de `development` (seguridad, UX, calidad, testing, asistente, producto) dejaron hallazgos dispersos. Hacía falta un camino ordenado de hoy a producción en nube, con hitos y decisiones que bloquean.

**Prompt / Herramienta.** Claude Code (Haiku 5.5) como orquestador. Pedido: un roadmap que una cada hallazgo con una fase, sin reescribir el doc 07.

**Salida de la IA.** `docs/15-roadmap-a-produccion.md` (PR #25): hitos H1 a H4, fases A a G, tabla hallazgo → fase, y cinco decisiones que bloquean. Las fechas son estimaciones.

**Validación y corrección humana.**
- **Aceptado:** la estructura por hitos y la separación entre demo en Azure y producción posterior, según la decisión de nube ya registrada.
- **Pendiente:** el monto de créditos de Azure y la elegibilidad de Claude en Foundry no están verificados; las cifras de costo son aproximadas.
- **Pendiente:** el balanceador de carga y el agente de arquitectura no se lanzaron; el roadmap es provisional en esas partes.

---

## AID-026 · Etiquetas de rol: el owner administra, no ADMIN = tesorero

**Fecha:** 2026-12-26 · **Responsable:** Joaquín Rodríguez

**Problema abordado.** El PR #19 mostraba OWNER como "Administrador" y ADMIN como "Tesorero". Eso fija un rol administrativo concreto, cuando el modelo acordado es que el owner del club asigna permisos a roles administrativos (tesorero, cobrador).

**Prompt / Herramienta.** Claude Code (Haiku 5.5) como orquestador. Una tarea acotada se delegó a un agente Sonnet (implementación) y después se revisa con otro agente Sonnet.

**Salida de la IA.** Propuesta de etiquetas neutrales: OWNER como "Administrador del club" y ADMIN como "Rol administrativo". Sin cambios de lógica de permisos. Un modelo granular de permisos queda como tarea aparte (Trello, Seguridad).

**Validación y corrección humana.**
- **Aceptado:** el criterio de producto (owner asigna permisos), tomado del dueño del proyecto.
- **Corregido:** la etiqueta "Tesorero" fijada por la UX del PR #19.
- **Pendiente:** el PR #24 todavía usa `requireRole(OWNER, ADMIN)`; el modelo granular queda pendiente.

---

## AID-027 · Design system mínimo del frontend

**Fecha:** 2026-12-26 · **Responsable:** Joaquín Rodríguez

**Problema abordado.** La interfaz funcionaba pero se veía genérica, sin identidad, y cada pantalla resolvía sus estilos por separado. Hacía falta un lenguaje visual propio y reutilizable sin tocar lógica de negocio ni llamadas a la API.

**Prompt / Herramienta.** Claude Code: un agente implementador (Opus 5.5) en un worktree aislado, a pedido de un orquestador. Pedido: tokens como variables CSS, componentes chicos (botón, campo, tarjeta, tabla, badge de estado, estado vacío, aviso de error), aplicarlos a ingreso, selección de club y cuenta corriente, accesibilidad AA y documentación en `docs/16-design-system.md`. Después, un agente revisor (Opus) pidió cambios.

**Salida de la IA.** Rama `feat/ux-design-system`: paleta "cancha de barrio" (azul de club `#1b3a6b`, franja amarilla `#e8b10a`, fondo `#edf0ea`, estados al día / en mora con color, marca y texto), tipografía display condensada del sistema, siete componentes en `shared/components`, resumen de cuenta corriente como marcador y cargos/pagos en tablas que se apilan en celular. Contrastes calculados con la fórmula de WCAG. Verificación con capturas en Chrome headless a 390 y 1280 px usando datos simulados que no se commitearon.

**Validación y corrección humana.**
- **Corregido (revisión de agente):** faltaban roles ARIA en la tabla apilada; el anillo de foco no se veía sobre la barra azul y se perdía en campos con error por especificidad; `Card` decía usar `aria-labelledby` y no lo hacía; el badge podía desbordar a 320 px; el doc 16 subestimaba los usos de la franja; faltaba la fuente condensada de Android. Todo aplicado en la misma rama.
- **Corregido (por el propio agente):** el borde de los campos tenía 1.6:1 y no cumplía WCAG 1.4.11; se agregó `--color-line-strong` (4.0:1).
- **Pendiente:** validación de una persona del equipo (esta sección la redactó la IA a partir de la revisión de agente; según la regla del log, no cuenta hasta que una persona la confirme). Sin probar con lector de pantalla real, en Safari/iOS ni contra el backend real.

---

## AID-033 · Integración del MVP y el rediseño con `development`

**Fecha:** 2026-12-26 · **Responsable:** pendiente de revisión por el equipo

**Problema abordado.** Los PR #17 (MVP) y #18 (rediseño) y `development` (Prisma 7, `requireRole`,
emisión en bloque, capas, ESLint, design system) avanzaron en paralelo y chocaban en unos 21 archivos.

**Prompt / Herramienta.** Claude Code. Pedido: merge de `development` sobre `feat/ui-redesign`
conservando toda la funcionalidad de #17/#18 y todas las correcciones de `development`.

**Salida de la IA.**
- Backend: Prisma 7 con adapter; `requireRole('OWNER','ADMIN')` en las rutas de dinero y
  configuración de #17 (por defecto en `tenantRoute`); reparto en bloque que respeta contraasientos y
  ajustes; timeout propio solo en emisión, confirmación de importación y seed.
- Migraciones sin editar. Las de #17/#18 se aplican después de las de `development` y los miembros se
  escriben por `app_add_member` (SECURITY DEFINER, solo OWNER), sin devolver `UPDATE ("role")`.
- Frontend: base #18; se descartó el segundo sistema visual (tokens y componentes de #30) y se reescribió
  el doc 16. Se rescataron las etiquetas de rol.
- Numeración: los AID-025 a 029 de #17/#18 pasan a AID-028 a 032.
- Por decisión del dueño (Render, y luego Supabase y Vercel, pasan a Azure en otros PR), se quitó del
  workflow el job que migraba la base y desplegaba la API.

**Validación y corrección humana.** Pendiente. La IA verificó con un Postgres 16 descartable
(migraciones en base vacía y sobre una con las de `development`, drift, integración).

---

## AID-034 · Se sacan Vercel y Render del proyecto

**Fecha:** 2026-12-26 · **Responsable:** pendiente de revisión por el equipo

**Problema abordado.** El dueño descartó Vercel, Render y Supabase (todo pasa a Azure, ADR 0001). El repo
seguía con su configuración y sus jobs de deploy.

**Prompt / Herramienta.** Claude Code. Pedido: borrar la configuración de Vercel y Render y actualizar la
documentación, sin reescribir historia y sin tocar el código de Supabase Auth.

**Salida de la IA.**
- Se borraron el job `deploy-frontend`, `infra/render.yaml`, `infra/verify-setup.sh` y `frontend/vercel.json`.
  El `vercel.json` solo tenía build de Vite y el rewrite SPA: nada que frene deploys automáticos de Git
  (el "Ignored Build Step" que se vio en el PR es un ajuste del panel de Vercel).
- Los orígenes CORS salen solo de configuración; el test usa dominios de ejemplo.
- Se actualizaron CLAUDE.md (D6), README, docs 05, 06 y 15, `infra/README.md` y `infra/environments.md`.
  El checkpoint 01, ONE-PAGER y las entradas viejas de este log quedan, con nota de "reemplazado por el ADR 0001".

**Validación y corrección humana.** Pendiente. Quedan por hacer desde los paneles: dar de baja los proyectos
y rotar tokens (la IA no toca servicios remotos), y borrar los secrets de Actions que ya no se usan.

## AID-035 · Login propio, cuenta del socio y entorno local con Docker

**Fecha:** 2026-12-26 · **Responsable:** Joaquín (revisión pendiente)

**Problema abordado**
Sacar Supabase del código vivo y poder correr todo en local, sin ningún servicio externo. Implementar lo propuesto en el
[ADR 0002](docs/architecture/adr/0002-autenticacion.md): identidad propia, invitaciones, cuenta del socio y un compose reproducible.

**Prompt / Herramienta**
Claude Code (agente implementador, modelo Sonnet 5.5), con el encargo del coordinador del proyecto: Better Auth en la API según el ADR y
el spike, límites de intentos por IP real y por cuenta, invitaciones de un solo uso, cuenta del socio aislada por club y vínculo en la
base, `docker compose` con seed, y recorrido en el navegador a 390 px.

**Salida de la IA**
- Better Auth 1.7.32 fijada, esquema `auth` aplicado con una migración versionada (`auth_identity`) y conexión `pg` propia del rol
  `miclub_auth` (por eso no está en `schema.prisma` y el control de drift sigue en verde). ES256 + JWKS, JWT de 5 minutos, registro abierto cerrado.
- **Más estricto que la opción A del ADR:** cada pedido comprueba que la sesión (`sid`) siga viva, así cerrar sesión o cambiar la contraseña
  corta el acceso al instante en lugar de esperar los 5 minutos del JWT.
- Límite de intentos en la base (`auth.hit_attempt`), por IP y por cuenta; la IP sale de `req.ip` según `TRUST_PROXY` y una cabecera interna,
  no del `X-Forwarded-For` del cliente. El token de recuperación viaja en el fragmento del link y en el body del POST, nunca en una URL de la API.
- Invitaciones con token de 256 bits, hasheado (SHA-256), un solo uso, 7 días; aceptar es una función `SECURITY DEFINER`. El vínculo cuenta ↔ persona
  nace solo de aceptar una invitación. Rol `miclub_member` de solo lectura con políticas por club **y** vínculo, y columnas sensibles ocultas por permisos.
- Transporte de mail `outbox` (solo desarrollo; la API se niega a arrancar en producción con él, con el secreto de desarrollo o con `PAYMENTS_PROVIDER=fake`).
- Compose: Postgres 16 en UTC, dueño de tablas sin `BYPASSRLS`, roles de runtime e identidad, seed idempotente que se niega a correr en producción.
- Además, los cinco arreglos pedidos por el coordinador (UTC, una sola lista de clubes, función de baja de miembro, borrar validadores muertos, sin «Reintentar» en link inválido).

**Validación y corrección humana**
- **Aceptado:** pendiente de revisión humana del PR. Verificado por la IA con tests de integración sobre Postgres real y un recorrido en navegador.
- **Corregido durante el desarrollo (detectado por las pruebas):** ambigüedad de columnas en las funciones plpgsql de invitación
  (`#variable_conflict`); el orden de inicialización de la identidad en `server.ts` (lo detectó el compose, no los tests unitarios);
  el seed de la familia de la demo, que quedaba «al día» y no mostraba deuda.
- **Descartado:** verificar el JWT contra el JWKS por HTTP a la propia API (se usan las claves locales); guardar el vínculo del socio en el JWT
  (se resuelve en la base en cada pedido, para que revocarlo corte el acceso); simular la aprobación del pago en el cobro falso (no se registra ningún pago).
- **Pendiente humano:** el ADR 0002 sigue «Propuesto»; pasarlo a Aceptado es del dueño. Un transporte de mail real y el alta de un club nuevo sin invitación
  quedan fuera de este PR. Quedan por hacer desde los paneles la baja de Supabase/Render/Vercel y la rotación de claves (la IA no toca servicios remotos).

---

## AID-039 · Endurecimiento de la autenticación (revisión de seguridad)

**Fecha:** 2026-12-26 · **Responsable:** Joaquín (revisión pendiente)

**Problema abordado**
Siete puntos de una revisión de seguridad de la identidad propia (AID-035): el límite de intentos permitía bloquear a un tercero a propósito, el JWT vivía
en `localStorage`, faltaban CSP y encabezados, el rol del socio leía columnas internas de `payments`, el outbox de mails se activaba por falta de
configuración, los contadores de intentos nunca se limpiaban y no estaba escrito cómo rotar el secreto.

**Prompt / Herramienta**
Claude Code (agente implementador, modelo Sonnet 5.5), con el encargo del coordinador: un commit por punto y, en cada uno, un test que falle antes y pase después.

**Salida de la IA**
- **Intentos:** se cuentan solo las fallas; el tope estricto es por cuenta + IP (10 en 10 min) y por IP, de modo que quien tipea mal el mail de otra persona se
  bloquea a sí mismo y nada más. El tope por cuenta (alto, 100/h) demora en vez de bloquear; la respuesta no distingue cuentas que existen. Un ingreso correcto no suma.
  La cuenta de costo del ataque distribuido y su límite honesto (una contraseña común sigue siendo débil) quedan en el README del módulo.
- **Sesión:** cookie HttpOnly + SameSite=Lax (Secure fuera de development/test), JWT solo en memoria; web y API comparten origen por el proxy `/api` (nginx y Vite).
  CSRF: todo pedido que cambia estado exige un `Origin` de confianza (sin `Origin` solo pasa si el navegador no declara `Sec-Fetch-Site: cross-site`).
- **CSP y encabezados** en nginx (sin `unsafe-inline` en scripts, `frame-ancestors 'none'`, `base-uri 'none'`, nosniff, Referrer-Policy); el host de Sentry sale del DSN.
  Qué repetir en Azure queda en `infra/README.md`.
- **Base:** migración con permisos por columna: el socio ya no lee `notes`, `recorded_by_user_id` ni `request_id` de `payments`; su estado de cuenta pide columnas con `select`.
- **Mails y entorno:** el outbox solo con `MAIL_TRANSPORT=outbox` explícito; sin transporte no se guarda ningún link y las invitaciones dan 503. Un `NODE_ENV` ausente
  o mal escrito se trata como producción en todo lo que sea de seguridad.
- **Revisión (cola y NAT):** el turno por cuenta pasó de memoria a la base (`auth.take_turn`): con la cola llena el que no ingresó bien antes recibe 429 en vez de esperar todos `maxWaitMs` juntos; el tope por IP no cuenta a quien ya ingresó bien desde esa IP o dispositivo (`auth.trusted_login`, solo hashes). Costo del rociado: ≈4 veces más intentos por IP (README de auth).
- **Mantenimiento:** limpieza periódica de `auth.attempt_counter`; tests del 401/503 de `/me/organizations`; receta de rotación de `BETTER_AUTH_SECRET` con `BETTER_AUTH_SECRETS`, probada.

**Validación y corrección humana**
- **Aceptado:** pendiente de revisión humana del PR. Verificado por la IA con tests de integración sobre Postgres real, tests unitarios y un recorrido en navegador a 390 px.
- **Corregido durante el desarrollo (detectado por las pruebas):** el límite propio de Better Auth (3 intentos cada 10 s) pisaba al nuestro; los intentos bloqueados
  inflaban el contador por cuenta; el `.envsh` de nginx necesitaba permiso de ejecución y fin de línea LF.
- **Descartado:** bloquear la cuenta tras N fallas (permite el bloqueo a terceros); guardar el JWT en `sessionStorage` (sigue legible por JavaScript).
- **Pendiente humano:** repetir CSP, TRUST_PROXY y la rotación del secreto en Azure; revisar que el dominio final comparta origen entre web y API; elegir un transporte de mail real.
  Las sesiones abiertas se cierran al rotar el secreto. El socio sigue leyendo otras columnas de `payment_reversals` (p. ej. el autor de una reversa): queda fuera de este PR.

## AID-042 · Revisión de seguridad independiente del PR #37

**Fecha:** 2026-12-26 · **Responsable:** Joaquín (revisión hecha por un asistente de IA distinto del que escribió el PR)

**Problema abordado**
Comprobar contra el compose real (proyecto y puertos propios) los límites de intentos, el origen de los pedidos, la CSP, los permisos por columna y la configuración del PR #37.

**Prompt / Herramienta**
Claude Code como revisor, sin haber escrito el código. Pruebas con curl, SQL como `miclub_member`, Playwright a 390 px y la suite de integración.

**Salida de la IA**
Tres arreglos chicos con prueba: IPv6 contado por /64, permisos por columna en `charge_adjustments`, `billing_periods` y `person_user_links`, y renovación de la sesión ante un 401 (cierre de sesión en otra pestaña).

**Validación y corrección humana**
- **Aceptado:** pendiente de revisión humana del PR.
- **Pendiente humano:** `charges.created_by_user_id` y `payment_reversals.user_id` siguen legibles para el socio (requieren cambiar `finance`). El tope por cuenta demora, pero no frena la fuerza bruta en paralelo desde muchas IP.

---


---

## AID-036 · Proveedor de IA intercambiable (DeepSeek / Claude) y evaluación comparativa

**Fecha:** 2026-12-26 · **Responsable:** pendiente de revisión por el equipo

**Problema abordado.** El dueño quiere probar primero un modelo barato (DeepSeek) y pasar a Claude solo si
rinde mal (ADR 0001, R7). El módulo `ai` solo hablaba con Claude y no había forma de medir el acierto ni el costo.

**Prompt / Herramienta.** Claude Code. Pedido: interfaz mínima con dos implementaciones elegibles por
entorno, robustez igual para las dos, datos mínimos, y un conjunto de casos inventados con un comando que
compare reglas, DeepSeek y Claude. Sin llamar a ninguna API paga y sin inventar resultados.

**Salida de la IA.**
- `provider.ts` pasa a `complete(pedido) → texto y tokens`; el reintento con la salida inválida, la validación
  del esquema, el costo y el presupuesto salen de las implementaciones y quedan en un solo lugar (`generate.ts`,
  `ai.service.ts`), para que la comparación sea justa.
- Nombres de modelo, JSON, errores y precios tomados de la documentación oficial (URLs en el doc 09 y en
  `pricing.ts`), no de memoria. `ai_calls` suma proveedor, costo en millonésimas de dólar (entero) e intentos.
- DeepSeek queda apagado con `NODE_ENV=production` salvo `AI_ALLOW_DEEPSEEK_IN_PRODUCTION=true`.
- 12 planillas y 60 transferencias inventadas (`eval/dataset`), con ambiguos y con instrucciones maliciosas.
- Se extrajo `suggestFor` de `transfers.service.ts` para evaluar la conciliación con el mismo código de producción.

**Validación y corrección humana.** Pendiente: nadie corrió la evaluación con claves, así que **no hay números
de DeepSeek ni de Claude**; solo el piso de las reglas. Puntos a revisar:
- Los datos de la evaluación los escribió la IA: la "respuesta correcta" de los casos ambiguos es criterio
  suyo y conviene que la revise una persona del club antes de decidir con esos números.
- La defensa contra instrucciones en la descripción (`looksLikeInstruction`) es tosca a propósito; la defensa
  de fondo es validar la salida, elegir solo entre candidatas y exigir confirmación humana.
- Según las tablas oficiales, `claude-haiku-5-5` cuesta menos que `deepseek-flash`: vale incluirlo en la corrida.
- Los apellidos y nombres de la planilla viajan al proveedor (solo se ofuscan números y mails). Con DeepSeek,
  únicamente datos inventados; usarlo con datos reales requiere antes la revisión legal (ADR 0001, R3 y R6).
- La respuesta de `transfer-ranking` ya no se guarda como caché: puede nombrar a un socio.

## AID-037 · Disciplinas, categorías por liga, precios y descuentos

**Fecha:** 2026-12-26 · **Responsable:** Joaquín (dueño del producto); implementación asistida por IA

**Problema abordado**
El club cobra por disciplina, la categoría deportiva cambia por liga y por año, y hay descuentos (multidisciplina, hermano, becas).
Hacía falta un modelo que derive la categoría, emita un cargo por inscripción sin duplicar y registre los descuentos sin tocar el precio base.

**Prompt / Herramienta**
Claude Code (agente implementador) con el encargo del doc 02 y las reglas de CLAUDE.md: modelo, emisión idempotente, descuentos, consulta de deudores, seed de 1.800 socios y tests contra Postgres 16 real.

**Salida de la IA**
Migración aditiva con 8 tablas (RLS y política del socio), triggers de inmutabilidad de equivalencias confirmadas y de fecha de nacimiento obligatoria, índices únicos parciales de cargos,
servicios de sports/pricing/emisión/deudores, funciones puras de categorías y descuentos con tests, rutas, seed reproducible y script de medición.

**Validación y corrección humana**
- **Aceptado:** las decisiones del doc 02 tal cual; las de implementación que el doc no definía (listadas en el doc 02 y en el PR) como valores por defecto configurables.
- **Corregido:** pendiente de revisión humana del PR (la IA eligió modo de emisión, redondeo, no prorrateo y precio cero = sin cargo; el dueño debe confirmarlos).
- **Descartado:** un campo de categoría en el socio o la inscripción (se deriva); prorratear altas y bajas; que el descuento cambie el monto del cargo.

---

## AID-038 · Revisión del PR #36 (disciplinas): doble cobro, rendimiento sin estadísticas y nota de beca

**Fecha:** 2026-12-26 · **Responsable:** revisión del PR #36 (asistida por IA)

**Problema abordado**
Revisar `feat/disciplinas` contra Postgres 16 real: plata (emisión, descuentos, pagos), cambio de modo, categorías, aislamiento y volumen.

**Prompt / Herramienta**
Claude Code como revisor, sin haber escrito el código. Casos adversariales en `disciplines.review.integration.test.ts`; mediciones con `npm run measure:large` con y sin estadísticas.

**Salida de la IA**
(1) Baja y re-alta de la misma disciplina en el mismo mes cobraba dos veces: ahora una cuota por socio, disciplina y mes. (2) Con las tablas sin estadísticas (después de importar, emitir o sembrar) el resumen tardaba 12 s con 1.800 socios y más de un minuto con 5.000: resumen armado en memoria desde dos consultas simples y consultas sin loops anidados (`SET LOCAL` dentro de la consulta), más `app_analyze_after_bulk()` (SECURITY DEFINER, lista fija de tablas) tras cargas masivas. (3) El socio veía la nota interna de una beca en su cuenta corriente: ahora ve solo "Beca total" o "Beca parcial (X %)".

**Validación y corrección humana**
- **Aceptado:** pendiente de revisión humana del PR.
- **Corregido:** los tres puntos de arriba, cada uno con un test que falla sin el arreglo.
- **Descartado:** subconsultas correlacionadas por cargo (robustas pero 10 veces más lentas con estadísticas al día: 670 ms con 5.000 socios) y un `ANALYZE` directo con el rol de runtime (no es dueño de las tablas).

---

## AID-040 · Permisos por persona asignados por el dueño del club

**Fecha:** 2026-12-26 · **Responsable:** implementación asistida por IA, a revisar por una persona del equipo

**Problema abordado**
Hasta ahora había dos roles (`OWNER`, `ADMIN`) y todo administrativo podía cobrar, anular, emitir y tocar precios. El dueño decidió: cada persona entra con su cuenta, el dueño le asigna permisos, quien carga un pago puede anularlo si tiene el permiso, becas y descuentos los aplica un administrativo con permiso sin segunda aprobación, todo cambio de permisos queda auditado y no hay alcance por disciplina en esta fase.

**Prompt / Herramienta**
Claude Code (Sonnet 5.5) como implementador, con el pedido del dueño en el prompt: catálogo corto, tabla con RLS y auditoría, asignación solo por función de la base, plantillas editables, ruta sin permiso declarado = falla al arrancar, cambio inmediato, 403 que dice qué permiso falta, pantalla del dueño, seed con tesorero y cobrador, y tests de matriz, escalada y aislamiento.

**Salida de la IA**
Catálogo de 12 permisos en código y en la base; tabla `membership_permissions` (baja lógica, índice único parcial, RLS forzada, el rol de runtime solo lee); función `app_set_member_permissions` (SECURITY DEFINER; rechaza auto-asignación, tocar al dueño y permisos desconocidos; audita antes y después); lectura de permisos en cada pedido (`app_member_permissions`); cada ruta declara su acceso y `createApp` falla si falta alguna; invitaciones con permisos; triggers de dinero; pantalla del dueño y pantallas que ocultan o explican; migración aditiva con backfill (todo administrativo existente conserva lo que hacía, salvo configuración del club).

**Validación y corrección humana**
- **Aceptado:** el modelo «el dueño tiene todo sin filas, el administrativo solo lo asignado» y la lectura en cada pedido (más simple y más seguro que meter permisos en el token).
- **Corregido:** un administrativo nuevo arranca con cero permisos (los tests existentes que daban por hecho lo contrario se corrigieron para que el dueño los asigne) y un test recorre la matriz completa ruta por permiso. Dos tests propios fallaban por el orden de los triggers existentes y por un literal bytea; se arreglaron en el test, no en el código.
- **Descartado:** (1) permisos dentro del token (el cambio no sería inmediato); (2) fusionar los 13 permisos pedidos tal cual: «importar padrón» se unió con «editar padrón», porque nadie importa sin poder editar; (3) vender los triggers de dinero como defensa fuerte: el rol de runtime puede falsear el usuario, así que solo atajan errores de la API y está dicho en la migración y en el doc 02.

---

## AID-041 · Libreta anual, deudores por familia, avisos y promesas, e inicio del club

**Fecha:** 2026-12-26 · **Responsable:** Joaquín (asistido por IA)

**Problema abordado**
Faltaba la API de la cobranza diaria del tesorero: qué debe cada socio mes por mes, qué familias llamar primero, a quién ya se avisó y quién prometió pagar, y un inicio que diga por dónde empezar. Más cuatro correcciones de la revisión del PR #36 y los permisos por columna que le quedaron pendientes a `miclub_member`.

**Prompt / Herramienta**
Claude Code (Sonnet 5.5) en un worktree propio, con el prototipo B2 y las reglas del CLAUDE.md como especificación.

**Salida de la IA**
Libreta (12 casilleros por cuota, estado derivado del ledger), deudores agrupados por cuenta con cursor estable, avisos y promesas append-only (trigger + RLS + auditoría; el estado de la promesa se deriva de los pagos), inicio del club en una llamada, orden fijo de imputación de pagos, modo de emisión "pegajoso" por período, avisos al confirmar una temporada y copia de excepciones. Migraciones aditivas: tablas nuevas y `REVOKE`/`GRANT` por columna sobre `charges` y `payment_reversals`.

**Validación y corrección humana**
- **Aceptado:** las reglas escritas (AVISADA = último aviso posterior al último vencimiento adeudado; promesa cumplida con pagos desde el día de la promesa, hora de Argentina; atípica = al menos 5 inscriptos, 150 % del atraso del club y 10 puntos de diferencia).
- **Corregido:** con `enable_nestloop = off` un `LATERAL` disparaba el JIT de Postgres (~700 ms por consulta de 25 ms): se apaga también `jit` dentro de `withHashJoins`. El inicio hacía dos pasadas por el ledger y ahora hace una. La libreta sin estadísticas tardaba 500 ms con 1.800 socios: ahora corre sin loops anidados.
- **Descartado:** guardar el estado de la promesa o de "avisado" (viola la regla 5), y copiar excepciones duplicando la inscripción (una inscripción tiene una sola excepción: se re-apunta y queda auditado).

---

## AID-043 · Revisión del PR #39 (libreta, deudores e inicio): arreglos

**Fecha:** 2026-12-27 · **Responsable:** revisión independiente del PR #39 (asistida por IA)

**Problema abordado**
La revisión y el cierre del PR encontraron: (1) una familia que solo debía un cargo suelto no aparecía en deudores; (2) quién pagaba completo entre hermanos dependía del id; (3) el total de la libreta no coincidía con la cuenta corriente; (4) copiar excepciones re-apuntaba la única excepción de la inscripción y cambiaba la temporada vieja; (5) un pago anterior a la promesa, del mismo día, la daba por cumplida; (6) `RESET jit` no era local a la transacción; (7) `miclub_member` leía por SQL el motivo de la excepción y usuarios del club.

**Prompt / Herramienta**
Claude Code (Sonnet), un agente revisor y el agente autor cerrando los puntos.

**Salida de la IA**
(1) y (2) con test (commits del revisor). (3) Renglón «De la cuenta», saldo de otros años y `totals`. (4) Tabla aditiva `enrollment_season_exceptions` con RLS: copiar agrega, no re-apunta. (5) Con hora conocida cuenta el pago posterior a la promesa; con solo la fecha (transferencia o carga manual con fecha pasada, a las 12:00 de Argentina), el del mismo día cuenta. Además: quitar una excepción no toca temporadas anteriores, y el teléfono en el historial de avisos sigue el mismo permiso que en deudores. (6) Ajustes locales a la transacción, que restauran el valor anterior. (7) Permisos por columna en `enrollments` y `category_equivalences`. Además, permisos por ruta (#38) y teléfono solo con «Avisar deudores» o «Ver padrón».

**Validación y corrección humana**
- **Aceptado:** pendiente de revisión humana del PR.
- **Corregido:** los puntos de arriba, con tests.
- **Descartado:** comparar siempre por día (deja pasar el pago anterior con hora conocida) y comparar siempre por hora (una transferencia del mismo día, imputada al mediodía, figuraba incumplida). Límite aceptado: sin hora, un pago del mismo día cuenta aunque haya sido antes de prometer.

---

## AID-045 · La libreta como interfaz de MiClub (pasos 1 a 4 y parte del 5)

**Fecha:** 2026-12-27 · **Responsable:** Joaquín (dirección elegida por el dueño del proyecto)

**Problema abordado**
La interfaz era un panel genérico: no mostraba qué meses debe cada socio, no escalaba a un club de 1.500 personas y el socio no tenía recibos ni carnet.

**Prompt / Herramienta**
Claude Code (Opus). Primero tres direcciones prototipadas; elegida la B2 («La libreta»), la instrucción fue implementarla sobre datos reales, celular primero, sin métricas en fila ni tarjetas apiladas, y mostrando cada acción solo a quien tiene permiso.

**Salida de la IA**
Base visual nueva con uno o dos colores por club, inicio del club, deudores por familia con filtros y selección, ficha con libreta, avisos de a uno, promesas, y para el socio inicio, pago, recibos y carnet con QR. En el backend: segundo color del club, código opaco del carnet, total por integrante en la libreta y un seed de 1.800 socios.

**Validación y corrección humana**
- **Aceptado:** la dirección B2, elegida por el dueño. La implementación está pendiente de su revisión en el PR.
- **Corregido:** al probar en el navegador aparecieron dos filtros seguidos que se pisaban, el sello animado que ensanchaba la página y un cierre de sesión que se daba por hecho antes de que respondiera el servidor (con una navegación enseguida, la cookie seguía viva). Cada uno quedó con su recorrido e2e.
- **Descartado:** sumar la deuda en el navegador (la calcula la API), marcar la deuda en rojo (hay clubes rojos) y poner datos del socio en el QR.

**Ampliación (paso 4 y verificación del carnet)**
- **Salida:** pantallas de disciplinas, categorías por edad, precios, descuentos y becas; actividad en castellano y por tramos; `GET /cards/:code` y su pantalla `/c/<código>`.
- **Decidido por el dueño:** el carnet lo verifica cualquiera del equipo, sin permiso puntual (`staff`), y solo muestra nombre, tipo de socio y si está al día.
- **Corregido:** la primera versión respondía 500 a quien no es del equipo y 404 a un código inexistente, así que se distinguían; lo detectó el test de integración. Ahora los dos casos salen por el mismo manejador.
- **En revisión:** el dueño vio la app y pidió reorganizar la información, porque lo visual tapa los datos. El resto del paso 5 queda frenado hasta tener esa dirección.

---

## AID-046 · La información primero: organización nueva de la interfaz

**Fecha:** 2026-12-27 · **Responsable:** Joaquín Rodríguez

**Problema abordado**
El dueño vio la libreta funcionando (AID-045) y sintió que los elementos visuales tapaban los datos: casilleros, sellos,
bloques negros y cabeceras de color ocupaban el lugar de los números.

**Prompt / Herramienta**
Claude Code. Un agente armó una maqueta de Inicio, Deudores y Ficha centrada en la información; el dueño la aprobó
(`docs/design/direcciones/informacion/`) y otro agente la llevó a la aplicación.

**Salida de la IA**
Menú lateral de texto (en el celular Inicio, Deudores, Socios y Más), tablas con el nombre primero y los números a la
derecha, pestañas por meses que debe con totales que calcula la API, ficha a página completa con una sola tabla de la
familia y, en el celular, la lista «Qué debe». El color del club queda en el ítem activo, los links y el botón principal.

**Validación y corrección humana**
- **Aceptado:** la maqueta completa y la regla de mostrar cada dato una sola vez.
- **Corregido por el dueño:** Inicio lleva dos números con nombres distintos, lo cobrado de la cuota del mes y la plata que entró en el mes; pagar desde la app es la acción principal del socio, y el pago en el club o por transferencia tiene que ser igual de cómodo; el DNI se muestra en Socios.
- **Corregido sobre la maqueta:** el total de deudores estaba arriba y en la pestaña «Todas», quedó en la pestaña; quien solo debe un cargo sin mes no entraba en ninguna pestaña, y ahora aparece en «Otros cargos» para que la suma cierre.
- **Descartado:** los diez casilleros de avance, los sellos, la miniatura de meses en la lista y la ficha al lado de la lista.
- **Falta:** ajustar una por una las pantallas que solo heredaron los estilos nuevos.

**Ampliación (pago del socio y carnet)**
- **Salida:** pago desde la app con el medio que conectó el club (AID-053), resultado acreditado, pendiente o rechazado, y recibo; pantalla «Medio de cobro»; datos para transferir por club (`transfer_details`); carnet por socio con su categoría deportiva.
- **Regla:** «acreditado» lo dice solo la API, cuando el pago está en el ledger. Rechazado y pendiente salen de la dirección con la que vuelve el medio de cobro y no cambian nada.
- **Datos para transferir:** los cambia solo el dueño porque definen a dónde va la plata; se valida el dígito verificador del CBU o CVU y cada cambio queda auditado con el valor anterior y el nuevo.
- **Decidido por el dueño:** «al día» se mira por socio y no por familia; el carnet con deuda vale y avisa, salvo que el club elija lo contrario.
- **Deuda de la cuenta que no es de una persona:** cuenta para quien figura como titular (el vínculo «Es el titular» de su acceso) y, si no hay, para el adulto de más edad. Un menor nunca carga con ella, aunque figure como titular, porque es la opción que viene elegida al invitar. Si no se puede saber, no marca a nadie y quien verifica el carnet lee «La familia tiene un cargo sin pagar».
- **Corregido al probar:** abrir una ficha apenas se terminaba de escribir en el buscador devolvía a la lista.

**Ampliación (gestión del club en tablas)**
- **Salida:** Cuotas, Transferencias, Disciplinas, Tipos de socio, Descuentos y becas, Equipo, Actividad e Importar en tablas; en el celular cada fila se reacomoda. `GET /billing-periods` suma emitido, cobrado y falta por mes desde el ledger.
- **«Emitir las que faltan» solo si faltan:** se calcula con el mismo plan que usa la emisión, para los últimos 12 meses emitidos, en un pedido aparte (`GET /billing-periods/incomplete`) porque recorre el padrón mes por mes.
- **Descartado:** los pasos numerados y el ícono del importador, y las transferencias en bloques con todas las opciones abiertas: ahora se elige de a una.
- **Corregido al probar:** las cuentas sugeridas para una transferencia no se distinguían entre familias con el mismo apellido, y sin sugerencia no se podía identificar a mano.

**Ampliación (cobros abiertos y conexión perdida)**
- **Salida:** desconectar con cobros abiertos dice cuántos hay y pide confirmar; el paso (`useOpenCheckouts`) sirve para cualquier pedido que la API frene por lo mismo. Si el medio de cobro rechaza el acceso, el dueño lo ve en Pendientes y en «Medio de cobro», con los avisos en espera. Un cobro vencido ofrece empezar de nuevo.
- **Corregido al probar:** «Volver sin pagar» dejaba al socio en una pantalla vacía.

**Ampliación (un solo número por mes, ingreso y ayuda)**
- **Decidido:** «la cuota del mes» son las cuotas del período, venzan cuando venzan, en Inicio y en Cuotas. Los cargos sueltos del mes figuran aparte. Un test compara las dos pantallas con los mismos datos.
- **Salida:** ingreso e invitación con el nombre del club, contraseña que se puede mostrar y qué hacer si el link no sirve; guías cortas de cobrar, avisar, importar e identificar transferencias, y cómo pagar para el socio. Sin chat ni IA. docs/16 reescrito.

**Ampliación (reglas de cobro de AID-054 en pantalla)**
- **Decidido:** el recargo va siempre en su renglón, con su nombre, y no cuenta como otro mes que se debe. Un mes con la cuota paga y el recargo sin pagar no se muestra solo con un tilde. Activarlo muestra un ejemplo con la cuota más común del club y aclara que no es para atrás.
- **Corregido al integrar:** el Inicio de #42 contaba por vencimiento; quedó por período, como Cuotas. La miniatura de deudores tomaba el recargo de un integrante como un cargo de la cuenta.
- **Validación:** el e2e activa el recargo, corre el trabajo real que lo aplica y lo mira del lado del socio; para no esperar días, retrasa en la base la fecha de emisión de una sola familia de ejemplo.

**Ampliación (correcciones de la revisión final del PR #40)**
- **Recibo al volver de pagar:** se elegía el pago más reciente que compartía una cuota, y con una devolución de por medio mostraba el recibo de otro pago. Ahora sale del vínculo guardado entre el pago y el intento (#46): cada intento muestra el suyo, y si se devolvió lo dice. Los pagos anteriores a ese vínculo informan el estado sin recibo.
- **Cuentas homónimas:** al identificar una transferencia se ven el teléfono y los últimos tres números del DNI cuando el nombre se repite en el club. La API los manda solo a quien puede ver el padrón, y nunca el DNI completo en esa pantalla.
- **Meses incompletos:** la decisión de a quién le falta una cuota pasó a funciones puras (`fresh-fees.ts`) que comparten la emisión y la consulta, y la consulta lee el padrón una sola vez. Con 2.027 cuentas y 10 meses, 471 ms contra 2.064 ms de calcular mes por mes en la misma base (`MEASURE_MONTHS=10 npm run measure:large -- 3850`, que además compara los dos resultados).
- **Errores de validación:** nombran el campo en castellano y ningún nombre interno llega a la pantalla.
- **Letra al 200 %:** nada se corta a 360 y 390 px.
- **Aviso de la demo:** va en el flujo, pegado arriba, y publica su alto en `--franja`. Con alto fijo y en un solo renglón se cortaba al agrandar la letra.

**Ampliación (avisos de cobro y cuentas anteriores)**
- **Decidido:** los avisos van en «Medio de cobro», por cuenta y por motivo, con qué pasó y qué hacer. Por defecto se cierra uno; cerrar todos los de una cuenta es una acción aparte que enumera lo que incluye.
- **Decidido:** sin dato del medio de cobro se dice que no se sabe si fue un pago o una devolución. Una devolución parcial no ofrece «Registrar devolución», porque la registraría entera.
- **Descartado:** ofrecer «No recibir más avisos» con la cuenta todavía conectada: la API la ignora en ese caso.
- **Validación:** el e2e registra una devolución, prueba el freno por coincidencia, cierra un aviso y después los de la cuenta, y quita una cuenta anterior. Los avisos se cargan en la base: el pago simulado no los genera.
**Ampliación (DNI obligatorio y adelantos, AID-055 y AID-059, en pantalla)**

- **Salida:** adelantar cuotas desde la app, el link público, la caja y las transferencias; pagos y recargos para revisar;
  lista de DNI faltantes y repetidos; corrección del DNI en la fila antes de importar; regla del precio congelado.
- **Decisión:** los meses van plegados después de la deuda, para no distraer a quien solo paga. En efectivo no se acepta de
  más; una transferencia ya entró, así que lo que sobra se adelanta o queda para revisar. El 409 de importar no reenvía nada.
- **Descartado:** mostrar los meses abiertos o como casilleros, y guardar en silencio el sobrante.
- **Verificación:** pruebas de `advances.ts`, `rules.ts` y `libreta.ts`, y un e2e que importa con un DNI faltante, adelanta
  por el link y por la caja, sube el precio, emite y comprueba que nadie paga la diferencia.

---

## AID-047 · Pendientes de seguridad de la base: rol dueño, pools, presupuesto de IA y emisión

**Fecha:** 2026-12-27 · **Responsable:** pendiente de revisión por el equipo

**Problema abordado**
En Azure el rol que migra no es superusuario: 24 tablas con `FORCE ROW LEVEL SECURITY` no tenían lectura para él, así que un
backup lógico salía con esas tablas vacías y una migración de datos no encontraba filas. Los pools de conexiones no tenían
límite pensado para una base chica ni espera máxima. El presupuesto de IA por club se miraba antes de llamar, sin reservar:
varios trabajos a la vez lo pasaban.

**Prompt / Herramienta**
Claude Code (Claude Sonnet 5.6): lista de pendientes de seguridad con la consigna de verificar cada punto contra el código,
con tests que fallen antes y pasen después.

**Salida de la IA**
(1) Política `FOR SELECT` para el dueño en esas tablas; sin escritura: una migración de datos que la necesite crea y borra su
propia política. Test que aplica las migraciones en una base descartable con un dueño sin `SUPERUSER` ni `BYPASSRLS`.
El backup del dueño se hace con `pg_dump --enable-row-security`; como objetivo de copias quedó perder hasta un día en la demo
y hasta una hora con clubes reales (lo segundo necesita recuperación a un punto en el tiempo del servicio, no un dump diario).
(2) Pools por réplica de 8 (runtime), 3 (socios, ahora con pool propio) y 4 (identidad), con esperas explícitas, por entorno.
(3) Tabla `ai_reservations`: con un lock por club se reserva el máximo que puede gastar la llamada y al terminar se registra lo
real y se libera. (4) Emisión medida con 300, 1.500 y 5.000 cuentas (doc 12): peor caso 12 s; no se optimizó.
(5) `shared/http` sigue dependiendo de `auth` y `memberships`: moverlo toca unos 17 archivos que el PR #40 también modifica.

**Validación y corrección humana**
- **Aceptado:** pendiente de revisión humana del PR.
- **Corregido:** la suite de integración completa se corrió además con pools de 1 conexión para descartar que un pedido pida
  una segunda conexión mientras retiene la primera.
- **Descartado:** `FOR ALL` para el dueño (escritura que no usa); quitar `FORCE` (dejaba al dueño sin ninguna política); contar
  una reserva vencida como gastada (una caída del proceso castigaría al club todo el mes).

---

## AID-048 · Segundo factor opcional (TOTP) con Better Auth

**Fecha:** 2026-12-27 · **Responsable:** pendiente de revisión por el equipo

**Problema abordado**
Una contraseña robada alcanzaba para entrar a la administración de un club. El dueño del proyecto decidió que el segundo
factor sea **siempre opcional**, también para los OWNER.

**Prompt / Herramienta**
Claude Code (Claude Sonnet 5.6): solo backend y API, sobre la identidad existente.

**Salida de la IA**
Plugin `twoFactor` (TOTP y códigos de recuperación cifrados), sin códigos por mail ni SMS. La IP y el dispositivo se anotan
como conocidos recién con el segundo paso hecho; activar o desactivar cierra las demás sesiones; cambiar o recuperar la
contraseña olvida los dispositivos de confianza; límite por IP además de los de la librería (5 por desafío, 10 por cuenta).
`npm run auth:reencrypt` para que la rotación del secreto no deje sin ingreso a quien tiene 2FA. Endpoints documentados en
el README de `auth`.

**Validación y corrección humana**
- **Aceptado:** pendiente de revisión humana del PR.
- **Corregido (por los tests):** una primera versión vaciaba todo `token` de las respuestas y rompía `/token` (el JWT).
  De paso, `/change-password` devolvía el token de sesión en el body: ya no.
- **Descartado:** exigirlo por configuración a los OWNER (decisión del dueño). Límites aceptados:
  perder teléfono y códigos se resuelve en la base, no hay pantalla.
- **Corregido (revisión del PR #43):** los topes de la librería miran antes de verificar y cuentan después, y en paralelo
  se salteaban (300 de 300 intentos evaluados). Ahora se cuenta antes, atómico y por cuenta. También: un código TOTP
  sirve una sola vez, `/get-session` y `/list-sessions` no devuelven el token, el recifrado repite e informa pendientes,
  tope a la contraseña con sesión abierta, auditoría en `auth.security_event` y activación apagada por entorno
  (`AUTH_TWO_FACTOR_ENABLED`) hasta que la web maneje el segundo paso.

---

## AID-049 · CI, e2e, reconciliación programada y modo demo

**Fecha:** 2026-12-27 · **Responsable:** pendiente de revisión por el equipo

**Problema abordado**
Los workflows usaban acciones por etiqueta, no había auditoría de dependencias ni e2e en CI, la reconciliación
tenía un comando manual y la API no tenía forma de arrancar en una nube de demo (producción exige un envío de
mails que no existe).

**Prompt / Herramienta**
Claude Code (Sonnet 5.6), un agente en su propio worktree, con una lista de tareas y límites (sin tocar
frontend, specs de e2e, schema ni el módulo de autenticación).

**Salida de la IA**
Permisos mínimos y acciones fijadas por SHA; `scripts/audit-prod.mjs` con excepciones por aviso y con
vencimiento; workflow de Playwright contra el compose; servicio `jobs` (`node dist/scheduler.js`); modo demo
explícito (`NODE_ENV=staging` + `MAIL_TRANSPORT=outbox` + `PAYMENTS_PROVIDER=fake`). Tras la revisión del PR:
en modo demo el seed restablece las cuentas de demo y, con la API y los trabajos, se niega ante una base con
clubes ajenos (marca en `auth.verification`, sin migración).

**Validación y corrección humana**
- **Aceptado:** pendiente de revisión humana del PR. Verificado por la IA con tests unitarios, el compose local
  (arranque en demo, negativa en `production`, cierre ordenado de `jobs`) y los e2e.
- **Corregido (por la propia IA):** el pedido daba por hecho que la reconciliación solo corría a mano; el
  worker de la API ya la corría una vez por hora. El servicio nuevo sirve para cuando la API no está encendida
  o se quiere separar. Se evitó que un segundo compose pisara la imagen local (`BACKEND_IMAGE`).
- **Descartado:** bajar el umbral de `npm audit`; forzar versiones con `overrides` para evitar las excepciones
  (cambia dependencias y no se probó); permitir `outbox` o cobro simulado con `NODE_ENV=production`; reconocer
  la base de demo por el dominio del mail o el nombre de cada club (rechazaría los creados durante la demo).

---

## AID-050 · Documentación a la realidad, guion de la muestra y borradores legales

**Fecha:** 2026-12-27 · **Responsable:** pendiente de revisión por el equipo (las decisiones, del dueño del proyecto)

**Problema abordado**
Los docs seguían describiendo Vercel, Render y Supabase, el doc 10 no decía qué se cumple, no había guion de
muestra ni borrador de privacidad y términos, y el dueño tomó decisiones el 27/12 que faltaba registrar.

**Prompt / Herramienta**
Claude Code (Sonnet 5.6), el mismo agente de AID-049 y un subagente de lectura web para la Ley 25.326.

**Salida de la IA**
Docs 03, 05, 06, 07, 10, 12, 14, 15, `docs/architecture` y ONE-PAGER actualizados; archivos de ejemplo en
`docs/demo/`; borradores en `docs/legal/`. **Decisiones del dueño** (27/12), registradas en el doc 06: orden del
guion; muestra en febrero de 2027 con congelamiento dos semanas antes; Azure con tope de US$ 60, una sola copia
de la API, dirección gratuita y primera publicación una semana antes; copias (un día en la demo, una hora con
clubes reales) y alertas a su mail; D2, D4, D5, D8, D9, D11; D7 sigue abierta; mails simulados en la muestra;
segundo factor opcional.

**Validación y corrección humana**
- **Aceptado:** las decisiones de producto, tomadas por el dueño. La redacción está pendiente de revisión.
- **Corregido:** en el doc 10 se marcó solo lo verificable en el repo; quedó escrito que los PR recientes se
  mergearon sin revisión. El ejemplo del padrón tenía una categoría mal escrita que creaba una categoría de más:
  se corrigió después de probarlo contra la app.
- **Descartado:** completar datos de la empresa en los textos legales; citar de memoria la leyenda de la AAIP,
  que no se pudo verificar.

---

## AID-053 · Medios de cobro intercambiables y pago simulado completo

**Fecha:** 2026-12-27 · **Responsable:** pendiente de revisión humana (dueño del proyecto)

**Problema abordado**
El socio tiene que pagar desde la app con el medio que su club conecte, y el código estaba atado a
Mercado Pago. Además, en la demo el pago simulado no registraba nada en la deuda.

**Prompt / Herramienta**
Claude Code (Sonnet): definir un contrato de proveedor, migrar Mercado Pago y el simulado sin
cambiar su comportamiento, permitir cambiar de medio sin romper cobros en curso, y comprobar el
contrato contra la documentación de Ualá Bis v2 sin implementarlo.

**Salida de la IA**
ADR 0003; contrato con adaptadores y registro; una conexión por club y proveedor con una activa;
`provider` en intenciones, avisos, reconciliaciones y pagos; método `ONLINE`; rutas
`/payment-methods`; simulador con `simulated_payments`, aviso firmado y el mismo camino que uno real.

**Validación y corrección humana**
- **Aceptado:** pendiente de revisión del PR.
- **Corregido (por la propia IA con tests):** el link reusado tras cambiar de medio apuntaba al
  proveedor anterior; el simulado nunca acreditaba; dos clubes no podían conectar el simulado.
  Tras la revisión del PR: el link también se reusaba al cambiar de cuenta; los avisos se perdían
  con la conexión rechazada; desconectar no avisaba de cobros abiertos; la clave del cobro simulado
  quedaba en los logs; un «aprobado» viejo acreditaba un pago ya devuelto; la auditoría no guardaba
  el valor anterior.
- **Descartado:** un valor del enum por proveedor (cada alta pediría migración); reescribir los pagos
  históricos para completar `provider` (el ledger es inmutable); un simulador sin estado (la
  reconciliación habría informado diferencias falsas); implementar Ualá Bis ahora.

---

## AID-054 · Reglas de cobro por club: recargo por mora y alta a mitad de mes

**Fecha:** 2026-12-27 · **Responsable:** Joaquín (asistido por IA)

**Problema abordado**
El doc 02 tenía abiertas dos reglas: qué pasa con quien paga tarde y cuánto paga quien ingresa a mitad de mes. El
dueño decidió que las configura cada club (recargo apagado por defecto, fijo o porcentaje, una vez por cuota y no
retroactivo; alta con mes completo, proporcional o desde el mes siguiente).

**Prompt / Herramienta**
Claude Code (Sonnet 5.6) en un worktree propio, con esas reglas y las del CLAUDE.md como especificación.

**Salida de la IA**
Tabla `collection_rules` (RLS), recargo como cargo `LATE_FEE` con `source_charge_id` e índice único por cuota, job
`finance.late-fees` en la cola existente, prorrateo del precio base antes de descuentos y `GET/PUT /collection-rules`.
Puntos que el pedido no definía: el vencimiento del recargo es el día teórico (no el de la corrida); una cuota emitida
ya vencida cuenta los días desde su emisión; el monto fijo no se topa en el saldo; anular una cuota anula su recargo;
el descuento fijo no se prorratea.

**Validación y corrección humana**
- **Aceptado:** pendiente de revisión humana del PR.
- **Corregido:** la revisión del PR encontró que un solo atraso generaba recargo todos los meses (el pago siguiente
  cubría primero el recargo), que el recargo no figuraba en el integrante ni el mes en la libreta, que contaba como
  «mes que debe» y corría de mes en Inicio, un falso «pagó en término» con cuota bonificada, un deadlock entre emitir
  las que faltan y el job (`FOR UPDATE` sobre el período) y que un recargo pago no se podía anular. Ahora los pagos
  cubren primero las cuotas; anular un recargo pago lo desaplica con una fila en negativo y queda a favor. Una
  segunda pasada encontró que el conteo de recargos a revisar del Inicio tardaba 17,8 s con 2.000 recargos (una
  subconsulta por fila): ahora es una consulta por conjuntos, medida por debajo de 0,6 s con 12.000.
- **Descartado:** anular solo el recargo al cargar un pago con fecha anterior (exige un contraasiento sin persona y
  tocar el permiso de ajustes): queda marcado para que alguien decida. Guardar la configuración en `billing_settings`
  (el job necesita una política nueva y no se tocan las de tablas existentes).

---

## AID-056 · Cambiar de cuenta de cobro sin perder pagos

**Fecha:** 2026-12-27 · **Responsable:** pendiente de revisión humana (dueño del proyecto)

**Problema abordado**
Con un link ya entregado, cambiar la cuenta del club dejaba el pago sin acreditar y sin aviso.

**Prompt / Herramienta**
Claude Code (Sonnet), a partir de los hallazgos de la revisión del PR #44.

**Salida de la IA**
Confirmación antes de reconectar con cobros abiertos; credenciales de la cuenta reemplazada retenidas
cifradas solo mientras haya cobros abiertos; cuenta anotada en cada aviso; `error_log` de nginx sin las
rutas con clave.

**Validación y corrección humana**
- **Aceptado:** pendiente de revisión del PR.
- **Corregido (por la propia IA):** un aviso de la cuenta vieja se habría dado por procesado al conectar
  otra; la reconciliación habría marcado como faltantes los cobros de la cuenta anterior.
- **Descartado:** retener credenciales cuando el dueño desconecta (pidió dejar de usar la cuenta: se
  guardan solo los avisos); responder error al proveedor para que reintente.
- **Tras la segunda revisión:** reconciliación por cuenta aislada; desconectar toma el lock; el club no
  ve pagos ajenos de una cuenta compartida; la cuenta reemplazada se recuerda sin vencimiento; el dueño
  registra devoluciones y cierra avisos. Una prueba existente frenó que el permiso de devolución
  habilitara la anulación manual de un cobro de la app: se separó con `is_refund`. Al cerrar avisos se
  puede cerrar la cuenta, para no recibir para siempre los de ventas ajenas a MiClub.
- **Tras la auditoría externa (doc 17):** la cuenta esperada viaja con cada consulta y renovación; el
  checkout se registra como «en preparación» y se revalida antes de entregar el link; la renovación
  usa un lock propio y 30 s (el proveedor corta a los 10 s); cada cobro en línea guarda su intención.
  Los históricos quedan sin vínculo: atribuirlos sería adivinar.

---

## AID-058 · Infraestructura de la demo en Azure: identidades separadas, costo y publicación manual

**Fecha:** 2026-12-28 · **Responsable:** Joaquín (asistido por IA)

**Problema abordado**
El borrador del PR #33 daba a API, trabajos y migraciones una sola identidad con lectura de toda la bóveda (la
auditoría lo marcó alto), usaba variables anteriores al login propio y no tenía forma de publicar, apagar ni estimar
el gasto contra el tope de US$ 60.

**Prompt / Herramienta**
Claude Code (Sonnet 5.6) en un worktree propio, con las decisiones del dueño (ADR 0001, encuesta del 27/12) y el
informe de revisión como especificación. Sin acceso a Azure.

**Salida de la IA**
Tres identidades de ejecución con permiso por secreto e identidad de publicación OIDC; `main.bicep` (dueño) separado
de `apps.bicep` (GitHub); trabajo de base de datos en cuatro pasos; nginx y API en la misma réplica en lugar de
Static Web Apps; workflow manual con aprobación; scripts para preparar, pausar, reanudar y borrar; tabla de costos con
la Retail Prices API; ensayo local contra PostgreSQL 16 sin superusuario.

**Validación y corrección humana**
- **Aceptado:** pendiente de revisión humana del PR.
- **Corregido durante el trabajo:** el ensayo local daba un falso fallo por usar `/dev/null` con el `curl` de
  Windows; `bicep build` rechazó armar las referencias a la bóveda con `vaultUri`; el balanceador y las IP que crea
  la red propia (unos US$ 25 por mes aunque la app esté detenida) no estaban en la estimación anterior.
- **Corregido por la revisión del PR:** el sujeto OIDC usaba el formato viejo (el repo usa el inmutable y el ingreso
  habría fallado); la red privada obligaba a pagar un balanceador que el dueño no quería, así que la base de la demo
  pasó a acceso público restringido a «servicios de Azure» (riesgo anotado en el ADR 0001); *Contributor* se cambió
  por un rol a medida; `borrar` exige la etiqueta del proyecto y confirmación; la clave de DeepSeek ya no va en la
  línea de comandos; se agregó la franja de demo.
- **Descartado:** Static Web Apps (enlazar la API exige plan pago); guardar claves de Azure en GitHub; impedir que
  quien publica use la identidad de base de datos (las migraciones la necesitan: lo controla la aprobación humana).

---

## AID-055 · DNI obligatorio y adelanto de cuotas

**Fecha:** 2026-12-27 · **Responsable:** Joaquín (asistido por IA)

**Problema abordado**
El dueño decidió que todo socio tiene DNI y que no existe «pagar de más», sino adelantar cuotas, pagando desde la app o
en el club.

**Prompt / Herramienta**
Claude Code (Sonnet): implementar las dos decisiones en backend y API, con el menor cambio posible al ledger.

**Salida de la IA**
El adelanto no es una aplicación de pago: es una reserva (`payment_advances`) que el reparto FIFO respeta y que se cruza
con su cuota dentro de `allocateOpenBalances`, el único lugar por donde pasan todas las aplicaciones. Cargos, pagos y
aplicaciones no cambian; los cruces, liberaciones y revisiones son tablas nuevas. El precio se cotiza con las mismas
funciones de la emisión sobre un mes sin emitir. El DNI se exige en la aplicación (la columna sigue nulable por los
socios que ya existen).

**Validación y corrección humana**
- **Aceptado:** pendiente de revisión humana del PR.
- **Corregido:** —
- **Descartado:** un contraasiento o un cargo por adelantado (emitir antes de tiempo falsea la deuda y la emisión);
  `NOT NULL` en `people.dni` (rompería a los socios sin DNI).
- **Criterios que el dueño puede cambiar:** al adelantar se exige cancelar toda la deuda; la temporada llega hasta
  diciembre del año en curso; el documento extranjero admite hasta tres letras.
- **Corregido tras una auditoría externa (2026-12-28):** la corrección de un DNI importado queda atada a hoja, fila y
  mapeo, y se confirma la versión exacta revisada; el pago manual guarda el pedido original para comparar reintentos; un
  cobro en línea menor a lo cotizado cubre primero la deuda y queda para revisar; el link público responde una lista
  explícita de campos; y un recargo a revisar se puede dejar.

## AID-059 · Precio congelado por pago adelantado

**Fecha:** 2026-12-28

- **Decisión del dueño del producto:** una cuota adelantada respeta el precio pagado («En general si, ya que como pagas
  adelantado ese es el beneficio»). Configurable por club, encendida por defecto.
- **Criterio propuesto por el agente coordinador (IA), no dicho por el dueño:** se congelan las subas de precio, no los
  cambios pedidos por la familia (categoría, disciplina, tipo de socio, beca o descuento que se pierde).
- **Implementación (IA):** recálculo de la cuota con la lista vigente al pagar y bonificación inmutable con contraasiento.
- **Límite:** las reglas de descuento no tienen historia; un cambio de porcentaje hecho por el club se cobra.
- **Validación:** pruebas en `advances.integration.test.ts`; queda para revisión profunda.

## AID-060 · El segundo factor en la web: activar, ingresar y desactivar

**Fecha:** 2026-12-28 · **Responsable:** pendiente de revisión por el equipo

**Problema abordado**
La API del segundo factor (AID-048) estaba apagada porque la web no manejaba el segundo paso. Además, los códigos escritos
con una sesión abierta gastaban el mismo contador que el ingreso: con una sesión robada se podía frenar 15 minutos a la persona.

**Prompt / Herramienta**
Claude Code (Claude Opus 5.6), con el README de `auth` como contrato y la regla del dueño: siempre opcional, para todos.

**Salida de la IA**
Pantalla «Ingreso en dos pasos» para el equipo y para el socio, segundo paso en el ingreso, guía de ayuda y e2e con
códigos TOTP calculados en la prueba. Contador por sesión, aparte del de ingreso. `GET /get-session` suma
`twoFactorAvailable`: la web no ofrece lo que está apagado sin pedir la contraseña para averiguarlo. El compose local lo enciende.

**Validación y corrección humana**
- **Aceptado:** pendiente de revisión humana del PR.
- **Decidido:** los códigos de recuperación se muestran antes de confirmar el primer código, no después. Si se cierra la
  pantalla a la mitad no queda nada activo; al revés, alguien podía terminar con el segundo paso puesto y sin sus códigos.
- **Corregido:** el texto sugería guardar los códigos en el correo. Quien entra al correo puede además cambiar la contraseña,
  así que se saltearía los dos pasos: ahora dice fuera del teléfono, por ejemplo impresos.
- **Límite aceptado:** la API no distingue un código vencido de uno repetido, y el mensaje cubre los dos casos.
- **Decidido:** quien pierde el teléfono y los códigos lo recupera con un comando auditado del equipo de MiClub, que va en otro
  PR. La pantalla lo avisa al dar los códigos y dice con quién hablar. El contacto del equipo se conecta en
  `features/auth/support.ts`; mientras no haya uno, el texto no lo inventa.

---

## AID-061 · Tope de ingreso con ventana real y pool de identidad agotado

**Fecha:** 2026-12-28 · **Responsable:** Joaquín (asistido por IA)

**Problema abordado**
El tope de `/api/auth` de Better Auth no era «120 por minuto»: su contador volvía a cero recién tras 60 s sin pedidos, y un
club con varias personas en la misma conexión terminaba viendo «No se pudo renovar la sesión». Con una ráfaga de ingresos,
el pool de identidad se agotaba y respondía `500`.

**Prompt / Herramienta**
Claude Code: confirmar con un test que falle, ventana real por minuto y por sesión sin aflojar los topes por cuenta, y
`503` en lugar de `500` sin pasar los límites de conexiones de Azure.

**Salida de la IA**
Límite propio (`requestLimit.ts`) sobre `auth.hit_attempt` en lugar del de la librería; sesión válida contada por sesión;
marca por pedido cuando no se consigue conexión, para responder `503`.

**Validación y corrección humana**
- **Aceptado:** los tests de 5 y 30 personas en la misma conexión y la ráfaga, que fallaban antes del cambio.
- **Corregido:** un ingreso cortado por falta de conexión quedaba contado como falla; ahora se devuelve el intento.
- **Descartado:** agrandar el pool (Azure da 9 conexiones a identidad); ventana deslizante (más escrituras por pedido;
  la fija admite como mucho el doble en el cambio de minuto).
- **Pendiente:** el límite de `/api/v1` (600 por minuto por IP) no cambió.

---

**Revisión posterior**
El tope genérico por IP actuaba antes que la exención de conocidos: alguien en el wifi del club podía llenarlo con
direcciones inventadas y dejar a todos sin ingresar. Pasado el tope, los ingresos de quien ya es conocido pasan con un
cupo propio; solo un ingreso correcto se distingue del 429. Se descartó un cupo compartido por IP para los conocidos: el
tope por cuenta (10 cada 10 minutos) ya acota, y uno compartido permitiría otra vez dejar afuera a todos. Las fallas por
la exención cuentan en un contador aparte: sumadas a los de siempre delataban, al minuto siguiente, qué cuentas existían.

## AID-064 · Precio congelado cuando el aviso del cobro llega después de emitir

**Fecha:** 2026-12-31 · **Responsable:** pendiente de revisión por el equipo y el dueño

**Problema abordado**
Una revisión del PR #45 reprodujo que quien pagaba antes de la emisión, con el aviso procesado después, quedaba debiendo
la suba.

**Decisión (criterio elegido por nosotros, a validar por el dueño)**
- Quien pagó antes de la emisión conserva el precio, sin importar cuándo se procese el aviso.
- La fecha es la de aprobación que informa el proveedor; sin ella no se bonifica.
- La regla del congelado es la que regía al pagar (se reconstruye desde la auditoría).
- Cada cuota reservada que quedó cubierta entera conserva el precio, aunque otras no hayan alcanzado.
- «Antes de la emisión» es hasta que la emisión termina, también en la que completa un mes.
- Una fecha futura del proveedor vale como ahora. Sin fecha, se acredita sin congelar y, si hay una suba, se revisa.
- Pagar después de emitida, una cuota ya cubierta por otra vía o una devolución parcial no bonifican.
- El recargo por mora generado mientras tanto no se anula solo: queda en la revisión de recargos.

**Regla de cálculo (criterio nuestro, a validar)**
- Bonificación = lo que se cobraría hoy menos lo que se cobraría con los precios pagados, por cuota y nunca negativa.
  Reemplaza el tope contra lo adelantado de AID-059: una beca nueva rinde igual que con la lista pagada.
- Cuota por cuenta: quien se cargó después de adelantar paga el precio de hoy.
- Sin cambios y documentado en el README de finanzas: hermanos a los que la suba les cambia el descuento (por cuota, no
  por familia), ajuste manual posterior, devolución parcial después de emitir y devolución de plata ya aplicada.

**Implementación (IA):** `finance/late-freeze.ts`, con la misma función y contraasientos que la emisión.
**Límite:** la suba se calcula con el padrón de hoy; si la persona ya no tiene esa cuota en el padrón, queda como faltante
para revisar.
**Validación:** pruebas en `advances-accounts.integration.test.ts` y `advances.integration.test.ts`.
---

## AID-062 · Identidad visual: la libreta de socio con los colores del club

**Fecha:** 2026-12-31 · **Responsable:** Joaquín (asistido por IA)

**Problema abordado**
Reclamo del dueño sobre la interfaz de AID-046: «Siento que nos pasamos al otro extremo con el minimalismo de la pagina en ese
diseno, esta todo muy blanco. Creo que tal vez el anterior era medio confuso o tenia demasiada cosas visuales para poder entender
la informacion pero tenia una identidad visual de la cual hoy carece en ese diseno».

**Prompt / Herramienta**
Claude Code. Primero, tres propuestas de identidad en maquetas con las mismas pantallas y datos; después, implementar la
elegida sin cambiar datos, orden, menús ni tablas.

**Salida de la IA**
Tres maquetas. Recomendó la 2, «La libreta» (menú como tapa con solapas, escudo con iniciales, títulos en Grenze, sello en lo
pagado, línea de margen), con dos cambios: el encabezado de color de la 3 en el celular y un fondo mucho más claro. Se
implementó en los tokens, el CSS y los componentes comunes, para que las pantallas nuevas la hereden.

**Validación y corrección humana**
- **Aceptado:** el dueño eligió la 2 con esos dos cambios (28/12) y, al ver la primera versión funcionando, dijo «están bien,
  van por buen camino» (31/12). El PR espera revisión humana.
- **Corregido:** en la computadora, la cuenta del socio había quedado casi toda blanca, con el color solo en la barra de abajo:
  el mismo reclamo. Ahora lleva el encabezado de color; la regla de no repetirlo vale para el panel del club, que ya tiene el menú.
- **Corregido:** los renglones rosados de un club rojo parecían una alerta: con rojo, papel y renglones son neutros. Solo la
  línea de margen conserva el tono.
- **Corregido:** el encabezado del recibo heredaba la banda de color y dejaba un texto en 4,15:1. Al imprimir quedaba el
  papel teñido. Los dos aparecieron al medir la app, no las maquetas.
- **Descartado:** logos de clubes; el escudo son las iniciales. Tampoco se tiñe el fondo detrás de los números.
- **Pendiente:** el dueño no opinó sobre el verde y amarillo de MiClub en el ingreso. Están en un solo lugar (`MICLUB`).

---

## AID-065 · Segundo factor: avisos, espera ante códigos malos y reinicio por consola

**Fecha:** 2026-12-28 · **Responsable:** Joaquín (asistido por IA)

**Problema abordado**
Quien sabía la contraseña de una cuenta sin segundo factor podía activarlo y dejar afuera a la dueña sin que se enterara;
los códigos malos no se auditaban y se podían probar unos 960 por día; `get-totp-uri` devolvía el secreto; y quien perdía
el teléfono y los códigos dependía de tocar la base a mano.

**Prompt / Herramienta**
Claude Code, sobre las tareas de la revisión de seguridad: avisar por mail, auditar y frenar con espera creciente sin dejar
afuera a la dueña, bloquear `get-totp-uri`, contacto de soporte configurable y un comando auditado sin endpoint web.

**Salida de la IA**
`npm run auth:reset-2fa` con confirmación y auditoría; avisos por el transporte de mails existente; espera creciente propia
para el código de la app en lugar del bloqueo de la librería; recuperación con tope por cuenta + IP; `GET /api/v1/public/support`,
conectado en la pantalla «perdí el acceso» (`features/auth/support.ts`).

**Validación y corrección humana**
- **Aceptado:** tests de cada punto contra Postgres real.
- **Corregido:** —
- **Descartado:** un endpoint web para reiniciar; bloquear la cuenta entera (dejaba a la dueña sin su código de recuperación).
- **Pendiente:** un transporte de mails real.

---

## AID-066 · Devoluciones sobre pagos con adelanto o ya aplicados

**Fecha:** 2026-12-31 · **Responsable:** pendiente de revisión por el equipo y el dueño

**Problema abordado**
La revisión de #51 reprodujo dos huecos: devolver el primero de dos pagos del mismo cobro perdía el precio congelado; y
una devolución parcial de un pago ya aplicado dejaba plata a favor que ya no existía.

**Decisiones (criterio nuestro, a validar por el dueño)**
- Si los otros pagos del cobro lo siguen cubriendo, el adelanto y su precio pasan a uno de ellos. Si la plata de ese pago
  ya había cubierto otra cosa, el adelanto tiene prioridad y aquello vuelve a deberse.
- Lo devuelto que supera lo libre se desaplica del cargo más nuevo al más viejo.
- Devolver una parte del pago que ganó el precio congelado quita toda la bonificación (lo más simple, sin prorrateo).

**Límites:** el adelanto pasa entero a un solo pago; si ninguno lo cubre solo, se pierde. La base sigue dejando desaplicar
lo que aplicó un adelanto (regla de #45, para becas y anulaciones), también el heredado. Una devolución informada por el
proveedor nunca falla por el traspaso: si ningún pago puede heredar (o la base rechaza el intento, que corre en su propio
savepoint), se registra igual, el beneficio se pierde y queda para revisar en un pago que sigue en pie. El tope de
adelantos por pago cuenta solo las reservas vigentes.
El faltante de varios adelantos perdidos se acumula en `payment_reviews.lost_cents`, sin pisar el motivo ni el importe
pendientes, y un adelanto ya dado por perdido (auditoría) no se vuelve a sumar ni a traspasar.
**Implementación (IA):** `payments/pass-advances.ts`, `finance/unapply.ts`; la base solo deja desaplicar lo devuelto.
**Validación:** pruebas en `advances-accounts.integration.test.ts`.

---

## AID-067 · Las cuotas se emiten solas

**Fecha:** 2026-12-31 · **Responsable:** decisión del dueño; detalles pendientes de revisión

**Problema abordado**
El dueño no ve un caso real para emitir las cuotas a mano.

**Decisiones de implementación (IA, a validar)**
- Trabajo `finance.auto-issue` por la cola existente, encolado por hora desde el día elegido; reutiliza las funciones de la
  emisión manual, por tandas de 500 cuentas.
- Vencimiento: el día de vencimiento del club; si ya pasó, hoy + 7.
- Cuota por cuenta con un integrante sin precio: espera la cuenta entera, para no cobrar de menos sin poder completar.
- «A quién no se le cobró» se calcula al momento, sin tabla nueva.
- La pantalla para preparar y emitir a mano no se quitó.

- La automática empieza cuando el club ya emitió una vez: la primera la confirma una persona viendo el resumen.
- Cada tanda deja su `issue-finished`: el corte del precio de cada cuota es el fin de su propia tanda, que es cuando esa
  persona la ve (se descartó la observación de Codex de usar el fin de toda la emisión).

**Límite:** un club que ya emitió alguna vez recibe el mes en curso apenas pasa el proceso, salvo que la apague.
**Validación:** `auto-issue.integration.test.ts`.

---

## Plantilla para nuevas entradas

```markdown

**Corregido tras la revisión profunda (2026-12-28)**
- El Inicio fallaba con 24 meses de historia: la consulta de recargos ya no devuelve pagos que no pueden contar y el
  conteo corre aparte (si falla, `lateFeesToReview: null`). Medido con 2.000 cuentas: 1,1–1,3 s (24 meses) y
  2,5–2,9 s (60 meses); con 5.000 cuentas y 24 meses, 2,8–4,0 s, al borde del tope de 4 s del conteo.
- La emisión fallaba por el límite de parámetros: se reparte en tandas de 500 cuentas, solo sobre cargos abiertos y
  sin contar lo reservado, en la misma transacción. Medido: 8,0 s (2.000 cuentas), 18,2 s (5.000).
- Además: DNI con ceros ya guardados, transferencia por más de la deuda, sobrante calculado al momento, beca posterior
  a un adelanto y adelantos de meses nunca emitidos.

## AID-NNN · <título corto>

**Fecha:** AAAA-MM-DD · **Responsable:** <nombre>

**Problema abordado**
<qué se necesitaba resolver y por qué>

**Prompt / Herramienta**
<asistente empleado e instrucción enviada, resumida o textual>

**Salida de la IA**
<qué propuso, sin adornos>

**Validación y corrección humana**
- **Aceptado:** <qué y por qué>
- **Corregido:** <qué estaba mal: alucinación, ineficiencia, riesgo de seguridad>
- **Descartado:** <qué se rechazó y con qué argumento>
```

---


## AID-063 · Pago repetido: nunca ofrecer devolver el pago que quedó cubriendo la cuota

- **Contexto:** la revisión encontró que, si una familia pagaba dos veces y el dueño devolvía el primer pago, el aviso
  de repetido (del segundo) seguía abierto y permitía revertir también el que quedaba: la familia volvía a deber.
- **Decisión:** toda reversión cierra, en la misma transacción y con la cuenta bloqueada, los avisos de repetido del
  cobro que ya no tienen un pago de más. «Registrar devolución» desde un aviso manda `repeated: true` y el servidor
  responde 409 si los otros pagos del cobro no lo cubren. Desde la cuenta de la familia se pueden seguir devolviendo
  los dos: ahí la deuda es lo que se pide.
- **Segunda vuelta:** el ledger puede estar atrasado respecto del proveedor. Antes de registrar una devolución a mano
  se consulta al medio de cobro (`refund-check.ts`): una parcial se anota como parcial y no como total, y un repetido solo si el proveedor
  confirma los otros pagos. Si no responde, no se registra. Sin acceso a la cuenta, solo se puede desde la ficha.
- **De paso:** «Cerrar estos N» manda los ids que se vieron; el control a pedido informa cómo está el ya pedido en ese
  minuto; los avisos y las cuentas anteriores solo se le mandan al dueño.
- **Verificación:** pruebas de integración con la plata verificada (devolver el primero, el segundo, los dos y ambos
  caminos a la vez).
- **Asistente:** Claude.

---

## AID-068 · Codex revisa los PR que implementa Claude

**Fecha:** 2026-12-31 · **Responsable:** Joaquín (asistido por IA)

**Problema abordado**
Un modelo que revisa lo que escribió otro igual a él tiende a pasar por alto lo mismo.

**Decisión del dueño**
Las revisiones las hace Codex. Lo que toca plata, datos personales o ingreso lleva además una segunda revisión de Claude
que ejecuta los casos. Pidió dejar el flujo en `CLAUDE.md`.

**Salida de la IA**
La sección «Revisión de los PR» y `scripts/codex-review.sh`.

**Validación**
En los PR #45, #51 y #55 Codex encontró fallas que se confirmaron en el código y se corrigieron. En el #52 se descartó un
hallazgo, con el motivo en AID-061. No reemplaza la revisión de otra persona del equipo.

## AID-069 · Cada cuota por cuenta recuerda a quiénes cubre

**Fecha:** 2026-12-31 · **Responsable:** pendiente de revisión por el equipo y el dueño

**Problema abordado**
Sin disciplinas, mudar de cuenta a quien ya tenía cuota emitía otra en la cuenta nueva.

**Decisiones de implementación (IA, a validar)**
- Columna `charges.member_ids`, escrita al emitir. No se reparte ni se mueve el cargo emitido (el ledger es inmutable).
- Las cuotas anteriores se completan con los socios que hoy tiene la cuenta y ya estaban cargados cuando salieron: quien
  se hubiera mudado antes de este cambio no se puede reconstruir.
- Una cuota anulada sigue contando: no se vuelve a emitir sola por otra cuenta.
- El descuento sin persona exige que la beca sea del socio del cargo (y de su disciplina, vigente en el mes) o que la
  regla activa sea de ese tipo.

**Límite:** la garantía está en la aplicación, con el período bloqueado durante la emisión; no hay índice en la base.
**Validación:** `auto-issue.integration.test.ts`.

---

## AID-070 · El padrón y la ficha, por persona y no por familia

- **Contexto:** el dueño del producto marcó que la interfaz giraba alrededor de la familia, cuando la mayoría de los socios
  son individuales, y que la ficha mostraba poco del deportista y escondía las acciones en un menú.
- **Decisión:** Socios lista personas, con filtros por disciplina y categoría. La ficha del socio pasa a ser la pantalla
  principal; la de la cuenta queda para cuando la comparten varios. El modelo y el ledger no cambian: se suman lecturas
  (`GET /people`, `/people/sports`, `/people/export.csv`, `/people/:id`) con «Ver padrón», y los importes solo con «Ver
  deudas y pagos».
- **La deuda de cada uno:** es la de sus cargos. Lo que se cobró a la cuenta y no a una persona se atribuye con el criterio
  del carnet (la única persona, el titular adulto o el adulto de más edad). Si no se puede saber, no se le carga a nadie y
  se dice en la ficha. La suma de las personas más lo no atribuido da la deuda de las cuentas.
- **Deudores e Inicio:** un renglón por socio y uno solo por cuenta compartida, con los nombres, porque el aviso y el link son
  de la cuenta. Se cuentan socios (los que deben, con la misma atribución) y se suman cuentas, así nada se duplica. Filtrar
  por disciplina muestra a quien debe algo de esa disciplina, igual que el número de Inicio. El orden de entrada es más meses
  y, con los mismos meses, más monto: por monto solo, arriba quedaban siempre los grupos. Quien se dio de baja y debe no está
  en Socios, pero sí en Deudores, y dice «De baja».
- **El carnet dice si alguien está al día:** su código viaja en la ficha solo con «Ver deudas y pagos». Con «Ver padrón» solo
  no hay botón Carnet. Lo encontró la revisión de seguridad, ejecutando el caso.
- El código del carnet tampoco se guarda en la auditoría de personas ni se devuelve en auditorías históricas. Implementado por Codex en PR #60.
- **El aviso** le habla al socio; si comparten la cuenta, al adulto responsable y nombra a todos. A un menor solo no se le
  reclama: se saluda sin nombre y se dice de quién es la deuda.
- **Nombre de la cuenta:** con una sola persona es el de esa persona. Se corrige al quedar solo o al cambiarle el nombre, y
  una migración arregla las que decían «Familia» más el apellido exacto, con su renglón de auditoría y en una transacción.
  Un nombre que eligió el club no se toca.
- **Importación:** cada fila entra como un socio con su cuenta. Antes se juntaba solo por apellido y teléfono; ahora es una
  sugerencia plegada que hay que marcar.
- **Descartado:** repartir los cargos de la cuenta en partes iguales (nadie debe eso) y mostrar a cada uno el total del
  grupo (se cuenta varias veces). También dejar lugares vacíos para datos que todavía no se piden.
- **Verificación:** pruebas de integración de la suma contra las cuentas y el ledger en Socios, Deudores e Inicio, los filtros, el aislamiento entre clubes y los
  permisos; recorrido en el navegador del alta y de la cuenta compartida.
- **Asistente:** Claude, sobre el pedido textual del dueño del producto.

## AID-071 · Interruptor para reconocer transferencias

- **Decisión:** La carga de extractos bancarios queda apagada en clubes nuevos y se activa desde Reglas de cobro. La demo y los clubes existentes con transferencias cargadas quedan encendidos.
- **Al apagar:** Se rechazan nuevos extractos antes de encolar sugerencias de IA. Los movimientos pendientes siguen visibles y se pueden resolver.
- **Alcance:** No afecta los datos para transferir del socio, pagos manuales por transferencia ni la conciliación con Mercado Pago.
- **Auditoría:** El cambio usa la API existente de reglas de cobro y registra antes/después. La migración relaja y restaura RLS forzada dentro de una transacción.
- **Verificación:** Pruebas unitarias e integración agregadas; Claude las ejecutó con PostgreSQL. Typecheck, lint y unitarias se ejecutan en esta tarea.
- **Asistente:** Codex.

---

## AID-072 · Datos de contacto propios y posición por inscripción

- **Implementación:** Codex agregó contacto propio y de emergencia en `Person`, y posición en `Enrollment`, con migración nueva. En la corrección, Codex restauró `seed-demo.ts`, movió los datos demo al seed grande, sanitizó la auditoría en la escritura y completó las pruebas de privacidad.
- **Decisiones:** el teléfono y email de `Account` siguen siendo los de avisos de deuda. El contacto propio se conserva por persona
  aunque cambie si comparte cuenta; en la ficha se muestra junto al de cuenta solo cuando comparte. El contacto de emergencia se
  devuelve únicamente en `GET /people/:id`, y la actividad general omite sus valores. La posición se edita con permiso de padrón
  sin cerrar la inscripción, y el cambio queda auditado.
- **Verificación:** backend: typecheck, lint y 319 unitarias; frontend: `tsc -b`, lint y 112 unitarias. Claude ejecutó la
  integración completa (577) y corrigió dos supuestos de las pruebas nuevas, dónde se guardaba el teléfono de quien no
  comparte cuenta y que la posición sirviera para cualquier disciplina.

---

## AID-076 · Acceso para directores técnicos

- **Pedido:** del dueño del producto (DT 1). Decidió que cada DT vea **solo sus categorías**.
- **Decisión:** un permiso nuevo, `squad.view`, más una asignación por liga y categoría que hace el dueño. Puede haber varias
  personas por categoría. El DT entra directo a «Planteles» y no tiene acceso al padrón, las deudas ni los pagos.
- **Qué ve:** nombre, edad, posición y contacto de emergencia. Quedan afuera el DNI y el estado de suspendido.
- **Por qué la categoría va por nombre:** se deriva cada temporada. Guardar jugadores o años obligaría a reasignar cada marzo.
- **Seguridad:** la API no puede escribir las asignaciones; lo hace una función de la base que comprueba que lo pida el dueño.
  Salir del equipo las quita.
- **Descartado:** un rol `COACH` aparte. El club ya administra permisos por persona, y alguien puede ser DT y tesorero.
- **Límite:** las categorías se eligen después de que la persona acepta la invitación.
- **Verificación:** `squads.integration.test.ts`, la matriz de rutas y el recorrido de navegador.
- **Asistente:** Claude. Pendiente de revisión por Codex y por el equipo.

---

## AID-077 · Partidos, cambios y minutos jugados

- **Pedido:** del dueño del producto (DT 2). Decidió que sirva para **cualquier disciplina**, sin goles, tarjetas ni lesiones, y que
  el socio no lo vea por ahora.
- **Decisión:** los minutos se **calculan** con los cambios y no se guardan. Corregir un cambio corrige los minutos; si el
  cálculo no alcanza, se anotan a mano.
- **Reglas por disciplina:** duración, titulares, cambios permitidos y si se puede volver a entrar. Cada partido copia las suyas.
- **Permiso aparte (`matches.edit`):** un ayudante puede mirar el plantel sin cargar partidos. El catálogo llega a 14 permisos.
- **Descartado:** guardar la formación como un JSON dentro del partido. Se perdía el control de que los jugadores sean del club.
- **Reintentos:** cada formulario lleva un `requestId`; si se corta la conexión y se vuelve a guardar, no se duplica el partido
  (hallazgo de Codex).
- **Totales por año calendario:** con las fechas de la temporada, un amistoso de febrero quedaba afuera.
- **Límite:** hace falta conexión para cargar. En una cancha sin señal hay que anotarlo y cargarlo después.
- **Verificación:** `lineup.test.ts`, `matches.integration.test.ts`, el test de aislamiento y el recorrido de navegador.
- **Asistente:** Claude. Pendiente de revisión por Codex y por el equipo.

---

## AID-078 · Mediciones de los jugadores

- **Pedido:** del dueño del producto (DT 3). Por ahora las ve solo el personal del club con permiso, no el socio ni su familia.
- **Decisión:** se empieza con **estatura y peso**, como propone la tarjeta. Pliegues y perímetros quedan para cuando un club
  diga cuáles usa.
- **Permiso propio (`measurements.manage`):** el dueño decide si carga el DT, el preparador físico o el nutricionista. La plantilla
  de director técnico **no** lo trae. El catálogo llega a 15 permisos.
- **Datos de menores:** los valores no van a la auditoría, las mediciones no se modifican y la app no calcula índices ni alertas.
- **Fechas y reintentos:** la última estatura y el último peso llevan cada uno su fecha, y reenviar una carga no la duplica
  (hallazgos de Codex).
- **Pendiente antes de usarlo con un club:** el criterio para datos de menores en el padrón, que tiene su propia tarjeta.
- **Verificación:** `measurements.integration.test.ts`, el test de aislamiento y el recorrido de navegador.
- **Asistente:** Claude. Pendiente de revisión por Codex y por el equipo.

---

## AID-080 · Antropometría, a cargo del nutricionista

- **Pedido:** del dueño del producto (DT 4). Definió que el nutricionista se ocupa de las mediciones y de la antropometría.
- **Decisión:** una plantilla «Nutricionista» y un permiso propio, `anthropometry.manage`. Ve y carga estatura, peso y antropometría
  de las categorías que le asigne el dueño. El catálogo llega a 16 permisos.
- **Qué se mide:** 8 pliegues, 6 perímetros, 3 diámetros, talla sentado y envergadura. La lista la propuso Claude a partir de lo
  habitual en antropometría deportiva: **falta que la confirme un nutricionista**. Cada toma guarda solo lo que se completó.
- **Datos de menores:** los valores no van a la auditoría, las tomas no se modifican y la app no calcula grasa, índices ni
  recomendaciones. No los ve el DT, salvo que el dueño le dé el permiso, ni el socio.
- **Queda afuera:** planes de alimentación, notas de seguimiento, alergias y restricciones. Estaban en la propuesta de la tarjeta,
  pero no en la definición del dueño.
- **Descartado:** sumar las medidas a `body_measurements`. Quien ve la estatura y el peso habría recibido también los pliegues.
- **Verificación:** `anthropometry.integration.test.ts`, `anthropometry.test.ts`, el test de aislamiento y el recorrido de navegador.
- **Asistente:** Claude. Pendiente de revisión por Codex y por el equipo.
