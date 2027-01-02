-- DT 4: antropometría. La toma el nutricionista. Son datos del cuerpo, muchas veces de menores: permiso propio.

CREATE OR REPLACE FUNCTION "app_permission_catalog"() RETURNS text[]
    LANGUAGE sql IMMUTABLE SET search_path = public AS $$
    SELECT ARRAY[
        'members.view', 'members.edit', 'finance.view', 'payments.record', 'payments.void', 'billing.issue',
        'discounts.manage', 'debtors.notify', 'transfers.reconcile', 'pricing.manage', 'club.settings', 'people.invite',
        'squad.view', 'matches.edit', 'measurements.manage', 'anthropometry.manage'
    ]::text[]
$$;

-- Todas las medidas van en décimas de milímetro. Una toma no se cambia: si se cargó mal, se anula y se carga otra.
CREATE TABLE "anthropometries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "measured_on" DATE NOT NULL,
    "triceps_fold" INTEGER,
    "subscapular_fold" INTEGER,
    "biceps_fold" INTEGER,
    "iliac_crest_fold" INTEGER,
    "supraspinale_fold" INTEGER,
    "abdominal_fold" INTEGER,
    "thigh_fold" INTEGER,
    "calf_fold" INTEGER,
    "relaxed_arm_girth" INTEGER,
    "flexed_arm_girth" INTEGER,
    "waist_girth" INTEGER,
    "hip_girth" INTEGER,
    "thigh_girth" INTEGER,
    "calf_girth" INTEGER,
    "humerus_breadth" INTEGER,
    "wrist_breadth" INTEGER,
    "femur_breadth" INTEGER,
    "sitting_height" INTEGER,
    "arm_span" INTEGER,
    "created_by_user_id" UUID NOT NULL,
    "request_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMPTZ(6),
    "voided_by_user_id" UUID,

    CONSTRAINT "anthropometries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "anthropometries_some_value_check" CHECK (num_nonnulls(
        "triceps_fold", "subscapular_fold", "biceps_fold", "iliac_crest_fold", "supraspinale_fold",
        "abdominal_fold", "thigh_fold", "calf_fold", "relaxed_arm_girth", "flexed_arm_girth",
        "waist_girth", "hip_girth", "thigh_girth", "calf_girth", "humerus_breadth",
        "wrist_breadth", "femur_breadth", "sitting_height", "arm_span") > 0),
    CONSTRAINT "anthropometries_values_check" CHECK (
        "triceps_fold" BETWEEN 10 AND 1000
        AND "subscapular_fold" BETWEEN 10 AND 1000
        AND "biceps_fold" BETWEEN 10 AND 1000
        AND "iliac_crest_fold" BETWEEN 10 AND 1000
        AND "supraspinale_fold" BETWEEN 10 AND 1000
        AND "abdominal_fold" BETWEEN 10 AND 1000
        AND "thigh_fold" BETWEEN 10 AND 1000
        AND "calf_fold" BETWEEN 10 AND 1000
        AND "relaxed_arm_girth" BETWEEN 500 AND 20000
        AND "flexed_arm_girth" BETWEEN 500 AND 20000
        AND "waist_girth" BETWEEN 500 AND 20000
        AND "hip_girth" BETWEEN 500 AND 20000
        AND "thigh_girth" BETWEEN 500 AND 20000
        AND "calf_girth" BETWEEN 500 AND 20000
        AND "humerus_breadth" BETWEEN 200 AND 2000
        AND "wrist_breadth" BETWEEN 200 AND 2000
        AND "femur_breadth" BETWEEN 200 AND 2000
        AND "sitting_height" BETWEEN 3000 AND 15000
        AND "arm_span" BETWEEN 5000 AND 25000)
);
CREATE UNIQUE INDEX "anthropometries_organization_id_request_id_key" ON "anthropometries"("organization_id", "request_id");
CREATE INDEX "anthropometries_organization_id_person_id_measured_on_idx" ON "anthropometries"("organization_id", "person_id", "measured_on");
ALTER TABLE "anthropometries" ADD CONSTRAINT "anthropometries_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "anthropometries" ADD CONSTRAINT "anthropometries_organization_id_person_id_fkey"
    FOREIGN KEY ("organization_id", "person_id") REFERENCES "people"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "anthropometries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "anthropometries" FORCE ROW LEVEL SECURITY;
CREATE POLICY "anthropometries_tenant_isolation" ON "anthropometries" FOR ALL TO "miclub_app"
    USING ("organization_id" = "app_current_organization_id"()) WITH CHECK ("organization_id" = "app_current_organization_id"());
CREATE POLICY "anthropometries_owner" ON "anthropometries" FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
-- Lo medido no se cambia: solo se puede anular.
GRANT SELECT, INSERT ON "anthropometries" TO "miclub_app";
GRANT UPDATE ("voided_at", "voided_by_user_id") ON "anthropometries" TO "miclub_app";
