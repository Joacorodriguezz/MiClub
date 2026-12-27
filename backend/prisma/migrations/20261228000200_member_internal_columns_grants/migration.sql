-- Continuación de `member_payments_column_grants`. Después de esa migración, la cuenta del socio
-- (`miclub_member`) todavía leía por SQL columnas internas de otras tablas del ledger y del padrón:
--   * `charge_adjustments.user_id`          quién bonificó o anuló un cargo.
--   * `billing_periods.issued_by_user_id`   quién emitió el período.
--   * `person_user_links.created_by_user_id`, `revoked_by_user_id`, `invitation_id`:
--                                           quién invitó o dio de baja el acceso, y con qué invitación.
-- Son usuarios de la plataforma (el personal del club), no datos del socio: el aislamiento es de la base, no
-- del código. La API ya no los muestra; ahora el rol tampoco puede leerlos.
--
-- Sigue siendo SOLO lectura. Las políticas del socio usan `organization_id`, `account_id`, `charge_id`,
-- `payment_id`, `person_id` y `user_id` (del vínculo), que quedan. Un `SELECT *` o un `include` de Prisma sin
-- `select` sobre estas tablas, como socio, ahora falla: hay que pedir columnas.
--
-- Pendiente (toca el código de `finance`, que el estado de cuenta lee con `include` y `select userId`):
-- `charges.created_by_user_id` y `payment_reversals.user_id` siguen legibles para el socio.

REVOKE SELECT ON "charge_adjustments", "billing_periods", "person_user_links" FROM "miclub_member";
GRANT SELECT ("id", "organization_id", "charge_id", "type", "amount_cents", "reason", "created_at")
    ON "charge_adjustments" TO "miclub_member";
GRANT SELECT ("id", "organization_id", "year", "month", "due_date", "status", "issued_at", "created_at", "updated_at")
    ON "billing_periods" TO "miclub_member";
GRANT SELECT ("id", "organization_id", "person_id", "user_id", "relation", "created_at", "revoked_at")
    ON "person_user_links" TO "miclub_member";
