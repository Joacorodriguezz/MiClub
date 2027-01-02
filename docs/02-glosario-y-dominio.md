# 02 — Glosario y modelo de dominio

Este documento es la fuente de verdad del vocabulario. Si el código usa una palabra
que no está acá, o la usa con otro sentido, el código está mal.

## Glosario

| Término | Definición precisa | Confusión frecuente |
|---|---|---|
| **Club** | El tenant. Toda fila del sistema pertenece a uno. | — |
| **Socio** | Persona física con vínculo asociativo al club. | No es un usuario del sistema. La mayoría de los socios nunca se loguea. |
| **Usuario** | Cuenta con credenciales que opera el sistema. | Un usuario puede administrar varios clubes. Un socio puede no tener usuario. |
| **Categoría** (de socio) | Tipo de socio: clasificación del vínculo con el club (activo, cadete, vitalicio, adherente, jubilado). Junto con la disciplina determina el precio. | **No es la categoría deportiva.** "Categoría" a secas siempre es el tipo de socio. El precio **no** vive en la categoría, vive en el historial de precios. |
| **Disciplina** | Actividad deportiva o social que ofrece el club (fútbol, vóley, natación). Un club tiene una o varias. Cada disciplina genera sus propios cargos. | No es la categoría. Un socio puede practicar varias disciplinas a la vez. |
| **Categoría deportiva** | Subdivisión de una **disciplina** por edad (prenovena, sub-12, "la 2012"). **Se deriva**: depende de la fecha de nacimiento del socio, de la **liga** y de la **temporada**. Sirve para filtrar y armar planteles. | No es la categoría de socio. No es un dato del socio ni cambia a mano: cambia sola cada año porque la tabla de equivalencias se corre. No determina el precio por sí sola. |
| **Plantel** | Los jugadores de una **categoría deportiva** de una **liga**, hoy. Es lo que ve un director técnico (**DT**) y lo que el dueño le asigna. | No es una lista que se carga: sale de las inscripciones y la edad. Ver un plantel no da acceso al padrón, las deudas ni los pagos. |
| **Partido** | Lo que jugó un **plantel**: rival, fecha, resultado, quiénes fueron y los cambios. Guarda las reglas con las que se jugó. | Los minutos de cada jugador no se cargan: se calculan con los cambios, y se pueden corregir. |
| **Medición** | Estatura y peso de un jugador en una fecha, con quién la tomó. Lleva un permiso propio. | No se cambia: si está mal se anula y se carga otra. |
| **Toma antropométrica** | Pliegues, perímetros, diámetros y longitudes de un jugador en una fecha. La carga el **nutricionista**, con un permiso propio. | No es un plan de alimentación ni un diagnóstico: la app guarda lo medido y no calcula nada. |
| **Liga** | Competencia donde juega el club en una disciplina (liga local, federación). Define el nombre de las categorías y qué años de nacimiento cubre cada una. | Una disciplina puede tener varias ligas. La prenovena es la clase 2005 en una liga y la 2006 en otra. |
| **Temporada** | Período de competencia sobre el que rige una tabla de equivalencias. | Si coincide con el año calendario está abierto (ver preguntas abiertas). |
| **Equivalencias de categorías** | Tabla `(liga, temporada, nombre de categoría, año o rango de nacimiento)`. De ahí sale la categoría deportiva de cada inscripción. | No se edita socio por socio. |
| **Inscripción** | Vínculo socio ↔ disciplina y liga, con fechas de alta y baja. Su categoría deportiva se deriva; opcionalmente lleva una excepción manual. | No es el alta en el club: se puede ser socio sin ninguna inscripción. |
| **Posición** | Texto corto opcional de una inscripción. Depende de la disciplina y se puede corregir con la inscripción abierta o cerrada; el cambio queda auditado. | No pertenece al socio: una persona puede tener otra posición en otra disciplina. |
| **Contacto de cuenta** | Teléfono y email de `Account`; es el contacto usado para avisos de deuda y pagos. | No se reemplaza por el contacto propio de una persona. |
| **Contacto propio** | Teléfono y email opcionales de `Person`. Se conservan aunque cambie cuántas personas comparten la cuenta. | Si está sola, se muestra únicamente el contacto de cuenta; si comparte, se ven ambos. |
| **Contacto de emergencia** | Nombre, vínculo y teléfono opcionales de `Person`; nombre y teléfono se cargan juntos. | Dato de un tercero: solo se devuelve en la ficha, nunca en listas, avisos, CSV ni carnet; la actividad general dice solo que cambió. |
| **Cuenta corriente** | Unidad de facturación. Contra ella se emiten cargos y se aplican pagos. | **No es lo mismo que socio.** Un grupo familiar es una sola cuenta con varios socios. |
| **Período** | Mes de devengamiento (`2026-08`). Tiene estado propio. | No es "la fecha del pago". |
| **Cargo** | Deuda generada: qué se debe, por qué, cuándo vence. Inmutable. | ≠ cuota. La cuota mensual es *un tipo* de cargo. |
| **Cuota** | El cargo recurrente mensual de una inscripción (siempre tiene disciplina). Una actividad gratuita es una cuota de monto cero. | Coloquialmente la gente dice "cuota" a todo cargo. En el código, no. |
| **Pago** | Dinero efectivamente recibido. Inmutable. | Un pago puede no estar asignado a ningún cargo todavía. |
| **Aplicación** | Vínculo pago ↔ cargo por un monto. Permite pagos parciales y pagos que cubren varios cargos. | — |
| **Saldo a favor** | Pago recibido sin cargo al cual aplicarlo. | No es un cargo negativo. |
| **Adelanto** | Parte de un pago reservada para la cuota de un mes y concepto que todavía no se emitió. | No se paga «de más»: se adelantan cuotas. |
| **Emisión** | Acto de generar los cargos de un período para todas las cuentas activas. | Es un evento con fecha y responsable, no un cron invisible. |
| **Mora** | Estado de una cuenta con cargos vencidos e impagos. | El **recargo** por mora es un cargo aparte, no una modificación del cargo original. |
| **Ajuste** | Reducción autorizada de lo que se debe de un cargo: descuento por dos disciplinas, precio hermano, beca (total o parcial) o bonificación. Se registra como asiento aparte, visible en el ledger, con motivo y autor. | No se edita el cargo ni el precio base. |
| **Baja** | Fin del vínculo asociativo. Deja de generar cargos. | No borra al socio ni su historia. La baja de **una disciplina** cierra solo esa inscripción: el socio sigue. |
| **Permiso** | Capacidad puntual que el owner del club le asigna a una persona (ver padrón, cargar pagos, anular, emitir, descuentos y becas, configuración y otras; son 12). | No es un rol fijo: cada persona entra con su cuenta y el owner decide qué puede hacer. |

## Las cuatro sutilezas que definen el modelo

Cada una parece un detalle y en realidad es una decisión de arquitectura:

### 1. La unidad de cobro es la cuenta, no el socio

Los clubes cobran **por grupo familiar**: el padre paga una cuota que cubre a tres
hijos, y quiere un solo link, un solo recordatorio y un solo comprobante. Si el
modelo emite cargos por socio y sumás después, todo lo demás (notificaciones,
links de pago, estado de deuda, débito automático) se te complica en cascada.

```
cuenta (1) ──< socio (N)     ← la cuenta tiene un titular/pagador
cuenta (1) ──< cargo (N)
cuenta (1) ──< pago  (N)
```

Un socio individual = una cuenta con un solo socio. Modelo uniforme, sin casos especiales.

> **Costo de no hacerlo desde el día 1:** retrofitear "grupo familiar" sobre un
> sistema que factura por socio implica migrar el ledger entero. Es de las pocas
> cosas que conviene sobre-diseñar al principio.

### 2. Los precios tienen historia, y el cargo guarda una foto

En Argentina la cuota cambia varias veces al año. Se necesitan **las dos cosas**:

- `precios_categoria (club_id, categoria_id, disciplina_id, monto, vigente_desde)` — para saber qué cobrar al emitir.
  El precio depende del **tipo de socio y de la disciplina**: el cadete de fútbol y el
  cadete de vóley pueden pagar distinto.
- `cargo.monto` congelado al momento de la emisión — para que un cargo de marzo
  siga diciendo lo que decía en marzo, aunque el precio haya cambiado cinco veces.

Un `cargo` que lee el precio actual en tiempo de consulta es un bug de auditoría.

### 3. El estado de deuda se calcula, no se guarda como verdad

`al_dia | moroso` es una **proyección** del ledger, no un campo que alguien edita.
Se puede cachear (columna desnormalizada + recálculo por evento o por job), pero
la fuente de verdad siempre es la suma de cargos menos aplicaciones.

Corolario: el control de acceso por QR (fase 2) consulta esa proyección. Si el
estado fuera editable a mano, el portero dejaría entrar a quien no debe y nadie
podría explicar por qué.

### 4. Nada se corrige mutando: se corrige asentando

| Situación real | Solución incorrecta | Solución correcta |
|---|---|---|
| El tesorero cargó mal un monto | `UPDATE cargo SET monto=...` | Anular el cargo (estado `anulado`) y emitir uno nuevo |
| Se le perdona el mes a un socio (beca total) | Borrar el cargo | Ajuste de tipo `beca` sobre el cargo |
| Se aplica recargo por atraso | Sumar al cargo original | Cargo nuevo de tipo `recargo` |
| Se cargó un pago que no existió | Borrar el pago | Contraasiento: pago de reversión |

## Entidades

```
clubes
  └─ configuracion_club        (día de vencimiento, política de mora, prorrateo, moneda)
  └─ usuarios_club             (usuario × club; cuenta propia con mail y contraseña)
       └─ permisos_usuario     (usuario_club_id, permiso)   ← los asigna el owner; cambios auditados
  └─ categorias                (tipo de socio: activo, cadete, vitalicio…)
  └─ disciplinas               (club_id, nombre, activa)
       └─ ligas                (club_id, disciplina_id, nombre)
            └─ equivalencias_categoria (club_id, liga_id, temporada, nombre, nacimiento_desde, nacimiento_hasta, estado borrador|confirmada)
       └─ precios_categoria    (club_id, categoria_id, disciplina_id, monto, vigente_desde)   ← historial
  └─ cuentas                   (unidad de facturación; titular_socio_id)
       └─ socios               (persona; categoria_id, fecha_nacimiento, estado, fecha_alta, fecha_baja)
            └─ inscripciones   (socio_id, disciplina_id, liga_id, desde, hasta, equivalencia_excepcion_id?, motivo_excepcion?)  ← un socio, N disciplinas
       └─ cargos               (periodo, tipo, disciplina_id, concepto, monto, vencimiento, estado)  ← disciplina_id obligatorio en la cuota
            └─ ajustes_cargo   (cargo_id, tipo, monto, motivo, usuario_id, creado_at)   ← descuentos, hermano, becas; inmutables
       └─ pagos                (monto, medio, fecha, referencia_externa, estado)
            └─ aplicaciones_pago (pago_id, cargo_id, monto)
  └─ periodos                  (anio, mes, estado, emitido_por, emitido_at)
  └─ integraciones_pago        (credenciales cifradas; una por club y proveedor, una activa)
  └─ eventos_webhook           (idempotencia + auditoría de notificaciones)
  └─ auditoria                 (quién, qué, cuándo, antes/después)
```

## Máquinas de estado

**Socio**
```
              ┌──────────► suspendido ──┐
              │                         │
  alta ──► activo ◄────────────────────┘
              │
              └──────────► baja        (terminal; conserva historia)
```
`moroso` **no** es un estado del socio: es una propiedad derivada de su cuenta.

**Cargo**
```
pendiente ──► parcial ──► pagado
    │            │
    ├────────────┴──► anulado     (por error de emisión)
    └──► bonificado               (perdón total autorizado)
```

**Pago**
```
pendiente ──► aprobado ──► aplicado (total o parcial)
    │            │
    │            └──► devuelto / contracargo
    └──► rechazado / expirado
```

**Período**
```
abierto ──► emitido ──► cerrado
```
`emitido` es irreversible: si se emitió mal, se anulan los cargos, no el período.
La emisión debe ser **idempotente** — reintentar no puede duplicar cargos.
Clave única sugerida: `(cuenta_id, periodo_id, tipo, socio_id, disciplina_id)` para el cargo de cuota
(sin `disciplina_id` la emisión de la segunda disciplina chocaría con la primera).
Como `disciplina_id` es obligatorio en la cuota, no hace falta el caso nullable.

## Disciplinas: reglas del modelo

Decisiones del dueño del producto (2026-12-26):

1. **Un club tiene una o varias disciplinas.** Un club de una sola disciplina tiene
   igualmente una fila en `disciplinas`: modelo uniforme, sin casos especiales.
2. **Un socio puede inscribirse en varias disciplinas** en el mismo período.
3. **Toda disciplina cobra cuota.** Una actividad gratuita es una cuota de monto cero.
   Por eso `disciplina_id` es obligatorio en el cargo de cuota.
4. **Cada inscripción genera su propio cargo por período.** El socio en fútbol y vóley
   recibe dos cargos de cuota, cada uno con su `disciplina_id`, su monto congelado y su
   estado. No se suman en un solo cargo (se perdería qué disciplina está en deuda).
   Siguen cobrándose en una sola cuenta (un link, un comprobante).
5. **El precio = f(tipo de socio, disciplina)**, con historial y foto en el cargo (sutileza 2).
6. **En la primera fase toda disciplina tiene categorías deportivas.**
7. **Filtros en cascada:** primero disciplina, después categoría deportiva dentro de esa
   disciplina. "Deudores de fútbol infantil 2012" = disciplina fútbol + categoría
   deportiva + estado de deuda derivado.
8. **La deuda por disciplina es derivada**, igual que el estado general (regla 5 de
   CLAUDE.md): cargos − aplicaciones filtrando por `disciplina_id`.
9. **Todo con `club_id`** (regla 3 de CLAUDE.md): `disciplinas`, `ligas`,
   `equivalencias_categoria`, `inscripciones`, `precios_categoria` y `ajustes_cargo` llevan
   `club_id` y política RLS propia. Las FK compuestas impiden que una inscripción apunte
   a una disciplina o liga de otro club.
10. **Nada se borra** (regla 6): disciplinas y ligas se desactivan; las inscripciones se
    cierran con `hasta`; las tablas de equivalencias de temporadas pasadas se conservan.
    Los cambios quedan en `auditoria`.

### Categoría deportiva: se deriva, no se asigna

La categoría cambia todos los años y su nombre depende de la liga (la prenovena es la
clase 2005 en una liga y la 2006 en otra). Lo único estable es la **fecha de nacimiento**
del socio. Por eso la categoría no es un dato del socio ni de la inscripción:

```
categoría de una inscripción en una temporada =
    equivalencias_categoria donde liga = inscripción.liga
                              y temporada = la consultada
                              y año de nacimiento del socio ∈ [nacimiento_desde, nacimiento_hasta]
```

- **Inicio de temporada.** El club copia la tabla de la temporada anterior corrida un año,
  la revisa y la confirma (`borrador` → `confirmada`). No se mueve a ningún socio uno por
  uno. La IA no interviene: el club confirma la tabla (regla 8 de CLAUDE.md).
- **Excepción manual por inscripción.** Un chico que juega en una categoría mayor lleva
  `equivalencia_excepcion_id` y `motivo_excepcion`. Cargarla y quitarla queda auditado.
- **Historia.** Como las tablas viejas no se tocan, se puede saber en qué categoría estaba
  una inscripción en cada temporada.
- **Filtrar por año de nacimiento** ("la 2012") sale directo de `socios.fecha_nacimiento` y
  anda siempre, sin importar la liga. **Quien se inscribe en una disciplina necesita fecha de nacimiento** (hoy `Person.birthDate`
  es opcional en el código).
- **Deja de existir** `categorias_deportivas` con años fijos: el rango vive en la
  equivalencia por liga y temporada.

### Baja de una sola disciplina

Se cierra esa inscripción con `hasta`. La otra disciplina se sigue cobrando normal. La
deuda anterior queda: la baja corta cargos futuros, no perdona los emitidos.

### Pago parcial

**Primero las cuotas, de la más vieja a la más nueva, y recién después los recargos por mora.** Un pago del socio
que elige cargos concretos se respeta. Los cargos sueltos (matrícula, extraordinarias) van con las cuotas, por
fecha de vencimiento. Ya funciona así
en `backend/src/modules/finance/ledger.service.ts` (`allocateOpenBalances`, hoy en
`development`). El club no elige disciplina.

### Descuentos, precio hermano y becas

- Hay descuento por dos disciplinas, precio hermano (concepto propio) y becas, totales o
  parciales.
- Los tres se registran como **ajuste visible en el ledger** (`ajustes_cargo`), con motivo y
  autor. **Nunca cambian el precio base** ni el monto congelado del cargo.
- Los aplica cualquier administrativo con el permiso de descuentos y becas, **sin segunda
  aprobación**, y quedan auditados.
- **Configurables por club:** cada descuento es **porcentaje o monto fijo**, y el club elige si
  los descuentos **se acumulan** o se aplica **solo el mayor**. **Por defecto no se
  acumulan** (valor propuesto por la IA, no decidido por el dueño; el club puede cambiarlo).
- **Precio hermano:** el club configura si vale para **toda la familia** (la cuenta) o **solo
  entre hermanos de la misma disciplina**.
- **Auditoría de reglas:** todo cambio de estas reglas queda auditado y **no toca cargos ya
  emitidos** (los cargos conservan su foto y sus ajustes; el cambio rige para emisiones futuras).

### Temporada

La temporada suele ir de **marzo a diciembre**. Las fechas son **configurables por club o por
liga**, con marzo a diciembre por defecto. La tabla de equivalencias se confirma al
empezar la temporada. Los cambios de fechas quedan auditados y no tocan cargos ya emitidos.

### Cuentas y permisos

- Cada persona entra con **su propia cuenta** (mail y contraseña). No se comparte usuario.
- El **owner** le asigna permisos, casilla por casilla. No hay un rol fijo "tesorero": los permisos se combinan.
  El owner tiene todos, siempre, y no se le pueden sacar.
- **Catálogo (12)**, definido en `backend/src/modules/memberships/permissions.ts` y repetido en la base
  (`app_permission_catalog()`; un test comprueba que coincidan): *Ver padrón*, *Editar padrón* (incluye importar),
  *Ver deudas y pagos*, *Cargar pagos*, *Anular pagos y cargos*, *Emitir cuotas*, *Descuentos y becas*,
  *Avisar deudores*, *Conciliar transferencias*, *Precios y disciplinas*, *Configuración del club* y *Invitar a socios*.
  Algunos necesitan a otros para servir (cargar pagos necesita ver deudas): al tildar uno se tilda lo que necesita.
- Conectar Mercado Pago, invitar al equipo, sumar o quitar personas y asignar permisos son **solo del owner**:
  no son permisos asignables.
- **Plantillas** (Tesorero, Cobrador, Secretaría): solo precargan casillas al invitar o editar. No se guardan ni
  quedan vinculadas a la persona.
- Asigna solo el owner, por una función de la base (`app_set_member_permissions`): nadie se los da a sí mismo, ningún
  administrativo toca al owner, y no se puede invitar con más permisos que los propios porque invitar es del owner.
- Los permisos se leen de la base **en cada pedido**: si el owner saca uno, rige al instante, sin esperar a que
  venza la sesión. Una ruta nueva sin permiso declarado impide que el servidor arranque.
- Las acciones de dinero (cargar y anular pagos, anular y descontar cargos, emitir cargos) se controlan también
  con triggers de la base. Es una segunda red contra errores de la API: el rol de runtime podría falsear el
  usuario que declara, así que no es una defensa contra quien ya tiene ese rol.
- Quien carga un pago puede anularlo si tiene el permiso de anular. Siempre por
  **contraasiento con motivo**, nunca borrando.
- Los cambios de permisos quedan auditados (quién, cuándo, qué).
- **Alcance por disciplina: fuera de la primera fase.** Un permiso vale para todo el club.

### Correspondencia con el código

Implementado en `feat/disciplinas` (backend). El código nombra en inglés; el dominio, en español.

| Doc | Código | Estado |
|---|---|---|
| `clubes` | `Organization` | Existe |
| `socios` | `Person` (`birthDate` obligatorio para inscribirse: lo exige la API y un trigger) | Hecho |
| contacto propio y de emergencia | `Person.phone`, `email`, `emergencyName`, `emergencyRelation`, `emergencyPhone` | AID-072 |
| `cuentas` | `Account` | Existe |
| `categorias` (tipo de socio) | `Category` | Existe |
| `precios_categoria` | `CategoryPrice` con `disciplineId` (nulo = cuota social) y `billingMonths` | Hecho |
| `ajustes_cargo` | `ChargeAdjustment` (`DISCOUNT` + `kind`: `MULTI_DISCIPLINE`, `SIBLING`, `SCHOLARSHIP`) | Hecho |
| `cargos` | `Charge` con `personId`, `disciplineId`, `enrollmentId` | Hecho |
| `disciplinas`, `ligas`, `temporadas`, `equivalencias_categoria`, `inscripciones` | `Discipline`, `League`, `Season`, `CategoryEquivalence`, `Enrollment` | Hecho |
| posición por inscripción | `Enrollment.position` | AID-072 |
| reglas de descuento, becas, configuración | `DiscountRule`, `Scholarship`, `BillingSettings` | Hecho |
| `usuarios_club`, `permisos_usuario` | `OrganizationMembership` (`OWNER`, `ADMIN`) y `MembershipPermission` (baja lógica con `revokedAt`) | Hecho. El `OWNER` tiene todo sin filas; el `ADMIN` solo lo asignado. Cada cambio queda en `audit_logs` con el antes y el después |

### Decisiones de implementación que el doc no definía

Elegidas por ser lo más simple y configurables después; el dueño puede cambiarlas.

- **Modo de emisión.** Un club con al menos una disciplina activa emite por inscripción (un cargo por
  socio y disciplina, más la cuota social de cada socio). Sin disciplinas, la emisión por cuenta de
  siempre. Un mismo período no mezcla los dos modos (409).
- **Cuota social** = precio por tipo de socio sin disciplina (`disciplineId` nulo). Una disciplina
  gratuita es un precio en cero y **no genera cargo** (la base exige `amount_cents > 0`); se cuenta como
  exenta. Un tipo de socio sin precio en una disciplina inscripta **bloquea** la emisión.
- **Meses de cobro** por precio (`billingMonths`; nulo = todo el año). Enero y febrero: la cuota social
  se cobra; las disciplinas, según sus meses (las de marzo a diciembre no).
- **Baja a mitad de mes.** Sin prorrateo: una inscripción vigente algún día del mes se cobra ese mes. Para el alta,
  ver «Alta a mitad de mes».
- **Redondeo.** Porcentajes en puntos básicos (10 % = 1000). Descuento = `floor((base × bp + 5000) / 10000)`:
  al centavo, mitades hacia arriba. Un monto fijo se topa en el precio base. El total nunca es negativo.
- **Descuentos.** Una regla por tipo y club. *Multidisciplina*: la cuota de disciplina más cara se paga
  completa y las demás llevan el descuento. *Hermano*: alcance `FAMILY` (la cuenta) o `SAME_DISCIPLINE`;
  paga completo el de mayor total (empate: el mayor de edad; si nacieron el mismo día, el que se inscribió primero). Entre dos disciplinas del mismo precio paga completa la inscripción más antigua. *Beca*: por socio, de una disciplina o de todo (incluye la cuota social),
  con vigencia y baja lógica. Sin acumular, gana el mayor (empate: beca > hermano > multidisciplina); acumulando,
  se suman y se topan en el precio base. Los descuentos se calculan con todas las cuotas del período, pero solo se
  asientan ajustes para los cargos nuevos: lo emitido no se toca.
- **Temporada** por club y año (no por liga). Fechas por defecto 1-mar a 31-dic. Una excepción de categoría apunta
  a una equivalencia confirmada de la misma liga y rige solo en esa temporada.
- **Tabla de equivalencias.** Filas en borrador editables; se confirma la tabla entera (sin años que se pisen);
  una confirmada es inmutable (trigger) salvo reabrirla, que queda auditado.
- **Deudores.** Por socio (los cargos legacy por cuenta siguen en `/accounts`). Deudor = deuda vencida
  (`due_date < hoy`); meses adeudados = períodos distintos vencidos con saldo.
- **Desactivar** una disciplina o liga con inscripciones vigentes se rechaza; no se puede quitar la fecha de
  nacimiento a quien tiene inscripciones vigentes.
- **Socio (rol `miclub_member`)**: ve las inscripciones de las personas de sus cuentas vinculadas y los nombres de
  disciplinas, ligas, temporadas y equivalencias confirmadas; no ve becas, reglas ni configuración.

## Reglas de cobro por club

Decisiones del dueño del producto (2026-12-27). Se cambian en `PUT /collection-rules` con «Precios y disciplinas»;
cada cambio queda en `audit_logs`. Tabla `collection_rules`; sin fila rigen los valores por defecto.

### Recargo por mora

Apagado por defecto. El club elige **monto fijo** o **porcentaje** (en puntos básicos) y **N días** (1 a 365) después
del vencimiento. Lo aplica el job `finance.late-fees` (`npm run jobs` o el worker de la API), una vez por hora por club.

- Es un cargo aparte (`LATE_FEE`) que apunta a su cuota (`source_charge_id`), con la misma cuenta, socio, disciplina y
  período. La cuota no cambia. Vence el día en que correspondía aplicarlo, corra cuando corra el job.
- **Solo cuotas** (`FEE`): no sobre matrículas, extraordinarias ni otro recargo. **Una vez por cuota**, también si se
  anula (índice único en la base).
- El porcentaje se calcula sobre **lo que falta pagar** de la cuota en ese momento (precio − descuentos − pagos),
  al centavo con mitades hacia arriba. El monto fijo se cobra entero aunque falte menos.
- **No es retroactivo:** solo alcanza cuotas que vencen desde el día en que se encendió. Apagarlo y volver a
  encenderlo mueve esa fecha; cambiar el monto o los días, no. Una cuota emitida ya vencida cuenta los N días desde
  su emisión.
- **Becas y gratuitas:** sobre el neto; una cuota en cero (beca total) o una disciplina gratuita (no genera cargo) no
  tienen recargo.
- **Pagos parciales:** recargo sobre el saldo. El **saldo a favor** se aplica antes de calcular.
- **Pagos informados sin confirmar** (transferencia sin conciliar, checkout sin acreditar): no frenan el recargo.
- **Orden de los pagos:** cubren primero las cuotas y después los recargos (ver «Pago parcial»). Si no, un solo
  atraso dejaría corta la cuota siguiente y habría recargo todos los meses.
- **Pagada en término según la fecha del pago** (transferencia identificada tarde, pago corregido): el recargo no se
  borra solo. «En término» cuenta, de los pagos con fecha anterior al recargo, lo que fue a esa cuota o quedó sin
  aplicar; lo que la familia eligió pagar de otro cargo no cuenta. La plata que ya justifica un recargo de la cuenta no
  cuenta para otro, y lo adelantado para meses posteriores tampoco. Queda en **recargos a revisar** (`GET /late-fees/review`, y su cantidad en «Pendientes» de Inicio) y
  lo anula o decide dejarlo quien tiene «Anular pagos y cargos». El que se deja vuelve a la lista solo si después se
  carga un pago que cuenta para él.
- **Pago revertido:** la cuota vuelve a deber; si no tenía recargo, la próxima corrida lo aplica sobre lo que falte.
  Un recargo ya aplicado no se recalcula.
- **Anular** el recargo: `POST /charges/:id/adjustments` como cualquier cargo (`VOID` con «Anular pagos y cargos»,
  `DISCOUNT` con «Descuentos y becas»). Anular la **cuota** anula también su recargo; bonificarla no.
- **Anular un recargo ya pagado:** lo aplicado se devuelve con una aplicación en negativo (contraasiento) y queda
  como saldo a favor para la próxima cuota; el motivo de la anulación lo explica.
- **Dónde se ve:** en la libreta, en el integrante y el mes de su cuota, aparte (`lateFee`). No cuenta como «mes que
  debe»: quien solo debe recargos sigue en la lista de deudores. En Inicio pertenece al mes de su cuota y no se
  mezcla con lo cobrado de la cuota del mes.

### Alta a mitad de mes

Cada club elige: **mes completo** (por defecto), **proporcional** o **desde el mes siguiente**. Vale para la cuota
social (fecha de ingreso del socio) y para la cuota de cada disciplina (inicio de la inscripción).

- Solo cambia el mes del alta. Con alta el día 1 se cobra completo en las tres reglas.
- **Proporcional** = precio × días / días del mes, contando el día del alta; en centavos, mitades hacia arriba. Ese
  es el precio base del cargo (lo dice su concepto).
- Los **descuentos y becas se calculan después**, sobre el proporcional. Un descuento de monto fijo no se prorratea:
  se aplica entero y se topa en el precio base, así nunca queda negativo. Para «paga completo el más caro»
  (multidisciplina, hermano) se comparan los precios ya prorrateados.
- Volver a inscribirse en la misma disciplina dentro del mes no es un alta nueva.
- Reemitir no duplica ni cambia lo emitido. Lo que quedó «desde el mes siguiente» sí se cobra si el club cambia la
  regla y vuelve a emitir ese mes (se ve en el resumen previo).
- Las fechas de ingreso e inscripción valen como están cargadas. Importar el padrón o inscribir a socios antiguos sin
  fecha usa la de hoy, y con proporcional eso se cobra como alta de hoy: revisar el resumen antes de emitir.

## DNI obligatorio

- Todo socio tiene DNI, **único dentro de su club** entre los no dados de baja. Se normaliza (sin puntos, espacios,
  guiones ni ceros a la izquierda) al crear, editar e importar. Los guardados antes se normalizan con una migración
  donde no hay choque; los que chocan se listan (`GET /people/dni-conflicts`) para que alguien los resuelva: nada se
  borra ni se fusiona solo.
- Valen el DNI argentino (6 a 9 dígitos, incluidos los de extranjeros) y el documento o pasaporte extranjero con hasta
  tres letras (`AAB123456`). Se rechazan todos los dígitos iguales y los rellenos como `12345678`.
- Quien se cargó antes sin DNI no se rompe: se le emite y se le cobra igual, se lista como «falta el DNI», se puede
  suspender o dar de baja, y **no se guarda una edición de sus datos sin completarlo**.
- Importación: una fila sin DNI, con uno inválido, que ya está en el club o que comparten dos personas distintas queda
  **pendiente** y no entra hasta que se corrija. Nunca se inventa ni se completa sola.

## Emisión automática de cuotas

- Las cuotas **se emiten solas**, encendido por defecto: desde el día que elija el club (por defecto el 1, hora de
  Argentina), con la misma función que la emisión manual. La manual queda como respaldo.
- **La primera emisión de un club la confirma una persona:** hasta que no emitió al menos un mes, no sale nada solo.
- Solo el **mes en curso**: si el proceso estuvo caído, se pone al día; los meses pasados no se emiten solos. Un mes sin
  nada que cobrar no crea período.
- La pasada se repite cada hora: quien se suma después recibe su cuota según la regla de alta a mitad de mes. Si el
  vencimiento del mes ya pasó, su cuota vence a los 7 días (no nace vencida).
- Si falta un precio, sale el resto. Con cuota por cuenta, la cuenta con alguien sin precio espera entera. Quienes
  quedan afuera se ven en Cuotas con el motivo.
- En la auditoría figura como automática, sin usuario.
- **Una persona no paga dos veces el mismo mes:** cada cuota por cuenta recuerda a quiénes cubre. Si alguien se muda a
  otra cuenta, la cuota de la cuenta nueva no lo incluye, tanto en la emisión automática como en la manual.

## Adelanto de cuotas

El caso principal es el socio que paga **desde la app** con el medio que conectó el club; efectivo y transferencia,
cargados por el club, son el segundo camino. La regla es una sola para los dos.

- **No se paga de más.** Un pago cargado por el club que supera la deuda se rechaza, salvo que diga qué cuotas se
  adelantan; en ese caso es exactamente la deuda más esas cuotas (primero se cancela lo que se debe). Una
  **transferencia**, que ya entró, puede cargarse además dejando el resto para revisar, si quien la carga lo indica.
- Se adelantan cuotas de meses **sin emitir** desde el mes en curso hasta **diciembre**, solo en los meses de cobro de
  cada concepto. El precio lo calcula el servidor como la emisión (con descuentos y becas vigentes para ese mes).
- El adelanto queda atado a mes y concepto y **no se consume en otra deuda**. Se aplica al emitirse esa cuota. Si
  costó más, queda la diferencia a pagar; si costó menos, o no se emitió (baja), el dinero queda a la vista para que
  alguien decida: liberarlo (vuelve a ser saldo a favor) o revertir el pago. Lo mismo si el mes termina sin emitirse.
- Una **beca, bonificación o anulación posterior** a una cuota pagada con adelanto se aplica con contraasiento: lo que
  sobra queda a favor de la cuenta.
- **Revertir el pago** (o la devolución informada por el medio de cobro) deshace el adelanto y lo aplicado: lo que
  vuelve a deberse puede generar recargo.
- Una cuota cubierta por un adelanto no genera recargo. Anular un recargo pago deja esa plata a favor y no toca lo
  adelantado.
- **Excedente técnico** (pago online duplicado, deuda que cambió antes de acreditarse, transferencia confirmada por más
  de lo debido): no se rechaza porque la plata ya entró; queda como saldo a favor y marcado para revisar.
- **Entra menos de lo cotizado** en un cobro en línea: primero se cubre la deuda; lo que no alcance para una cuota
  adelantada no se reserva y queda para revisar.
- **Devolución parcial** de un pago en línea: lo devuelto deja de estar disponible, se liberan los adelantos que ya no
  quedan cubiertos (del último mes al primero) y queda para revisar. Si lo devuelto supera lo que el pago tenía libre,
  deja de cubrir lo que había pagado (del cargo más nuevo al más viejo, con contraasiento): se vuelve a cubrir con saldo
  a favor y, si no hay, queda como deuda. Con precio congelado, devolver una parte del pago que lo ganó quita toda la
  bonificación, también con contraasiento.
- **Cobro pagado dos veces y devuelto el que tenía el adelanto:** si los otros pagos del cobro lo siguen cubriendo (netos
  de devoluciones parciales), el adelanto y el precio congelado pasan a uno de ellos, también si se lo devolvió en partes. Si no queda ninguno, se pierden;
  si quedan pero ninguno puede tomarlo, se pierden y queda para revisar. La devolución se registra siempre.
- Los saldos a favor anteriores no se tocan: se siguen aplicando a los cargos que se emitan, del más viejo al más nuevo.

## Reglas de negocio a confirmar con clubes reales

Cada una es configurable por club, pero necesitamos el **default correcto**:

- [x] **Prorrateo en el alta.** Resuelto: lo elige cada club (ver «Alta a mitad de mes»).
- [ ] **Vencimiento.** ¿Día fijo del mes (ej. 10) o N días desde la emisión?
- [x] **Recargo por mora.** Resuelto: apagado por defecto; monto fijo o porcentaje, una vez por cuota, no
      acumulativo (ver «Recargo por mora»).
- [ ] **Descuento por pago adelantado / anual.** Muy común y muy rentable para el club.
- [ ] **Corte por deuda.** ¿A partir de cuántos meses impagos se suspende el acceso?
- [ ] **Cuota familiar.** ¿Precio del grupo, o suma de individuales con descuento?
- [ ] **Categorías exentas.** Vitalicios y jubilados suelen no pagar o pagar menos.
- [ ] **Matrícula de ingreso.** Cargo de única vez al asociarse.
- [ ] **Cuotas extraordinarias.** Derramas puntuales (obra, viaje, torneo).
- [ ] **Suspensión temporal.** Socio que se va tres meses: ¿se le siguen generando cargos?

## Preguntas abiertas sobre disciplinas

Queda una:

- [x] **Enero y febrero.** Resuelto por defecto: la cuota social se cobra todo el año; cada precio
      de disciplina trae sus meses de cobro (ver «Decisiones de implementación»). Falta confirmarlo con un club.

**Precio congelado por pago adelantado.** Bonificación que cubre la suba de lista de una cuota ya adelantada. No edita el
cargo y se revierte si el pago se anula o se devuelve. Detalle en `backend/src/modules/finance/README.md`.
