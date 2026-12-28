-- La cuenta del socio (`miclub_member`) todavía leía por SQL columnas internas de disciplinas:
--   * `enrollments.exception_reason`                  el motivo que escribió el club.
--   * `enrollments.created_by_user_id`, `ended_by_user_id`
--   * `category_equivalences.confirmed_by_user_id`    quién del club hizo cada cosa.
-- Mismo patrón que `member_payments_column_grants`: de privilegio por tabla a privilegio por columna, solo lectura.
-- Las políticas del socio usan `organization_id`, `person_id` y `status`, que quedan. Un `SELECT *` o un `include`
-- de Prisma sin `select` sobre estas tablas, como socio, ahora falla: hay que pedir columnas.

REVOKE SELECT ON "enrollments", "category_equivalences" FROM "miclub_member";
GRANT SELECT ("id", "organization_id", "person_id", "discipline_id", "league_id", "started_on", "ended_on",
              "exception_equivalence_id", "created_at", "updated_at")
    ON "enrollments" TO "miclub_member";
GRANT SELECT ("id", "organization_id", "league_id", "season_id", "name", "birth_year_from", "birth_year_to", "status",
              "confirmed_at", "created_at", "updated_at")
    ON "category_equivalences" TO "miclub_member";
