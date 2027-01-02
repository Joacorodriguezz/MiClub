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

## Cobro online (ADR 0003)

Un archivo por caso de uso: `connection.service.ts` (conectar, elegir, desconectar),
`access-token.ts` y `credentials.ts` (acceso y renovación), `checkout.service.ts` (iniciar un cobro),
`sync.service.ts` (avisos y ledger), `reconcile.service.ts` (conciliación), `providers.ts` (registro)
y `decisions.ts` (reglas puras).

- Cada club conecta su cuenta en un proveedor; uno solo está activo para los cobros nuevos. Los
  tokens se guardan cifrados. Los adaptadores están en `infrastructure/payments/`.
- El link `/pagar/:token` es público, va firmado y no lleva datos personales.
- La vuelta del proveedor trae `?volver=<intención>`. `GET /public/pay/:token?pago=<id>` informa
  si se acreditó. Solo responde por pagos de esa cuenta.
- El webhook (`/webhooks/:slug`) valida, guarda el aviso y encola. El pago se lee de la API del
  proveedor: el contenido del aviso no se usa. Repetirlo no duplica.
- La reconciliación compara los últimos tres días de cada proveedor conectado.
- Una devolución o contracargo revierte el pago y reabre la deuda.

| Método y ruta (`/api/v1`) | Permiso | Qué hace |
|---|---|---|
| `GET /payment-methods` | `finance.view` | Medios disponibles: estado, activo, listo, `openCheckouts`, `reconnectRequired`, `pendingNotices`, última reconciliación |
| `GET /payment-methods/active` | equipo | `{ paymentMethod: {id, name, ready} \| null }` |
| `POST /payment-methods/:provider/connect` | dueño | `{ url }` de autorización |
| `GET /payment-methods/notices` | dueño | Avisos que no se pueden consultar, por cuenta, con familia y monto si se conocen |
| `POST /payment-methods/notices/dismiss` | dueño | `{provider, providerAccountId, reason, stopNotices?}`; 409 `{matchedNotices}` hasta `?confirm=true`. `stopNotices` cierra la cuenta |
| `POST /accounts/:accountId/payments/:paymentId/refund` | dueño | `{reason}`: registra la devolución de un cobro de la app |
| `POST /payment-methods/callback` | dueño | `{ code, state }` |
| `PUT /payment-methods/active` | dueño | `{ provider }`: volver a uno ya conectado |
| `DELETE /payment-methods/:provider/retained-accounts/:providerAccountId` | dueño | Quita las credenciales de una cuenta anterior. Con cobros abiertos, 409 `{error, openCheckouts}` hasta `?confirm=true` |
| `DELETE /payment-methods/:provider` | dueño | Desconecta. Con cobros abiertos, 409 `{error, openCheckouts}` hasta `?confirm=true` |
| `POST /payment-methods/:provider/connect` | dueño | Con cobros abiertos, 409 `{error, openCheckouts}` hasta `?confirm=true`; igual en `/mercado-pago/connect` |
| `POST /payment-methods/callback` | dueño | 409 solo si se abrió un cobro desde el `connect`; se repite con `?confirm=true` y el mismo `code` y `state` |
| `POST /payment-methods/reconcile` | `transfers.reconcile` | Encola la reconciliación |
| `GET`/`POST /public/simulated-checkouts/:clave` | clave firmada | Solo con el proveedor simulado |

## Transferencias (`transfers.service.ts`, IA-2)

Alias ya confirmados, después reglas, después la IA sobre un máximo de cinco candidatos. El pago
se registra recién cuando una persona confirma.

La carga del extracto se controla con `collection_rules.transfers_enabled`, apagada por defecto.
Se activa desde Configuración > Reglas de cobro; apagarla bloquea `POST /transfers` con
`TRANSFERS_DISABLED`, pero deja consultar y resolver los movimientos pendientes. Esta opción
solo afecta al reconocimiento del extracto bancario, no a los datos para transferir ni a otros cobros.

## Reintentos

Para reintentar un pago manual sin referencia externa, el cliente genera un UUID por operación y envía el mismo valor en el header `Idempotency-Key`. Se guarda el pedido original (`payment_requests`): un reintento idéntico devuelve el pago ya registrado (200); cualquier diferencia, también el cargo prioritario o los adelantos, responde 409. En las claves anteriores a ese registro, un reintento que pide `chargeId` o `advance` responde 409 porque no se puede comprobar que sea el mismo. Dos pagos distintos en efectivo requieren claves distintas. La clave y la referencia son únicas dentro del club.


## Cambiar de cuenta

Hay una línea de aviso por cuenta y pago; los motivos de revisión son `account-unavailable`, `not-found`,
`provider-error` y `duplicate`. Cada entrega sube la versión de la línea y una consulta solo
cierra las versiones que existían al empezar.
`intent-payments.ts` (`getIntentPayments`) devuelve los cobros de una intención y su estado.
`retired.service.ts` guarda las credenciales de la cuenta reemplazada mientras tenga cobros abiertos.
`pendingNotices` son los avisos guardados que hoy no se pueden consultar; se procesan al volver a
conectar la cuenta a la que pertenecen. Detalle en el ADR 0003.

## Rotar `APP_ENCRYPTION_KEY`

Ningún club tiene que volver a conectar su cuenta. Las variables van en la API **y** en los trabajos programados.
En Azure estos pasos ya están armados: [guía](../../../../infra/azure/README.md#cambiar-la-clave-de-cifrado).

1. **Generar** la clave nueva: `openssl rand -base64 32`.
2. **Desplegar con las dos:** `APP_ENCRYPTION_KEY=<NUEVA>` y `APP_ENCRYPTION_KEY_PREVIOUS=<VIEJA>`. Lo anterior se sigue
   abriendo y lo nuevo sale con la nueva. Con más de una réplica, desplegar antes al revés (`<VIEJA>` y, como anterior,
   `<NUEVA>`): así ninguna recibe algo que no puede abrir.
3. **Volver a cifrar:** `npm run payments:reencrypt`, con las mismas variables y `RUNTIME_DATABASE_URL`. Se puede repetir.
   Si queda alguna cuenta sin pasar (por ejemplo, porque se estaba renovando), termina con error y dice cuántas: repetirlo.
4. **Esperar 90 días y retirar la anterior:** sacar `APP_ENCRYPTION_KEY_PREVIOUS`.

La espera es por los **links de pago**: la misma clave los firma y duran 90 días (`LINK_DAYS`). Retirarla antes deja sin
andar los que los socios ya tienen. **Si la clave se filtró no hay que esperar:** hacer el paso 4 apenas termine el 3, porque
con ella se pueden armar links, y volver a mandar los que estaban vigentes. Quien esté conectando una cuenta justo durante el paso 2
tiene que empezar de nuevo.
