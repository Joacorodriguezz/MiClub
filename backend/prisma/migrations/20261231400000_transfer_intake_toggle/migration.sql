-- Conserva el acceso de clubes con movimientos bancarios ya cargados.
-- El dueño de estas tablas tiene RLS forzada: se relaja y restaura dentro de una transacción.
BEGIN;

ALTER TABLE "collection_rules" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "transfers" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "organization_memberships" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" NO FORCE ROW LEVEL SECURITY;

ALTER TABLE "collection_rules" ADD COLUMN "transfers_enabled" BOOLEAN NOT NULL DEFAULT false;

WITH active AS (
    SELECT DISTINCT ON (t."organization_id") t."organization_id", m."user_id"
    FROM "transfers" t
    JOIN "organization_memberships" m ON m."organization_id" = t."organization_id" AND m."role" = 'OWNER'
    ORDER BY t."organization_id", m."user_id"
), enabled AS (
    INSERT INTO "collection_rules" ("organization_id", "transfers_enabled", "updated_by_user_id")
    SELECT "organization_id", true, user_id FROM active
    ON CONFLICT ("organization_id") DO UPDATE SET "transfers_enabled" = true
    WHERE NOT "collection_rules"."transfers_enabled"
    RETURNING "organization_id", "updated_by_user_id"
)
INSERT INTO "audit_logs" ("organization_id", "entity", "entity_id", "action", "before", "after", "user_id")
SELECT "organization_id", 'collection_rules', "organization_id", 'update', '{"transfersEnabled":false}'::jsonb,
       '{"transfersEnabled":true}'::jsonb, NULL FROM enabled;

ALTER TABLE "collection_rules" FORCE ROW LEVEL SECURITY;
ALTER TABLE "transfers" FORCE ROW LEVEL SECURITY;
ALTER TABLE "organization_memberships" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;
COMMIT;
