-- DT 3: estatura y peso de los jugadores. Son datos del cuerpo, muchas veces de menores: permiso propio.

CREATE OR REPLACE FUNCTION "app_permission_catalog"() RETURNS text[]
    LANGUAGE sql IMMUTABLE SET search_path = public AS $$
    SELECT ARRAY[
        'members.view', 'members.edit', 'finance.view', 'payments.record', 'payments.void', 'billing.issue',
        'discounts.manage', 'debtors.notify', 'transfers.reconcile', 'pricing.manage', 'club.settings', 'people.invite',
        'squad.view', 'matches.edit', 'measurements.manage'
    ]::text[]
$$;

-- Una medición nueva no pisa la anterior. Si se cargó mal, se anula y se carga otra.
CREATE TABLE "body_measurements" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "measured_on" DATE NOT NULL,
    "height_mm" INTEGER,
    "weight_g" INTEGER,
    "created_by_user_id" UUID NOT NULL,
    "request_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMPTZ(6),
    "voided_by_user_id" UUID,

    CONSTRAINT "body_measurements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "body_measurements_values_check" CHECK (
        ("height_mm" IS NOT NULL OR "weight_g" IS NOT NULL) AND "height_mm" BETWEEN 500 AND 2500 AND "weight_g" BETWEEN 5000 AND 300000)
);
CREATE UNIQUE INDEX "body_measurements_organization_id_request_id_person_id_key" ON "body_measurements"("organization_id", "request_id", "person_id");
CREATE INDEX "body_measurements_organization_id_person_id_measured_on_idx" ON "body_measurements"("organization_id", "person_id", "measured_on");
ALTER TABLE "body_measurements" ADD CONSTRAINT "body_measurements_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "body_measurements" ADD CONSTRAINT "body_measurements_organization_id_person_id_fkey"
    FOREIGN KEY ("organization_id", "person_id") REFERENCES "people"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "body_measurements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "body_measurements" FORCE ROW LEVEL SECURITY;
CREATE POLICY "body_measurements_tenant_isolation" ON "body_measurements" FOR ALL TO "miclub_app"
    USING ("organization_id" = "app_current_organization_id"()) WITH CHECK ("organization_id" = "app_current_organization_id"());
CREATE POLICY "body_measurements_owner" ON "body_measurements" FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
-- Lo medido no se cambia: solo se puede anular.
GRANT SELECT, INSERT ON "body_measurements" TO "miclub_app";
GRANT UPDATE ("voided_at", "voided_by_user_id") ON "body_measurements" TO "miclub_app";
