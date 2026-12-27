-- La cuenta del socio (`miclub_member`) leía por SQL TODAS las columnas de `payments`, incluidas las
-- que son del club y no del socio:
--   * `notes`               notas internas del tesorero.
--   * `recorded_by_user_id` quién cargó el pago (un usuario de la plataforma).
--   * `request_id`          la clave de idempotencia del pedido que lo creó.
-- La API ya no las mostraba (`publicPayment`), pero el rol de base las podía leer: el aislamiento es de la
-- base, no del código. Se pasa de privilegio por tabla a privilegio por columna, con lo que el socio ve
-- de su pago (el de su cuenta, por la política `payments_member_own`) lo mismo que ve en su pantalla.
--
-- Sigue siendo SOLO lectura. Las políticas que leen `payments` (la propia, y las de `payment_allocations`
-- y `payment_reversals`) usan solo `id`, `organization_id` y `account_id`, que quedan.
-- Los ORDER BY / WHERE del estado de cuenta usan `paid_at`, `created_at` e `id`, que también quedan.
-- Una consulta con `SELECT *` (o un `include` de Prisma sin `select`) como socio ahora falla: hay que pedir columnas.

REVOKE SELECT ON "payments" FROM "miclub_member";
GRANT SELECT ("id", "organization_id", "account_id", "amount_cents", "currency", "method", "paid_at", "external_reference", "created_at")
    ON "payments" TO "miclub_member";
