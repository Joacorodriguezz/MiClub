# Módulo: payments

Movimientos reales de dinero. Entidad principal: **Payment** (inmutable).

Separar siempre Charge (deuda) de Payment (pago). Proveedor online inicial:
Mercado Pago, pero el dominio NO se acopla al SDK: la integración vive en
`infrastructure/payments/` (ej. MercadoPagoProvider).

## Implementado

- `payments.service.ts`: `recordManualPayment` registra un pago en efectivo,
  transferencia u otro medio y lo aplica a los cargos abiertos de la cuenta
  (los más viejos primero). Lo que sobra queda como saldo a favor.
- `externalReference` es única por club: registrar dos veces el mismo pago da 409.

| Método | Ruta | Qué hace |
|---|---|---|
| POST | `/api/v1/accounts/:accountId/payments` | `{ amountCents, method: CASH\|TRANSFER\|OTHER, paidAt?, externalReference?, notes? }` |
| POST | `/api/v1/accounts/:accountId/payments/:paymentId/reversal` | Revierte íntegramente el pago manual y registra el usuario, la fecha y el motivo obligatorio (`reason`). |

`paidAt` va en ISO 8601 con zona (`2026-11-03T15:00:00-03:00`); si falta, es ahora.

Un reintento de reversión devuelve el asiento original. La cuenta corriente conserva el pago y su motivo de reversión, descuenta el importe de los totales y vuelve a aplicar cualquier otro crédito disponible por orden FIFO.

## Cobro online (`online.service.ts`)

- El club conecta su cuenta por OAuth; los tokens se guardan cifrados.
- El link `/pagar/:token` es público, va firmado y no lleva datos personales.
- La vuelta de Mercado Pago trae el id del pago (`?volver=`). `GET /public/pay/:token?pago=<id>`
  informa si se acreditó, aunque queden otras cuotas. Solo responde por pagos de esa cuenta.
- El webhook valida la firma, guarda el aviso y encola. El pago se lee de la API de MP: el
  contenido del aviso no se usa. Repetirlo no duplica.
- La reconciliación compara los últimos tres días, registra lo que falte e informa diferencias.
- Una devolución o contracargo revierte el pago y reabre la deuda.

## Transferencias (`transfers.service.ts`, IA-2)

Alias ya confirmados, después reglas, después la IA sobre un máximo de cinco candidatos. El pago
se registra recién cuando una persona confirma.

## Reintentos

Para reintentar un pago manual sin referencia externa, el cliente genera un UUID por operación y envía el mismo valor en el header `Idempotency-Key`. Un reintento con los mismos datos devuelve el pago ya registrado (200); la misma clave con otros datos responde 409. Dos pagos distintos en efectivo requieren claves distintas. La clave y la referencia son únicas dentro del club.
