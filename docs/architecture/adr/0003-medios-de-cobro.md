# ADR 0003 — Medios de cobro intercambiables

| | |
|---|---|
| **Estado** | Aceptado |
| **Fecha** | 2026-12-27 |
| **Relacionado** | [doc 04](../../04-pagos-y-mercadopago.md), [ADR 0001](0001-nube-demo-y-produccion.md), AID-053 |

## Contexto

Lo primero del producto es que el socio pague desde la app con el medio que **su club**
conecte: Mercado Pago hoy, otra billetera mañana. El código estaba atado a Mercado Pago:

| Parte | Cómo estaba atada |
|---|---|
| Conexión del club | `payment_integrations` con una sola fila por club y sin proveedor |
| Creación del pago | `Services.payments` único; `payment_intents` sin proveedor (cambiar de cuenta reusaba el link viejo) |
| Avisos | Ruta `/webhooks/mercado-pago` que leía `data.id`, `user_id`, `x-signature` |
| Lectura del estado | Ya estaba detrás de una interfaz |
| Renovación | Margen fijo de 15 días (el token de MP dura 180) |
| Reconciliación | `method = 'MERCADO_PAGO'` y prefijo `mp:` fijos |
| Tablas | Enum `payment_method` con `MERCADO_PAGO`; triggers que comparaban con ese valor |
| Rutas y mensajes | `/mercado-pago*` y textos con el nombre fijo |
| Simulado | No avisaba ni respondía consultas: pagar en la demo no registraba nada |

## Decisión

El club sigue cobrando en su propia cuenta (D1): MiClub no custodia plata. Cada proveedor
es un **adaptador** de `backend/src/infrastructure/payments/provider.ts`.

| Pieza del contrato | Para qué |
|---|---|
| `id`, `displayName`, `referencePrefix`, `webhookSlug` | Identidad. `id` y el prefijo se guardan: no se cambian |
| `capabilities.notifications` / `reconciliation` | Qué sabe hacer; sin reconciliación no se le pide la lista |
| `authorizationUrl`, `exchangeCode` | Conectar la cuenta del club |
| `refresh`, `refreshBeforeMs` | Renovar el acceso con el margen que corresponda a ese proveedor |
| `createCheckout` | Cobro por un monto que calcula **el servidor** |
| `readNotification` | Autenticar un aviso y decir qué pago mirar: nunca cuánto ni en qué estado |
| `getPayment`, `listPayments` | La fuente de verdad |

Desconectar no está en el contrato: hoy es local (se deja de usar la credencial) y no
llamamos a ninguna API de revocación.

Lo que **no** decide el adaptador: ledger, deduplicación, idempotencia, aislamiento por
club, cifrado de credenciales, permisos.

Reglas:

- **Un medio activo por club** (índice único parcial). Conectar otro lo activa y conserva la
  conexión anterior: sus avisos tardíos y su reconciliación siguen. Desconectar es explícito y
  corta también eso. Para cambiar de medio **no hay que desconectar primero**.
- **La cuenta de una operación no cambia en el medio.** Un aviso se consulta, y se cierra, solo con
  su cuenta (conectada o retenida); sin credenciales queda pendiente.
- Un aviso cuyo pago «no existe» sigue pendiente; agotados los reintentos se le muestra al dueño.
  También un **segundo pago del mismo link**, que se registra y puede devolverse. El dueño puede quitar
  las credenciales de una cuenta anterior confirmando los cobros que quedarían sin seguimiento.
- **Preparar un checkout** se registra (`preparing_until`, 2 minutos) y cuenta como cobro abierto. La
  llamada al proveedor va sin transacción abierta; antes de entregar el link se revalida que la cuenta
  siga siendo la activa, y si no, se responde 409.
- **Renovar el acceso** toma un lock por club y cuenta y dura hasta 30 s: un token ya rotado se guarda
  aunque el club cambie de cuenta mientras tanto.
- Cada cobro en línea guarda **la intención** de la que salió (`payments.intent_id`); los anteriores
  quedan sin vínculo.
- **Desconectar a mano** con cobros abiertos (checkout creado, sin pagar y sin vencer) responde 409
  con `openCheckouts` y pide `?confirm=true`. No se retienen credenciales: los avisos posteriores de
  esos cobros se **guardan sin procesar** y quedan visibles en `pendingNotices`.
- **Reconectar** el mismo proveedor con cobros abiertos pide la misma confirmación en
  `.../connect`, antes de redirigir (recién al volver se sabe si eligió otra cuenta). En el
  `callback` se vuelve a pedir solo si se abrió un cobro desde entonces, siempre **antes de canjear
  el código** (sirve una sola vez): la misma llamada con `?confirm=true` funciona. Después del canje
  ya no se rechaza.
- **Cuenta reemplazada o desconectada:** queda siempre registrada en `payment_retired_accounts`, sin
  vencimiento, para reconocer sus avisos (una devolución puede llegar meses después). Si al
  reemplazarla tenía cobros abiertos conserva sus credenciales cifradas, para consultar y acreditar
  lo que se pague con un link ya entregado; la reconciliación también la recorre, por separado. Se
  borran cuando no quedan cobros abiertos (72 h después de vencer, o una hora después de pagado).
- **Si esa cuenta pasa a otro club**, el cobro se reconoce por su referencia: al club que lo generó le
  queda el aviso con familia y monto, y el otro no ve nada.
- **Si el proveedor rechaza las credenciales**, la conexión queda `REVOKED` con `auth_failed_at`.
  Los avisos se responden 200, se **guardan sin procesar** y se consultan al reconectar. Se eligió
  guardar y no responder error porque los reintentos del proveedor son pocos (Ualá documenta tres) y
  la reconciliación solo mira 72 h: el dueño puede tardar más en reconectar.
- Cada aviso anota **de qué cuenta es**. Solo se consulta con las credenciales de esa cuenta; conectar
  otra no lo reencola ni lo cierra, y sigue contando en `pendingNotices`.
- **Avisos pendientes** (`GET /payment-methods/notices`): por cuenta, cruzados con el pago asentado o
  el cobro iniciado. El dueño puede **registrar la devolución** de un cobro de la app (contraasiento
  marcado `is_refund`, auditado, sin efecto si después la informa el proveedor) o **cerrar los avisos**
  de una cuenta que no vuelve (`outcome='dismissed'`, con motivo, auditado, sin borrar; pide
  confirmación si coinciden con un cobro).
- Con `stopNotices` la cuenta queda **cerrada**: sus avisos sin coincidencia se registran como
  ignorados. Uno que coincide con un cobro de MiClub (pago asentado, o referencia reconocida a través
  de otro club) sigue apareciendo, y mientras quede un cobro sin acreditar de ella no se ignora nada.
  Reconectarla la reabre.
- **Límite:** sin credenciales no se sabe si un aviso es una devolución o un pago: lo decide el dueño
  mirando su cuenta en el proveedor.
- Un checkout solo se reutiliza si es de la misma cuenta del club.
- Un pago que el proveedor informó devuelto no se acredita aunque después llegue como aprobado.
- Cada intención, aviso, reconciliación y pago recuerda su proveedor. La referencia del ledger
  es `<prefijo>:<id externo>`, así el mismo id en dos proveedores son dos pagos.
- Un aviso solo acredita intenciones **del mismo club y del mismo proveedor**.
- `method`: `CASH`, `TRANSFER`, `OTHER` (cargados por el club), `MERCADO_PAGO` (app con
  Mercado Pago, como hasta hoy) y `ONLINE` (app con cualquier otro; cuál, en `provider`).
  Los pagos de MP anteriores tienen `provider` nulo porque el ledger no se reescribe.

### El simulado

`PAYMENTS_PROVIDER=fake` (desarrollo y demo) recorre el mismo camino: la persona elige
aprobar, dejar pendiente o rechazar; la elección se guarda en `simulated_payments` (hace de
servidor del proveedor), se manda un aviso firmado, se consulta y se aplica al ledger. Con
el proveedor solo existe en desarrollo, test y modo demo (la regla de `config/demoMode.ts`).
Un cobro vencido no se puede resolver.
Resolver un cobro requiere la clave firmada que viaja en la URL del checkout, que recibe
quien lo inició. Quien inicie el mismo cobro dentro de las 24 h (mismo link o misma familia)
recibe el mismo checkout y la misma clave, igual que con un proveedor real.

## Cómo sumar un proveedor

1. Identidad en `infrastructure/payments/info.ts`.
2. Adaptador en `infrastructure/payments/<nombre>.ts` que implemente `PaymentProvider`;
   devolver `null` si faltan sus variables.
3. Alta en `createPaymentProviders` (`registry.ts`) y variables en `backend/.env.example`.
4. Sus respuestas simuladas en `contract.test.ts`.

No hay que tocar rutas, ledger ni migraciones: `/payment-methods`, `/webhooks/:slug` y la
reconciliación lo toman del registro. La vuelta de la autorización usa la pantalla actual
(`/mercado-pago/conectar`): el `state` firmado dice de qué proveedor es.

## ¿Le sirve a Ualá Bis (API v2)?

Leído el 2026-12-27. **No se implementó ni se llamó a la API.**

| Necesidad | Qué dice la documentación | ¿Encaja? |
|---|---|---|
| Conectar | [Link de autorización](https://developers.ualabis.com.ar/v2/commercial-integrations/authentication-link): vuelve con `code` (vale 30 s) y `state`; se canjea por `username`, `client_id`, `client_secret_id` | Sí. `providerUserId` = `client_id`; las tres credenciales van como `refreshToken` (opaco, cifrado) |
| Token | [`POST /auth/token`](https://developers.ualabis.com.ar/v2/authentication/create), `client_credentials`; el ejemplo dura 24 h; sin refresh token | Sí: `refresh` pide uno nuevo, `refreshBeforeMs` corto |
| Crear cobro | [`POST /checkout`](https://developers.ualabis.com.ar/v2/orders/create): `amount` en pesos como texto, `callback_success`/`fail`, `notification_url`, `external_reference` | Sí. Mínimo $100 y máximo $9.999.999: el contrato **no** declara límites; un cobro fuera de rango daría 502 |
| Aviso | [Webhook](https://developers.ualabis.com.ar/v2/orders/create/webhook): `uuid`, `external_reference`, `status`; reintenta hasta 3 veces; **no documenta firma** ni cuenta | Sí, con cuidado: el adaptador pone en `notification_url` la cuenta y su propia firma (el contexto trae `accountId`). Aun así el estado se consulta |
| Consultar | [`GET /orders/:uuid`](https://developers.ualabis.com.ar/v2/orders/get): `PENDING`, `PROCESSED`, `APPROVED`, `REJECTED`, `REFUNDED` | Sí: `PROCESSED`/`APPROVED` → aprobado, `REFUNDED` → revertido |
| Reconciliar | [`GET /orders`](https://developers.ualabis.com.ar/v2/orders/find) con `fromDate`/`toDate` (por **creación**) y `last_search_key` | En parte: una devolución de una orden creada hace más de 72 h no aparecería |
| [Ambientes](https://developers.ualabis.com.ar/v2/ambientes) | Test y producción separados; el webhook exige URL pública | Sí |

Sin verificar: firma del webhook (no figura, puede existir); moneda y unidad de `amount` en las
respuestas; si la orden vence (el contrato manda `expiresAt` y el adaptador tendría que
ignorarlo); idempotencia al crear; devoluciones parciales; fecha de acreditación (habría que
usar `updated_date` o el `changelog`); vencimiento y revocación de las credenciales del link;
si el enlace de autorización tiene un ambiente de test (solo se ven URLs de producción);
requisitos comerciales para operar como integrador. Los ejemplos usan `limit=100` aunque el
texto dice menos de 50, y escriben `PROCCESED` además de `PROCESSED`.

## Consecuencias

- La clave primaria de `payment_integrations` pasa a `(organization_id, provider)`. Es el único
  cambio no aditivo: no borra datos, pero una API anterior no podría reconectar mientras corre
  sobre la base migrada.
- `/mercado-pago*` se mantiene para el frontend actual.
- Cambiar de **cuenta** dentro del mismo proveedor reemplaza la anterior (como antes): los avisos
  de la cuenta vieja ya no se procesan.
- Una cuenta conectada pero inactiva sigue sin poder usarse en otro club hasta desconectarla.
