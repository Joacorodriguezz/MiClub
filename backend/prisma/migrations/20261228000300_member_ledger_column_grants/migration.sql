-- La cuenta del socio (`miclub_member`) todavía leía por SQL dos columnas que dicen qué persona del club
-- hizo algo:
--   * `charges.created_by_user_id`   quién cargó el cargo.
--   * `payment_reversals.user_id`    quién revirtió un pago.
-- Son datos del personal del club, no del socio. Mismo patrón que `member_payments_column_grants` y
-- `member_internal_columns_grants` (PR #37): de privilegio por tabla a privilegio por columna, solo lectura.
--
-- Las políticas del socio usan `organization_id`, `account_id` y `payment_id`, que quedan. Un `SELECT *` o un
-- `include` de Prisma sin `select` sobre estas tablas, como socio, ahora falla: hay que pedir columnas.
--
-- También se concede `charge_adjustments.kind` (origen del descuento: beca, hermano, multidisciplina). No
-- identifica a nadie y la pantalla la necesita para ocultar el motivo interno de una beca. Si la migración de
-- permisos de `charge_adjustments` de #37 corre antes, esto la completa; si corre después de esta, no la pisa
-- porque esta migración se ordena detrás de aquéllas.

REVOKE SELECT ON "charges", "payment_reversals" FROM "miclub_member";
GRANT SELECT ("id", "organization_id", "account_id", "billing_period_id", "type", "concept", "amount_cents", "currency",
              "due_date", "created_at", "person_id", "discipline_id", "enrollment_id")
    ON "charges" TO "miclub_member";
GRANT SELECT ("payment_id", "organization_id", "reason", "created_at") ON "payment_reversals" TO "miclub_member";
GRANT SELECT ("kind") ON "charge_adjustments" TO "miclub_member";
