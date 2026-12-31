-- «Familia Acosta» en la cuenta de una sola persona de apellido Acosta: pasa a llamarse como esa persona. Solo si el
-- nombre es exactamente ese: el que eligió el club no se toca. El nombre no es plata ni cambia el
-- ledger. Queda auditado como cambio del sistema (sin usuario). Cuenta quien no está de baja; si no queda nadie, todos.
-- El dueño de las tablas no saltea RLS: sin esto no vería filas. En una transacción: si algo falla a mitad, RLS sigue forzada.
BEGIN;

ALTER TABLE "people" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "accounts" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" NO FORCE ROW LEVEL SECURITY;

WITH ranked AS (
    SELECT p."organization_id", p."account_id", p."first_name", p."last_name", p."status" <> 'INACTIVE' AS is_current,
           count(*) FILTER (WHERE p."status" <> 'INACTIVE') OVER w AS current_people, count(*) OVER w AS everyone
    FROM "people" p WINDOW w AS (PARTITION BY p."organization_id", p."account_id")
), alone AS (
    SELECT * FROM ranked WHERE (is_current AND current_people = 1) OR (current_people = 0 AND everyone = 1)
), renamed AS (
    UPDATE "accounts" a SET "name" = alone."last_name" || ', ' || alone."first_name"
    FROM alone, "accounts" old
    WHERE a."organization_id" = alone."organization_id" AND a."id" = alone."account_id"
      AND old."organization_id" = a."organization_id" AND old."id" = a."id" AND a."name" = 'Familia ' || alone."last_name"
    RETURNING a."organization_id", a."id", old."name" AS before_name, a."name" AS after_name
)
INSERT INTO "audit_logs" ("organization_id", "entity", "entity_id", "action", "before", "after")
SELECT "organization_id", 'account', "id", 'update', jsonb_build_object('name', before_name), jsonb_build_object('name', after_name) FROM renamed;

ALTER TABLE "people" FORCE ROW LEVEL SECURITY;
ALTER TABLE "accounts" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;

COMMIT;
