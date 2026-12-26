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

| Método | Ruta | Qué hace |
|---|---|---|
| GET/POST | `/disciplines/:id/prices` | Precio por tipo de socio y disciplina, con vigencia y `months` (1–12; nulo = todo el año) |
| GET | `/discounts` | Reglas, becas y `stackDiscounts` |
| PUT | `/discounts/rules/multi-discipline`, `/discounts/rules/sibling` | `{ valueType: PERCENT\|FIXED, percentBp, fixedCents, siblingScope }` |
| PUT | `/discounts/settings` | `{ stackDiscounts }` |
| POST | `/people/:id/scholarships`, `/scholarships/:id/revoke` | Becas |
| GET | `/debtors` | Filtros `disciplineId, leagueId, category, birthYear, seasonId, minMonthsOwed, search`; `sort=debt\|months\|name\|oldest`; `cursor`, `limit` |
| GET | `/disciplines-summary` | Deuda por disciplina, liga y categoría |

