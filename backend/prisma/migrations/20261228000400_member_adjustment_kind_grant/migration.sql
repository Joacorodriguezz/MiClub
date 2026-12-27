-- `member_internal_columns_grants` se escribió antes de que `disciplines` agregara columnas a `charge_adjustments`
-- y dejó afuera `kind` (BONUS / DISCOUNT / SCHOLARSHIP...): el estado de cuenta del socio lo lee y fallaba con
-- "permission denied". `kind` es la clasificación que el socio ve en su cuenta. `discount_rule_id` y
-- `scholarship_id` siguen sin permiso: son referencias internas del club.
GRANT SELECT ("kind") ON "charge_adjustments" TO "miclub_member";
