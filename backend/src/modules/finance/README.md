# Módulo: finance

Deuda que una cuenta tiene con el club y su cuenta corriente. Separar estrictamente:

- **BillingPeriod**: período de cobro mensual (`OPEN` → `ISSUED` → `CLOSED`, sin vuelta atrás).
- **Charge**: deuda concreta de una cuenta en un período (cuota `FEE` o recargo
  `LATE_FEE`). Inmutable: el monto queda congelado al emitir.
- **PaymentAllocation**: qué parte de un pago cancela qué cargo.
- **ChargeAdjustment**: contraasiento que bonifica o anula lo que falta pagar de un cargo.

No confundir Charge con Payment (movimiento real de dinero, en el módulo payments).

## Implementado

- `fees.service.ts`: calcula la cuota de cada cuenta desde el padrón, cargos sueltos y ajustes.
- `balances.service.ts`: deuda por cuenta, filtros y panel.
- `billing-periods.service.ts`: crear y listar períodos, y **emisión idempotente**
  (un cargo por cuenta, período y tipo; reemitir no duplica).
- `ledger.service.ts`: aplicación FIFO del dinero sin aplicar a los cargos abiertos
  (`allocateOpenBalance`) y **cuenta corriente derivada** (`getAccountStatement`):
  estado de cada cargo, deuda, saldo a favor, vencido y "al día / moroso".
- `allocation.ts`: el reparto FIFO como función pura.
- La base hace cumplir las reglas: montos positivos en centavos, cargos/pagos/
  aplicaciones sin UPDATE ni DELETE, tope de las aplicaciones y RLS por club
  (migración `finance_ledger`).

## API (`/api/v1`, exige usuario autenticado con club)

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/billing-periods` | Lista los períodos del club |
| POST | `/billing-periods` | Crea un período: `{ year, month, dueDate: "YYYY-MM-DD" }` |
| GET | `/billing-periods/:periodId/preview` | Qué se emitiría |
| POST | `/billing-periods/:periodId/issue` | Emite: `{ expectedTotalCents }`, el total que se vio en el resumen |
| GET | `/accounts/:accountId/statement` | Cuenta corriente de una cuenta |
| POST | `/accounts/:accountId/charges` | Matrícula o extraordinaria |
| POST | `/charges/:chargeId/adjustments` | Bonifica (`DISCOUNT`) o anula (`VOID`) |
| GET | `/dashboard` | Números del panel |

Montos en JSON: enteros en centavos (`amountCents: 1500000` = $15.000).

## Disciplinas, descuentos y deudores

Con al menos una disciplina activa, el club emite por inscripción (`discipline-billing.service.ts`): un cargo por
socio y disciplina más la cuota social, idempotente (índices únicos parciales en `charges`), con descuentos como
ajustes visibles (`discounts.ts`, función pura). Sin disciplinas rige la emisión por cuenta. Ver las decisiones en el doc 02.
En la emisión por cuenta, quien se suma cuando la del mes ya salió recibe un cargo aparte con `person_id` y `member_ids`
(los dos). Por eso el modo de un mes no se decide mirando solo `person_id`: ver `isPersonFee` y `billingModeOf`.

| Método | Ruta | Qué hace |
|---|---|---|
| GET/POST | `/disciplines/:id/prices` | Precio por tipo de socio y disciplina, con vigencia y `months` (1–12; nulo = todo el año) |
| GET | `/discounts` | Reglas, becas y `stackDiscounts` |
| PUT | `/discounts/rules/multi-discipline`, `/discounts/rules/sibling` | `{ valueType: PERCENT\|FIXED, percentBp, fixedCents, siblingScope }` |
| PUT | `/discounts/settings` | `{ stackDiscounts }` |
| POST | `/people/:id/scholarships`, `/scholarships/:id/revoke` | Becas |
| GET | `/debtors` | Filtros `disciplineId, leagueId, category, birthYear, seasonId, minMonthsOwed, search`; `sort=debt\|months\|name\|oldest`; `cursor`, `limit` |
| GET | `/disciplines-summary` | Deuda por disciplina, liga y categoría |

### Libreta, deudores, avisos e inicio

Todo se deriva del ledger en cada consulta; lo único que se guarda son los avisos y las promesas (append-only: trigger, RLS y auditoría).
Estados de un casillero: `PAID` (con el día en que terminó de pagarse, hora de Argentina), `DUE`, `PARTIAL`, `VOIDED`, `SCHOLARSHIP`, `NO_CHARGE`, `NOT_ISSUED`.
Un pago se reparte siempre en el mismo orden: vencimiento, cuota social, disciplinas por nombre, concepto, alta, id (`charge-order.ts`).
Una cuenta está *avisada* si su último aviso es posterior al último vencimiento adeudado. Una promesa se cumple con los pagos no revertidos hechos después de registrarla.
La libreta de la familia suma `accountLine` («De la cuenta»: cuotas por cuenta y cargos sueltos del año) y `otherYears`; `totals` es la deuda de la cuenta corriente.
Ver pide «Ver deudas y pagos»; registrar avisos y promesas, «Avisar deudores». El teléfono solo viaja con «Avisar deudores» o «Ver padrón».

| Método | Ruta | Qué hace |
|---|---|---|
| GET | `/home` | Inicio del club en una llamada: tareas, avance contra el mes anterior a la misma altura, cobrado/falta, disciplinas de peor a mejor y hasta 3 categorías atípicas |
| GET | `/people/:id/libreta?year`, `/accounts/:id/libreta?year` | Libreta del socio / de la familia |
| GET | `/me/people/:id/libreta`, `/me/accounts/:id/libreta` | Lo mismo para el socio, solo de su familia y sin notas internas |
| GET | `/debtors/families` | Una fila por cuenta (con un solo socio, es él). `people` y `totalPeople` cuentan socios. Como `/debtors` más `withoutDiscipline`, `categoryId`, `memberStatus`, `uncategorized`, `maxMonthsOwed`, `notice=noticed\|unnoticed\|no-phone\|promise-overdue`, `sort`, `cursor`, `year` |
| GET | `/accounts/:id/collection` | Historial de avisos y promesas de la cuenta |
| POST | `/accounts/:id/notices` | `{ channel, note?, requestId? }` (idempotente por `requestId`) |
| POST | `/accounts/:id/promises` | `{ promisedOn, amountCents?, note?, requestId? }` |
| POST | `/leagues/:id/equivalences/copy-exceptions` | Copia las excepciones manuales a la temporada nueva sin tocar la anterior |

### Reglas de cobro (recargo por mora y alta a mitad de mes)

Las reglas están en el doc 02. Montos en centavos, porcentajes en puntos básicos.

| Método | Ruta | Permiso | Qué hace |
|---|---|---|---|
| GET | `/collection-rules` | `finance.view` o `pricing.manage` | `{ lateFee: { enabled, type, fixedCents, percentBp, daysAfterDue, enabledOn }, joinProration }` |
| GET | `/late-fees/review` | `finance.view` | `{ count, items: [{ chargeId, sourceChargeId, accountId, accountName, personId, personName, concept, period: { year, month }, amountCents, paidCents, outstandingCents, dueDate }] }`: recargos sobre cuotas pagadas en término. `count` es el total; `items`, los 200 más viejos |
| PUT | `/collection-rules` | `pricing.manage` | `{ lateFee?: { enabled, type?: FIXED\|PERCENT, fixedCents?, percentBp?, daysAfterDue? }, joinProration?: FULL_MONTH\|PRORATED\|NEXT_MONTH }`. `lateFee` se reemplaza entero |

El resumen de emisión suma `deferredCount` y, en el modo por disciplinas, `items[].proration`
(`{ days, monthDays, fullCents }` o `null`). En el estado de cuenta un recargo es un cargo `type: LATE_FEE` con
`lateFee: { sourceChargeId, sourcePaidInTime }`. `late-fees.service.ts` lo aplica desde el job `finance.late-fees`.

- Anular un recargo (aunque esté pago): `POST /charges/:chargeId/adjustments` `{ type: 'VOID', reason }` →
  `{ id, amountCents, releasedCents }`. `releasedCents` es lo que ya estaba pago y queda a favor.
- Libreta: cada casillero suma `lateFee` (otro casillero, o `null`); `lines[].totals` incluye los recargos y suma
  `lateFeeDebtCents`.
- `GET /payments/:id/receipt`: `applied` va sumado por cargo y sin ceros, y suma `creditCents` (lo que queda a favor, sin contar lo
  reservado por adelantos, que va en `advances`).
  Toda otra vista de recibo usa `payments/receipt.ts`. `GET /me/accounts/:accountId/payments` trae en cada pago los mismos
  `advances` (vista del socio) y `bonuses`, así el recibo del socio cuenta lo mismo que el del club.
- `GET /home`: suma `tasks.lateFeesToReview` y `collection.lateFeesMissingThisMonthCents`.

### Adelanto de cuotas y revisión de pagos

Las reglas están en el doc 02. `advance` es `[{ year, month, personId?, disciplineId? }]`: el importe nunca viaja.

| Método | Ruta | Permiso | Qué hace |
|---|---|---|---|
| GET | `/accounts/:accountId/advance-options` | `finance.view` | `{ year, options: [{ year, month, personId, disciplineId, personName, disciplineName, amountCents, status: AVAILABLE\|ADVANCED }] }` |
| POST | `/accounts/:accountId/payments` | `payments.record` | acepta `advance` |
| POST | `/transfers/:id/confirm` | `transfers.reconcile` | acepta `advance` |
| POST | `/accounts/:accountId/advances/:advanceId/release` | `payments.record` | `{ reason }`: el sobrante vuelve a ser saldo a favor |
| GET | `/payments/review` | `finance.view` | `{ excess: [...], advances: [...] }` |
| POST | `/payments/:id/review/resolve` | `payments.record` | `{ reason }` |

Una transferencia cargada a mano por más de la deuda responde 409 con `{ error, excessCents, options }`; `options`
trae `advance` (elegir meses) y `reviewExcess` (mandar `reviewExcess: true`: la plata queda marcada para revisar). En
efectivo se rechaza sin opciones.

Cada elemento de `excess` trae `excessCents` (plata del pago libre hoy), `shortCents` (cotizado que no alcanzó a
reservarse, en `ADVANCE_SHORT`) y `refundedCents` (devuelto por el medio de cobro). Sale de la lista cuando los tres son
cero o alguien lo resuelve. Una devolución parcial deja de estar disponible, libera los adelantos que ya no cubre (del
último mes al primero) y vuelve a dejar el pago para revisar (`PARTIAL_REFUND` si no tenía otra revisión). Un adelanto de
un mes que terminó sin emitirse aparece como `NO_CHARGE`.

Bonificar o anular una cuota pagada con adelanto (`POST /charges/:chargeId/adjustments`) devuelve el sobrante con un
contraasiento; la respuesta lo informa en `releasedCents`.

El Inicio calcula `tasks.lateFeesToReview` en un pedido aparte a la base (4 s como mucho): si falla llega `null` y el
resto del Inicio sale igual.

`GET /people/dni-conflicts` (`members.view`): `{ total, groups: [{ dni, people }] }`, socios vigentes con el mismo DNI
una vez normalizado. La confirmación de una importación informa `pendingCount`: filas que no entraron.

Por el link público `advance` es una lista de `ref` (no de meses): `advanceOptions: [{ ref, year, month, firstName,
disciplineName, amountCents, available }]`, `creditCents` (a favor de la cuenta), `advanceCents` (la parte reservada) y `advances: [{ year, month, firstName, disciplineName, amountCents }]`, sin
ids ni estado interno. El socio recibe los adelantos sin `accountId`.

Un cobro en línea menor a lo cotizado cubre primero la deuda; la cuota que no alcanza no se reserva y el pago queda en
`excess` con `reason: ADVANCE_SHORT` (`excessCents` es lo cotizado que no se reservó).

`POST /late-fees/review/:chargeId/keep` (`payments.void`, `{ reason? }`) deja el recargo: sale de la lista y del conteo
sin mover plata, y vuelve solo si después se carga un pago que cuenta para él.

Socio: `GET /me/accounts/:accountId/advance-options` y `POST .../checkout` con `advance`. Link público: `GET
/public/pay/:token` y `POST .../checkout` (ver abajo). El estado de cuenta y la
libreta traen `advances: [{ id, paymentId, year, month, personId, disciplineId, personName, disciplineName,
amountCents, appliedCents, heldCents, status: PENDING\|APPLIED\|SURPLUS\|NO_CHARGE\|RELEASED }]` y el estado de cuenta
suma `totals.advanceCents`.

## Precio congelado por pago adelantado

Decisión del dueño del producto (28/12): una cuota adelantada respeta el precio pagado. Regla por club en
`PUT /collection-rules` (`freezeAdvancePrice`, encendida por defecto). Vale la regla vigente **al pagar**: queda en
`payment_advances.freeze_price`, junto con cuándo se cotizó (`quoted_at`, `quoted_due_date`).

- Al emitir, la suba se cubre con un ajuste `DISCOUNT`/`PRICE_FREEZE` («Precio congelado por pago adelantado»). El cargo
  queda a su precio real. Se ve en el estado de cuenta y en `bonuses` del recibo, y queda auditado (`price-freeze`).
- Qué se congela: se recalcula la cuota de hoy con la lista de precios que regía al pagar (`category_prices` no se
  edita). Regla única: bonificación = lo que se cobraría hoy − lo que se cobraría con los precios pagados, nunca
  negativa. Los dos se calculan con la familia de hoy, así que un cambio de categoría, disciplina, tipo de socio o beca
  se cobra, y una beca nueva rinde igual que con la lista pagada.
- Cuota por cuenta: quien se **carga** después de adelantar paga el precio de hoy. Si se muda desde otra cuenta no se
  distingue y entra en lo congelado.
- La bonificación es por cuota, no por familia: si la suba cambia a qué hermano le toca el descuento, la cuota del otro
  queda con un sobrante a decidir (la familia nunca paga más que con los precios pagados).
- Un ajuste manual posterior a la emisión es un importe que decide el club: no se recalcula contra la lista pagada.
- Devolver una parte después de emitir quita el beneficio entero, y devolver plata ya aplicada deja una revisión manual.
- Los porcentajes de las reglas de descuento se editan en el lugar: si el club los cambia, se usa el de hoy.
- Aviso que llega después de emitir (cupón en efectivo, webhook demorado, conciliación): si la aprobación que informa el
  proveedor (`approvedAt`, nunca una fecha del cliente) es anterior a la emisión del cargo, la cuota estaba cotizada y la
  regla regía al pagar, se reserva el adelanto y se agrega el `PRICE_FREEZE` en ese momento (`late-freeze.ts`). Lo que se
  emitió o cargó después del pago no cuenta como deuda previa; el recargo por mora queda para revisar. Una cuota ya pagada
  por otra vía no se bonifica.
- Cada cuota reservada que quedó cubierta entera conserva el precio; las que no alcanzaron son el faltante.
- «Antes de la emisión» es hasta que termina (`emission-marks.ts`), no cuando empieza la transacción.
- Fecha de aprobación futura: vale como ahora. Sin fecha: se acredita sin congelar y, si hay una suba en juego, queda la
  revisión `PRICE_UNCONFIRMED` con `riseCents`.
- No congela si el pago se anuló o tiene algo devuelto. Si eso pasa después de emitir, la
  base inserta el contraasiento (`amount_cents` negativo) junto con la reversión o la devolución.

## Emisión automática

`auto-issue.service.ts`: `autoIssue` (trabajo `finance.auto-issue`, encolado por `app_enqueue_auto_issues`) emite lo que
falte del mes en curso; `GET /billing-periods/auto` dice cuándo salen las próximas, qué salió y a quién no se le pudo
cobrar. Se configura en `PUT /collection-rules` con `autoIssue: { enabled, day }`.
