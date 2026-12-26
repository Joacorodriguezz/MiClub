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

`paidAt` va en ISO 8601 con zona (`2026-11-03T15:00:00-03:00`); si falta, es ahora.

## Pendiente

- Mercado Pago: OAuth, checkout y webhook idempotente. El webhook registra el
  `Payment` con `method: MERCADO_PAGO` y llama a `allocateOpenBalance` del módulo
  finance, igual que el pago manual.
- Reversiones de pagos como contraasientos.
- **Pendiente de decisión:** `transfer-review.ts` (revisión semántica de
  transferencias para conciliar con cuentas, IA-2 fase 1) tiene test propio pero
  ninguna ruta ni servicio lo importa. No se borra hasta confirmar si se conecta
  al flujo de conciliación o se descarta.

Para reintentar un pago manual sin referencia externa, el cliente genera un UUID por operación y envía el mismo valor en el header `Idempotency-Key`. Un reintento responde 409 y conserva el primer asiento. Dos pagos distintos en efectivo requieren claves distintas. La clave y la referencia son únicas dentro del club.
