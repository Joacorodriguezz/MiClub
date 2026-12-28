# 12 — Estrategia de testing

**Fecha:** 2026-12-26 · **Base:** `development` @ `8aa43e3`
**Estado:** propuesta para discusión del equipo, escrita antes de integrar el MVP.

> **Qué hay hoy (2026-12-27).** Lo que sigue a esta nota describe el repo del 26/12: donde dice que no hay
> pagos online, que la sesión es de Supabase o que hay previews de Vercel, ya no vale.
>
> | Capa | Hoy |
> |---|---|
> | Unit | Vitest en el backend, `node:test` en el frontend; en cada PR |
> | Integración con Postgres | RLS, permisos, ledger, webhooks con proveedor simulado, login propio; en cada PR (`backend-ci.yml`) |
> | E2E | Playwright a 390 px contra `docker compose`, en CI (`e2e.yml`) |
> | Dependencias | `npm audit` de producción (`audit.yml`) |
> | Property-based, contrato de API, carga, DAST | No implementados |

> **Cómo se escribió este documento.** Se hizo leyendo el código, los tests, los workflows de CI y el
> doc 11 (`docs/11-traspaso-revision-development.md`, que no está en `development`: vive en el commit
> `6d28342` de la rama `Joacorodriguezz/repo-code-quality-review`). **No se ejecutó la suite** ni se levantó Postgres en esta
> sesión. Cuando un punto dice "falla" o "pasa", es una lectura del código, no un resultado de ejecución.
> Antes de usarlo como línea base hay que correr `npm test` y `npm run test:integration` con una base
> limpia y anotar el resultado real.

---

## 1. Objetivo y riesgos

El producto mueve plata de socios y guarda datos personales de menores y adultos. Por eso el testing
no se reparte parejo: se concentra donde un error cuesta más.

**Prioridad 1: dinero (ledger).** Un saldo que cambia sin explicación hace que el tesorero deje de
usar el producto (CLAUDE.md, regla 1). Un cargo duplicado o un pago aplicado dos veces es un incidente
con el club. Se testean los invariantes, no solo ejemplos.

**Prioridad 2: aislamiento entre clubes.** Un club que ve datos de otro es el peor incidente posible
para un SaaS multi-tenant. El aislamiento vive en RLS (regla 3), así que los tests tienen que pegarle
a Postgres real con el rol de runtime. Un test con mocks no prueba nada acá.

**Prioridad 3: idempotencia.** Reintentos de cliente, emisiones repetidas y webhooks de Mercado Pago
(duplicados, desordenados, o que nunca llegan) son el camino normal, no el excepcional.

**Prioridad 4: datos personales.** Ley 25.326. Logs, errores de Sentry y fixtures no pueden llevar
DNI, email, teléfono ni tokens.

**Prioridad 5: rendimiento de emisión.** Un período con cientos a miles de socios tiene que emitirse
dentro del límite de la transacción. Hoy no hay ningún test de volumen (ver §2 y §3).

Lo que **no** es prioridad ahora: cobertura de componentes visuales del frontend, pruebas de
accesibilidad automatizadas exhaustivas, y e2e del flujo completo de Mercado Pago (no hay código de
pagos online en `development`; eso va en PR #17, sin revisar).

---

## 2. Pirámide propuesta

| Capa | Qué se testea | Herramienta | Dónde corre | Bloquea PR |
|---|---|---|---|---|
| **Unit** | Funciones puras: `allocateFifo`, `chargeStatus`, dinero, fechas, scrubbing, parsing de DSN y de JWT | Vitest (backend ya usa). Frontend hoy usa `node:test` (ver §3); propuesta: migrar a Vitest, S | Local y CI (`npm test`) | Sí |
| **Property-based** | Invariantes de la asignación FIFO y del saldo derivado con secuencias aleatorias de cargos y pagos | `fast-check` sobre Vitest (dependencia nueva, justificada: los casos a mano no cubren combinaciones de montos y órdenes) | CI, dentro de `npm test`, con número de corridas fijo (ej. 200) y semilla logueada | Sí, una vez estable |
| **Integración con Postgres real** | RLS con rol de runtime, triggers de inmutabilidad, FKs compuestas, índices únicos, advisory locks, emisión e idempotencia, sesión y JWT con membresía real | Vitest con `vitest.integration.config.ts` (ya existe) + Prisma contra Postgres 16 | Local (Docker) y CI en cada PR (ya existe el service `postgres:16`) | **Sí. Es la capa más importante.** |
| **Contrato de API** | Forma de respuestas y códigos de error de cada endpoint; que el cliente y el servidor coincidan en nombres y tipos (montos como string de centavos, no number) | Supertest sobre `createApp` (ya se usa) + validación de respuestas con JSON Schema generado desde los tipos. Hoy **no hay especificación OpenAPI**: escribirla es S y habilita el resto | CI en cada PR (contra app en memoria + base) | Sí, cuando exista la especificación |
| **E2E de navegador** | Tres flujos: ingreso y restauración de sesión, cuenta corriente de una cuenta, registro de pago manual con su `Idempotency-Key` | Playwright (Chromium). Justificación: maneja bien dos ambientes (preview y local), trae trace y screenshots para depurar, y corre en el runner de GitHub sin costo de infraestructura | *(Histórico: ya no hay previews de Vercel; hoy corre contra `docker compose`.)* Smoke (1 test) en PR contra el preview de Vercel, **informativo** al principio. Suite completa en merge a `development` y nightly | No al principio; sí cuando el smoke sea estable 2 semanas seguidas |
| **Carga / volumen** | Tiempo de emisión de un período con N cuentas (300, 1.500, 5.000), concurrencia de emisión con pagos en paralelo, p95 de endpoints de cobranza | Script de integración en Vitest que llama directo a `issueBillingPeriod` (medición precisa del tiempo de transacción) + **k6** para la capa HTTP (thresholds nativos, scripts en JS) | Manual y nightly, contra Postgres efímero del job o un Postgres de staging dedicado. **Nunca** contra la base del ambiente de desarrollo | No. Umbral como alerta |
| **Seguridad (automatizada)** | Inyección, autorización por rol, firma de webhooks, replay, headers, PII en logs | Vitest + supertest (§8), más un escaneo DAST con OWASP ZAP baseline nightly contra el preview | PR (tests de API) y nightly (ZAP) | Tests de API: sí. ZAP: informativo |

**Nota sobre la proporción.** La base de la pirámide es chica a propósito: la lógica pura de dinero
cabe en pocos archivos. El peso real está en la capa de integración, porque ahí viven RLS, triggers y
locks, que son justamente los que los mocks no reproducen.

**Sobre el volumen.** El caso "cientos a miles de socios" se mide en cuentas por período. Un club
mediano de la región (a confirmar con el piloto, ver §10) puede tener 300 a 1.500 socios activos.
5.000 cubre el crecimiento a corto plazo y sirve como prueba de estrés, no como expectativa de uso.

---

## 3. Inventario de cobertura actual

Tests encontrados con `git ls-files | grep -E "test|spec"` sobre `development` @ `8aa43e3`.
**Requiere Postgres** = usa `DATABASE_URL` y `RUNTIME_DATABASE_URL`, corre en `npm run test:integration`.
**Sin base** = corre en `npm test` (config unit excluye `*.integration.test.ts`). Según convención y
config, no necesita base; no verificado ejecutándolos.

| Módulo | Tests existentes | Corre | Qué falta |
|---|---|---|---|
| **finance / allocation** | `allocation.test.ts`: 6 casos, incluido "nunca aplica más que lo disponible" | Sin base | Property tests (§4). Casos con `paidAt` empatados y cargos con el mismo `dueDate` |
| **finance / ledger y emisión** | `ledger.integration.test.ts` (507 líneas, 22 casos): emisión, reemisión, pagos parciales, saldo a favor, morosidad, inmutabilidad (runtime y dueño), tope de aplicaciones, RLS de lectura y escritura cruzada | **Requiere Postgres** | Emisión con volumen (§4, §9). Reemisión con saldo a favor ya aplicado (no debe aplicar dos veces). Emisión concurrente de dos llamadas sobre el mismo período. Verificación de que saldo derivado = SQL independiente |
| **finance / billing-periods** | Cubierto por `ledger.integration.test.ts` | **Requiere Postgres** | Transición de estados fuera de orden desde la API. Fecha de vencimiento fuera del mes del período (bug conocido, doc 11) |
| **payments / pago manual** | No hay test de integración de `recordManualPayment` con `Idempotency-Key`. `transfer-review.test.ts` prueba un módulo que **ninguna ruta usa** | Sin base (transfer-review) | Replay con misma clave y distinto `paidAt` o `notes` (bug `samePayment`, §4). Carrera de dos pagos con la misma clave |
| **payments / Mercado Pago, webhooks** | **Nada.** No hay código en `development` (vive en PR #17) | — | Todo. Se escribe antes de integrar (§8) |
| **Multi-tenant (tenant)** | `tenant.integration.test.ts` (13 casos): sin contexto falla cerrado, cruce de membresías y usuarios, alta/reasignación cruzada, baja lógica, contexto no sobrevive a la transacción, UUID inválido | **Requiere Postgres** | Matriz completa por tabla (§5). Usuario con membresía en dos clubes. Verificación automática de que toda tabla con `organization_id` tiene RLS forzado |
| **auth / JWT y sesión** | `accessToken.test.ts` (firma, emisor, audiencia, `exp`, HS256, service_role). `session.test.ts` (503 sin auth, 401/400 sin consultar base). `session.integration.test.ts` (cliente sin superuser, club ajeno, membresía dada de baja, rol de migraciones da 503) | Mixto: `session.integration` **requiere Postgres** | Permisos por rol (hoy solo `OWNER` y `ADMIN` en el enum): no existe `requireRole` (doc 11). Token con `aal` insuficiente |
| **Health y readiness** | `health.test.ts`, `ready.test.ts` (sonda, timeout, caché), `ready.integration.test.ts` (200 con runtime, 503 con superuser) | Mixto: integration **requiere Postgres** | Suficiente para ahora |
| **Infra: logs** | `logger.test.ts` (no copia email, nombre, DNI, token; redacta Bearer colado en el mensaje). `requestLog.test.ts` (club_id solo si es UUID) | Sin base | Cubrir también logs de pagos y de emisión (no deben llevar montos por socio) |
| **Infra: Sentry** | `sentry.test.ts` (DSN inválido, scrubbing de usuario, request y datos personales) | Sin base | DNI y teléfono no están cubiertos por el scrubbing (doc 11, bajo). Agregar casos |
| **CORS** | `cors.test.ts` (lista exacta, patrón para previews, headers en JSON mal formado) | Sin base | Preflight con origen malformado |
| **Utils: dinero y fechas** | `money.test.ts` (enteros, rechazo de decimales, sin pérdida al serializar). `dates.test.ts` (DATE sin correr de día, hoy en hora de Argentina) | Sin base | `pesos(-150)` da `"$ -1,-50"` (bug, doc 11). Property test del formateo |
| **Frontend: estado de cuenta** | `statement.test.ts` (cargos parciales, otra cuenta o moneda, centavos grandes) | Sin base (`node:test`) | Pantallas: cero tests de componentes ni de flujo. Ver §9 |
| **Frontend: observabilidad** | `dsn.test.ts` (espejo de los de backend) | Sin base | — |
| **Contrato de API** | No existe | — | Especificación y pruebas de contrato (§2) |
| **E2E** | No existe. No hay Playwright | — | Smoke y flujos (§2) |
| **Carga** | No existe | — | Emisión con volumen (§4, §9) |
| **Cobertura medida** | **No hay herramienta de cobertura instalada** (`@vitest/coverage-v8` no está en `devDependencies`) | — | Instalar y medir línea base (§7) |
| **Lint** | No hay ESLint ni Prettier en ningún paquete ni en CI (doc 11) | — | Agregar (S) antes de cualquier gate de estilo |

**Totales (archivos):** backend, 16 archivos de test; 4 de ellos requieren Postgres (`tenant`, `session`,
`ready`, `ledger`). Frontend, 2 archivos. El conteo de casos no se verificó ejecutando la suite.

**Precisión sobre doc 11.** El doc 11 dice que el test de aislamiento "no cubre charges, payments,
billing_periods ni payment_allocations". Eso ya no es exacto en `development`: `ledger.integration.test.ts`
tiene un bloque de RLS que prueba lecturas cruzadas de esas cuatro tablas y algunas escrituras
cruzadas. Lo que sigue faltando es la **matriz completa** (cada tabla × cada operación × cruce),
los UPDATE y DELETE cruzados explícitos, y el caso de usuario con dos membresías (§5).

---

## 4. Tests de invariantes del dinero

Cada invariante tiene: qué se afirma, qué test lo verifica y con qué datos. Los que hoy fallan se
marcan **rojo conocido**: se escriben primero, fallan, y se corrigen en un PR aparte.

### 4.1 Saldo derivado = cargos − aplicaciones

- **Afirmación:** para toda cuenta, `getAccountStatement` devuelve los mismos totales que una consulta SQL
  independiente `SUM(charges) − SUM(allocations)` y `SUM(payments) − SUM(allocations)`.
- **Test:** integración (Postgres) + property test.
- **Datos:** secuencia aleatoria con semilla fija de 1 a 40 operaciones (cargo, pago, emisión,
  reemisión), montos entre 1 y 500.000 centavos, fechas de pago en distintas horas de Buenos Aires,
  incluido el borde de medianoche (23:59:59 y 00:00:00 de Argentina).
- **Qué atrapa:** que alguien agregue un campo de saldo mutable, o que una aplicación se pierda.

### 4.2 Nada se edita: registros de dinero inmutables

- **Afirmación:** `UPDATE` y `DELETE` sobre `charges`, `payments`, `payment_allocations` fallan para el
  rol de runtime y para el dueño de las tablas. Un período emitido no vuelve a `OPEN`.
- **Test:** ya existe en `ledger.integration.test.ts` ("el rol de runtime no puede modificar…", "ni el
  dueño de las tablas…", "un período emitido no vuelve a abierto"). **Falta:** que la **corrección** por
  contraasiento sea la única vía: el test inserta un contraasiento y verifica que el saldo cambia y que
  el cargo original sigue igual. Depende de que exista el flujo (hoy está en la rama
  `feat/cobranza-contraasientos`, no en `development`).
- **Datos:** un cargo de noviembre con monto 1.500.000 centavos, un pago de 2.000.000 con una aplicación.

### 4.3 Sobreaplicación imposible

- **Afirmación:** la suma de aplicaciones de un pago nunca supera su monto; la de un cargo nunca supera
  su monto. La base lo rechaza aunque el código de aplicación tenga un bug.
- **Test:** ya existe (triggers `payment_allocations_check`: "la base rechaza aplicar más de lo que tiene
  el pago", "…lo que falta pagar del cargo"). **Falta:** carrera. Dos transacciones que aplican el mismo
  pago a dos cargos a la vez. Verificar que la suma final no supera el pago y que una de las dos falla
  limpiamente (no deja aplicación parcial).
- **Datos:** un pago de 100.000 y dos cargos de 100.000 cada uno, con 20 intentos paralelos.

### 4.4 Emisión idempotente

- **Afirmación:** emitir el mismo período dos veces, o dos veces en paralelo, deja exactamente un cargo por
  `(cuenta, período, tipo)`. El segundo llamado reporta `skippedCount` correcto.
- **Test:** ya existe la reemisión secuencial ("reemitir el período no duplica cargos"). **Falta:**
  paralelismo (dos `issueBillingPeriod` a la vez con 50 cuentas) y el caso de **saldo a favor**: una cuenta
  con pago previo y saldo a favor. Reemitir no debe aplicar ese saldo otra vez.
- **Datos:** 50 cuentas, 10 con pago previo de 80.000 y cuota de 100.000.
- **Por qué importa:** `allocateOpenBalance` se llama por cada cuenta con pagos al final de cada emisión
  (ver §9, bug de volumen). Si la segunda emisión vuelve a aplicar, el saldo a favor se consume dos veces.

### 4.5 Reintentos no duplican

- **Afirmación:** un pago con `Idempotency-Key` repetida:
  1. con los mismos datos devuelve el pago original, sin crear otro;
  2. con **cualquier** dato distinto (monto, cuenta, método, referencia, **fecha de pago**, **notas**) devuelve conflicto.
- **Test:** la parte 1 existe en el código pero **no está testeada**. La parte 2 **falla hoy** (**rojo conocido**):
  `samePayment` compara `accountId`, `amountCents`, `method` y `externalReference`, pero no `paidAt` ni `notes`.
  Un reintento con la misma clave y otra fecha devuelve 200 con el pago original, y el tesorero cree que
  registró una fecha que no quedó guardada.
- **Datos:** pago de 50.000 en efectivo, `paidAt` 2026-11-03 15:00 -03:00, clave UUID fija. Reintento con
  `paidAt` 2026-11-04 y con notas distintas.
- **Carrera:** dos requests paralelos con la misma clave → exactamente un pago. El lock de cuenta lo
  garantiza hoy; el test lo verifica.
- **Webhooks de Mercado Pago (futuro, §8):** el mismo evento dos veces produce un solo efecto; un evento
  con timestamp viejo o desordenado no revierte un estado más nuevo; si nunca llega, el job de
  reconciliación lo trae y produce el mismo efecto que el webhook.

### 4.6 Otros invariantes

| Invariante | Test | Estado |
|---|---|---|
| Montos son enteros positivos, sin decimales ni texto | `money.test.ts` | Existe |
| `pesos(-150)` formatea bien | Caso nuevo | **Rojo conocido** (doc 11) |
| Referencia externa de pago única por club | `ledger.integration` ("una referencia repetida se rechaza y no registra nada") | Existe |
| `dueDate` de un cargo cae dentro del mes del período | Caso nuevo en `billing-periods` | **Rojo conocido** (doc 11, "no se valida") |
| Morosidad es derivada: pagar la cuota la quita | `ledger.integration` ("cuota vencida e impaga está morosa") + caso de pago posterior | Parcial |
| Fechas: pago a las 23:59 de Buenos Aires cae en el día correcto, aunque UTC ya sea otro día | Caso nuevo en `dates` con `paidAt` de borde | Falta |

---

## Medición de la emisión de cuotas (2026-12-27)

`npm run measure:issue -- 300 1500 5000` (ver `backend/src/testing/measure-issue.ts`). Postgres 16 en Docker,
notebook de desarrollo (12 CPU), base local. Cada tiempo es una transacción completa de emisión, como la de
`POST /billing-periods/:id/issue`. «Saldo a favor»: 30 % de las cuentas con un pago adelantado que la emisión aplica.

| Cuentas | Camino | Cargos por período | Peor mes sin saldo | Con saldo a favor |
|---|---|---|---|---|
| 300 | por cuenta | 300 | 0,4 s | 0,5 s |
| 300 (563 socios) | por disciplina | ~860 | 0,5 s | 0,8 s |
| 1.500 | por cuenta | 1.500 | 0,8 s | 2,5 s |
| 1.500 (2.813 socios) | por disciplina | ~4.200 | 2,3 s | 4,1 s |
| 5.000 | por cuenta | 5.000 | 4,7 s | 5,5 s |
| 5.000 (9.375 socios) | por disciplina | ~14.100 | 12,2 s | 8,2 s |

Con el contenedor de la base limitado a **1 CPU**, los 5.000 dieron 4,1 / 6,9 s (por cuenta) y 11,2 / 9,9 s (por
disciplina): manda el ida y vuelta entre la API y la base, no la CPU de la base. **No se optimizó:** el peor caso
usa ~40 % de 30 s, y la ruta hoy permite 60 s (`ISSUE_TRANSACTION_TIMEOUT_MS`). No se midió contra Azure: con la
base en otro host la latencia por consulta es mayor, así que conviene repetir la medición ahí antes de sumar un
club de miles de cuentas. Si se acerca al límite, el primer paso es pasar la emisión a un trabajo de la cola.

---

## 5. Test de aislamiento multi-tenant

El test actual de `tenant.integration.test.ts` es bueno pero se hizo tabla por tabla a mano. La
propuesta es **una matriz generada**, para que una tabla nueva no pueda quedar afuera en silencio.

### 5.1 Meta-test: toda tabla con `organization_id` tiene RLS forzado

Antes de la matriz, un test que consulta `information_schema.columns` y `pg_class.relrowsecurity` /
`relforcerowsecurity`:

- **Afirma:** toda tabla con columna `organization_id` tiene RLS habilitado **y** forzado, y tiene al menos
  una política. Si aparece una tabla nueva que no está en la lista de la matriz, el test falla.
- **Por qué:** es el único control que no depende de que el autor de la migración se acuerde.

### 5.2 Matriz por tabla

Operaciones con el contexto del club **B** sobre filas del club **A**. Se espera cero filas o error de RLS
(`permission denied`, `row-level security`, o `inexistente` del trigger).

| Tabla | SELECT | INSERT cruzado | UPDATE cruzado | DELETE cruzado | FK / referencia cruzada | Estado |
|---|---|---|---|---|---|---|
| `organizations` | Existe: "un club solo ve su propia organización" | — (no hay alta desde el rol de runtime) | Existe: "no puede modificar la organización del club B" | Falta explícito | — | Parcial |
| `organization_memberships` | Existe: membresías de B devuelven 0 | Existe: "no puede crear una membresía en el club B" | Existe: "no puede reasignar su membresía a un usuario ajeno"; "sí puede cambiar el rol de sus propias" | Existe: "el rol de runtime no puede borrar" (mismo club) | Existe: "no puede sumarse a un usuario ajeno" | Casi completo. Falta DELETE cruzado |
| `users` | Existe: "solo ve a los usuarios que son miembros suyos" | — (sin alta) | Falta | Falta | — | Parcial |
| `billing_periods` | Existe (en ledger) | Existe: "no puede emitir cargos en un período del club A" | **Falta** | **Falta** (runtime sin DELETE, pero no probado en contexto cruzado) | Existe: `issueBillingPeriod` con período ajeno da 404 | Parcial |
| `charges` | Existe (en ledger) | Existe: intento con `organizationId` de A desde contexto B → RLS | **Falta explícito** (runtime sin UPDATE) | Falta explícito | Existe: FK compuesta, periodo de otro club → `P2003` | Parcial |
| `payments` | Existe (en ledger) | **Falta** (pago con `organizationId` de A desde B) | Falta | Falta | Existe: pago de B no aplicable a cargo de A (vía allocation) | Parcial |
| `payment_allocations` | Existe (en ledger) | Existe: "no puede aplicar un pago suyo a un cargo del club A" | Falta | Falta | Existe: pago y cargo del mismo club (trigger) | Parcial |

**Tabla de cuentas (`accounts`):** no existe. `accountId` es un UUID sin FK en `charges`, `payments` y
`payment_allocations`. Hoy el aislamiento de cuenta depende solo de filtrar por `organizationId` en cada
consulta. Ver el caso de advisory lock en §5.3. Cuando exista la tabla (doc 11, "tabla `accounts` con FK
compuesta"), agregar fila a la matriz.

### 5.3 Casos que no son de una tabla

1. **Usuario con membresía en dos clubes.** Hoy no hay ningún test con un mismo `userId` en A y B; los
   seeds usan un usuario por club. Casos:
   - Con contexto A, `GET /session` devuelve **solo** la membresía de A, aunque el usuario tenga la de B.
   - Con rol OWNER en A y ADMIN en B (o membresía dada de baja en B), una escritura en B debe fallar según la
     matriz de autorización de §8, y una en A pasa. Hoy el enum tiene solo esos dos roles; si se agrega un
     rol de solo lectura, agregarlo acá.
   - Un JWT válido de ese usuario con `X-Organization` = B, si la membresía de B está dada de baja, da 403
     aunque la de A esté activa. Es el caso de "membresía dada de baja" extendido a dos clubes.
   - Después de una request con contexto A y otra con B en la misma conexión del pool, la segunda no ve
     nada de A (extiende "el tenant y el rol no sobreviven a la transacción").
2. **Mismo `accountId` en dos clubes.** `lockAccount` usa `pg_advisory_xact_lock(hashtextextended('ledger:' || accountId))`,
   **sin `organizationId`**. Dos clubes con el mismo UUID de cuenta comparten lock. No es una fuga de datos,
   pero sí un acoplamiento entre tenants (uno bloquea al otro) y el test debe afirmar que los resultados son
   independientes. Propuesta: la clave del lock debe incluir `organizationId`. Test: dos emisiones paralelas
   con el mismo `accountId` en A y B, ninguna espera a la otra más de un umbral.
3. **Cuenta de otro club sin FK.** Hoy un cargo puede referenciar un `accountId` que pertenece a otro club,
   porque no hay FK a `accounts`. Test: "no se puede cargar a una cuenta de otro club". **Rojo conocido** hasta
   que exista la tabla `accounts` con FK compuesta.

### 5.4 Pruebas de la sesión y el JWT

Ya existen (`accessToken.test`, `session.integration`). Falta: token de un usuario sin membresía, token
con `sub` de otro usuario (no hay forma de suplantar por header), y `X-Organization` con mayúsculas o
espacios (debe rechazarse como UUID inválido, no normalizarse en silencio).

---

## 6. Datos de prueba

### 6.1 Principios

- **Nunca datos reales.** Ni un padrón de un club, ni un Excel de prueba copiado de uno real, ni un
  DNI de una persona conocida. Esto aplica a fixtures, snapshots, seeds, capturas de pantalla de
  demo y logs de CI. Es Ley 25.326, y además el padrón real llega al producto recién en el piloto.
- **Sintéticos y reconocibles como tales.**
  - Emails en dominio reservado: `@test.invalid` (RFC 2606; nunca resuelve).
  - Teléfonos: formato válido pero ficticio (`+54 9 11 5555-XXXX`, bloque de ficción).
  - DNI: formato válido pero ficticio, con un prefijo fijo (ej. `99.xxx.xxx`) y marcado como ficticio en el
    propio fixture. Ningún DNI de prueba sale de un padrón ni de una persona conocida.
  - Nombres: generados con semilla (`@faker-js/faker` con `locale: 'es'`, seed fijo). Sin nombres de
    personas públicas ni de socios conocidos.
- **Reproducibles.** Toda generación lleva una semilla que se imprime al inicio del test. Si un test
  falla, la semilla reproduce el mismo dataset.
- **Aislados por corrida.** Los tests de integración ya usan un `suffix` aleatorio por corrida
  (`randomUUID().slice(0, 8)`). Se mantiene: permite correr en paralelo contra la misma base.

### 6.2 Fixtures pequeños (para unit e integración)

Un módulo `backend/test/fixtures/` con builders tipados (`aCuenta()`, `aPago()`, `aCargo()`), con
valores por defecto razonables y overrides explícitos. Los tests escriben solo lo que importa para su
caso. Ejemplo de uso esperado: `aPago({ amountCents: 50_000n, paidAt: enAR('2026-11-03 15:00') })`.

### 6.3 Volumen falso

**Generador de padrón sintético**, un script en `backend/scripts/seed-volumen.ts` (no se ejecuta en CI
salvo en el job nightly):

- Parámetros: `--socios 300|1500|5000`, `--meses 12`, `--semilla N`.
- Distribución: 15 % de cuentas con grupo familiar (2 a 4 socios por cuenta), 30 % con al menos un
  pago tardío, 10 % con saldo a favor, 5 % con pagos parciales de cuotas anteriores, 2 % con referencias
  externas repetidas en otro club (para probar unicidad por club).
- Inserción por lotes: `createMany` en bloques de 1.000 filas, o `COPY` si el lote supera 50.000.
  Medir: un padrón de 5.000 cuentas × 12 meses es del orden de 60.000 cargos y decenas de miles de pagos.
- **Nunca** se corre contra una base con datos reales. El script exige un `DATABASE_URL` cuyo nombre
  contenga `test` o `staging-volumen`, y falla si no.

### 6.4 Archivos del importador (IA-1)

El importador necesita Excels "sucios": encabezados con tildes y espacios, celdas combinadas, filas
vacías, DNI duplicados, montos con separador de miles, fechas en tres formatos, codificación Windows-1252.
Se generan con el mismo generador a partir de una plantilla de columnas. **No** se guardan archivos
`.xlsx` o `.csv` de prueba en el repo; se generan en el test. Un check de CI rechaza `*.xlsx` y `*.csv`
dentro de `**/fixtures/**` salvo que estén en una lista de excepciones revisada.

---

## 7. Gates de CI

### 7.1 Qué bloquea un PR

Hoy `backend-ci` ya corre typecheck, build, `npm test`, migraciones, drift check de Prisma y el test de
aislamiento. `frontend-ci` corre `npm test` y `npm run build`. La propuesta suma:

| Gate | Estado hoy | Propuesta | Bloquea |
|---|---|---|---|
| `prisma validate` | Existe | Mantener | Sí |
| Typecheck backend | Existe | Mantener. **Agregar** typecheck del frontend (los tests del frontend no se tipan: `tsconfig` excluye `*.test.ts`) | Sí |
| Build | Existe | Mantener | Sí |
| Unit (`npm test`) | Existe (backend y frontend) | Mantener | Sí |
| Integración con Postgres (incluye aislamiento) | Existe en `backend-ci` | Mantener, y agregar la matriz (§5) y el meta-test | **Sí** |
| Drift `schema.prisma` vs migraciones | Existe | Mantener | Sí |
| Lint y formato | **No existe** | Agregar ESLint y Prettier, con reglas mínimas. Primero informativo una semana, después bloqueante | Sí, después de la semana informativa |
| Auditoría de dependencias | **No existe** (doc 11: vulnerabilidades altas y críticas) | `npm audit --omit=dev --audit-level=high` **informativo** hasta limpiar lo actual; después bloqueante para runtime. Dev-only, informativo siempre | Sí, después de limpiar |
| Cobertura | **No existe** | Ver §7.2. Informativa al principio | No, al principio |
| Smoke E2E | No existe | Un test, contra el preview | No, al principio |
| Contrato de API | No existe | Bloqueante cuando exista la especificación | Sí, después |
| Carga | No existe | Nightly, con alerta si el p95 de emisión supera el umbral | No |
| ZAP baseline | No existe | Nightly, informativo | No |

**Permisos y pins.** El doc 11 señala que los workflows no declaran `permissions:` en backend y no fijan
actions por SHA. Antes de sumar gates conviene agregar `permissions: contents: read` en `backend-ci`. Es S.

**Un detalle que cambia la estrategia.** Si un secret falta, `deploy-api` sale con `exit 0` y el check
queda verde (doc 11). Eso no es un gate de testing, pero un "verde" que no desplegó puede confundir al
equipo sobre qué está probado. Propuesta: en `development` que falle en vez de salir en verde.

### 7.2 Cobertura: umbrales propuestos y por qué

**No fijamos un número global hoy.** Primero hay que medir la línea base, porque sin medirla cualquier
número es arbitrario y el gate se vuelve un juego.

- **Global, ratchet:** la cobertura de líneas no puede bajar del valor medido al implementar el gate.
  Justificación: evita regresiones sin imponer un número que no refleje la madurez del código. Tolerancia 0.
- **`modules/finance/**` y `modules/payments/**`:** propuesta de **90 % de líneas y 85 % de ramas**, a
  confirmar después de medir. Justificación: es lógica de dinero y chica (asignación, ledger, emisión,
  pagos manuales). Las ramas que importan son las de error y reintento (conflicto por clave repetida,
  cuenta de otro club, período cerrado); son las que se olvidan y las que se rompen primero. El umbral
  de ramas pesa más que el de líneas por eso.
- **Excluidos de cobertura:** cliente Prisma generado, `server.ts`, configuración y archivos de arranque.
  Incluirlos infla el número sin proteger nada.
- **Frontend:** sin umbral por ahora. Priorizar tests de lógica (`statement`, sesión) antes de medir
  componentes.

**La cobertura no es el criterio de calidad.** El gate real son los invariantes de §4 y la matriz de §5.
Un 95 % sin esos tests no protege el dinero.

---

## 8. Pruebas de seguridad

| Área | Qué probar | Automatizable hoy | Cómo |
|---|---|---|---|
| **Inyección SQL** | Parámetros de UUID, montos, búsquedas. Uso de `$queryRawUnsafe` / `$executeRawUnsafe` solo en lugares permitidos | **Sí** | Test de API con payloads típicos (`' OR 1=1 --`, `'; DROP`, UUID con comillas). Regla de lint o `grep` en CI que falle si aparece `Unsafe` fuera de una lista. `tenant.ts` ya usa `$executeRawUnsafe` con una constante, eso pasa; el resto no |
| **Inyección y XSS en datos importados** | Nombres de socio con `<script>`, fórmulas de Excel (`=HYPERLINK(...)`) | **Sí** (cuando exista el importador en `development`) | Fixture de §6.4 con esos valores; test de que se guardan como texto y se muestran escapados |
| **Autorización por rol** | OWNER y ADMIN: quién puede emitir, registrar pagos, cambiar roles | **Parcial.** Hoy no hay `requireRole` (doc 11: OWNER y ADMIN tienen los mismos permisos). Escribir la matriz ahora como tests **en rojo** y dejarlos marcados `todo` hasta que exista el middleware | Matriz rol × endpoint × resultado esperado, tabla-driven |
| **Autoascenso de rol** | ADMIN no puede cambiar su propio rol ni el de un OWNER | **Sí, como rojo conocido** (doc 11: `UPDATE(role)` en la migración `init_tenancy`) | Test de API con token de ADMIN |
| **2FA / `aal`** *(histórico: el login es propio y el segundo factor es opcional)* | Token sin `aal2` no accede a acciones de OWNER | **Parcial** (requiere flujo de Supabase con MFA) | Token de prueba con y sin `aal`. La parte de MFA real, manual |
| **Webhooks con firma inválida** | Firma ausente, firma mal calculada, cuerpo alterado, secret de otro ambiente | **No**, porque el handler no existe. Escribir los tests **antes** de integrar MP | Fixtures firmados con un secret de prueba; esperado 401 y cero escrituras al ledger |
| **Replay** | Mismo evento firmado dos veces (un efecto); evento firmado con timestamp fuera de ventana (rechazado) | **No**, mismo motivo | Mismo harness que la firma |
| **Desorden** | Evento "pagado" llega antes que "creado"; estado final correcto | **No**, mismo motivo | Secuencias permutadas |
| **Reconciliación** | Pago que MP confirma y el webhook nunca trajo; el job lo aplica una sola vez | **No**, mismo motivo | Mock de la API de MP como fuente de verdad, con el mismo `paymentId` |
| **Token en logs** | Ningún log de pagos ni de auth contiene tokens de MP ni JWT | **Sí** (ya hay `logger.test`) | Extender con tokens de muestra de formato real pero falso |
| **PII en logs y Sentry** | DNI, email, teléfono, nombre | **Parcial** (email y nombre ya; DNI y teléfono no) | Agregar casos al scrubbing y al logger |
| **Headers y CORS** | `X-Powered-By` ausente, `Content-Security-Policy` en el frontend, CORS con origen no listado | **Sí** (cuando estén implementados) | Test de API para headers; ZAP baseline para el resto |
| **Rate limiting** | Límite por IP y por usuario en login y en endpoints de escritura | **Sí**, cuando exista | Test de carga corto con k6 y aserción de 429 |
| **Dependencias** | Vulnerabilidades conocidas | **Sí**, con `npm audit` (§7.1) | Gate informativo |
| **Penetración manual** | Lógica de negocio: cruces de flujo, OAuth de MP con `state`, abuso de la emisión | **No**, requiere humano | Revisión antes de la defensa y antes de datos de un club real. Se documenta en AI-DECISIONS o en un registro de seguridad, no como test |

**Qué se puede automatizar ya:** inyección, PII en logs, autoascenso, headers, CORS, dependencias,
matriz de autorización (en rojo hasta que exista el middleware). Son Vitest y supertest, S a M.

**Qué no se puede automatizar todavía:** todo lo de Mercado Pago (firma, replay, desorden,
reconciliación) hasta que exista el código. Escribir esos tests antes que la integración es la única
forma de que no lleguen en blanco. Esto es L y tiene que estar antes de conectar una cuenta real de MP.

---

## 9. Plan por etapas

Fecha de referencia: muestra de febrero de 2027. Hoy estamos a fines de diciembre de 2026. El
calendario académico de [doc 10](10-entrega-academica.md) (28/09, 09/11, 30/11) figura como vencido en
el doc 11; ver la pregunta abierta §10.1.

### Etapa 0 — Esta semana (S, 1 a 2 días)

1. Correr la suite real (`npm test`, `npm run test:integration`) con una base limpia y registrar el resultado. Es la línea base.
2. Escribir los **rojos conocidos** como tests que fallan y marcarlos explícitamente (`it.fails` o `todo` con
   referencia al bug): `samePayment` con `paidAt` distinto, `pesos(-150)`, `dueDate` fuera de mes.
3. Agregar `permissions: contents: read` a `backend-ci` y el fail-closed en `deploy-api` si faltan secrets en `development`.

### Etapa 1 — Antes de la muestra de febrero (M a L, unas 6 semanas con equipo part-time)

Orden por riesgo, no por facilidad:

1. **Corregir `samePayment` y la validación de `dueDate`**, con sus tests en verde. (S)
2. **Meta-test de RLS y matriz de aislamiento** (§5), con el caso de usuario en dos clubes. (M)
3. **Emisión con volumen.** Generador de padrón (§6.3), prueba de emisión con 300, 1.500 y 5.000 cuentas
   midiendo el tiempo de la transacción. Si supera el timeout de Prisma (5 s por defecto), corregir:
   - dividir la asignación de saldo a favor en una consulta SQL set-based en lugar de N llamadas, **o**
   - timeout explícito solo para esa operación, con medición. (M)
   - Hipótesis, no medida: `allocateOpenBalance` hace un lock y dos `findMany` por cuenta con pagos, dentro
     de una sola transacción interactiva. Con DB remota, 1.000 cuentas con pagos pueden pasar de 5 s. El
     test lo confirma o lo descarta.
4. **Property tests de `allocateFifo` y del saldo derivado** (§4.1, §4.3). (S)
5. **Carrera de pagos y emisiones** (§4.3, §4.4, §5.3.2: lock sin `organizationId`). (M)
6. **Migrar frontend a Vitest** y tipar los tests. (S)
7. **Lint y formato** en ambos paquetes, informativos una semana. (S)
8. **Smoke de Playwright** *(hecho de otra forma: `e2e.yml` contra `docker compose`)* contra el preview de Vercel: login, cuenta corriente, pago manual. Informativo en PR. (M)
9. **Cobertura instalada y línea base medida.** Gate informativo. (S)

### Etapa 2 — Después de la muestra (M a L)

1. **Tests de Mercado Pago escritos antes de la integración:** firma, replay, desorden, reconciliación (§8). Bloqueantes desde su primer PR. (L)
2. **Especificación OpenAPI y contrato de API** como gate. (M)
3. **Carga nightly con k6** y alerta sobre el p95 de emisión. (M)
4. **ZAP baseline nightly** contra el preview. (S)
5. **Suite completa de Playwright** en merge a `development`. (M)
6. **Matriz de autorización por rol** (en rojo hasta el middleware, luego verde). (M)
7. **Cobertura ratchet bloqueante** y umbrales de §7.2 cuando haya línea base. (S)
8. **Contraasientos** con sus tests de inmutabilidad y saldo, cuando se integre la rama. (S)

**Esfuerzo total aproximado:** Etapa 0 y Etapa 1 son del orden de un integrante a tiempo parcial durante
seis semanas, asumiendo que el módulo de cobranza ya está estable. Si el equipo tiene 3 o 4 personas
y el reparto de M1 a M4 del doc 10 se respeta, cada gate tiene dueño.

---

## 10. Preguntas abiertas

1. **Calendario.** ¿La cátedra cambió las fechas de checkpoint y defensa? El doc 10 las tiene como
   28/09, 09/11 y 30/11, y el doc 11 las marca como vencidas. La etapa 1 depende de una fecha real.
2. **Nombre de la columna de tenant.** El código usa `organization_id`; CLAUDE.md regla 3 dice `club_id`.
   ¿Renombramos en la base (migración) o actualizamos CLAUDE.md y el doc 02? Hasta decidirlo, este documento
   usa `organization_id` para las tablas y "club" para el concepto de dominio.
3. **Tamaño del piloto.** ¿Cuántos socios activos tiene el club candidato? Define el volumen objetivo de
   emisión (300 o 1.500 es distinto a 5.000).
4. **Dónde se mide la carga.** ¿Hay una base de staging dedicada? Hoy el ambiente de `development` es el
   único y migra en cada push (doc 11). No debe usarse para carga.
5. **Presupuesto de CI.** Playwright en cada PR y k6 en nightly consumen minutos de GitHub Actions. ¿Cuál es
   el plan del repo y cuántos minutos hay disponibles?
6. **Frontend con Vitest.** ¿Aceptamos migrar los tests del frontend de `node:test` a Vitest, para tener una
   sola herramienta, un solo config y cobertura unificada?
7. **Tests en rojo en `development`.** ¿Se aceptan `it.fails` o `todo` mergeados mientras se corrige el bug, o
   cada bug se arregla antes de su test? Propuesta: aceptar `it.fails` con referencia a un issue, y exigir que
   se convierta en test normal en el PR que lo corrige.
8. **Umbrales de cobertura.** ¿Aprobamos el enfoque de §7.2 (ratchet global, 90/85 en `finance` y `payments`
   tras medir)? Requiere la línea base del punto 0.
9. **Datos personales en CI.** ¿Los logs de CI y los artefactos de Playwright (trace, screenshots) pueden
   contener datos de prueba con formato de DNI? Propuesta: los fixtures son sintéticos y el trace se borra a
   los 7 días.
10. **Sandbox de Mercado Pago.** ¿Quién tiene las credenciales de sandbox y cómo se inyectan en CI sin pasar
    por logs? Bloquea la etapa 2, punto 1.
11. **Registro de IA.** Esta estrategia se escribió con asistencia de IA y llega a `development` como
    documento de diseño. CLAUDE.md exige una entrada en [AI-DECISIONS.md](../AI-DECISIONS.md). **Esa entrada
    la carga el equipo**, porque el agente que escribió este documento no puede editar ese archivo en esta tarea.
12. **Doc 11.** Este documento se apoya en el doc 11, que no está en `development` (está en el commit
    `6d28342` de otra rama). Hay que mergearlo o mover la referencia.
