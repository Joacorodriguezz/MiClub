-- Reglas de cobro por club: recargo por mora y alta a mitad de mes (doc 02). Solo aditiva: una tabla
-- nueva, una columna nulable en `charges` y funciones nuevas. No cambia políticas de tablas existentes.

CREATE TYPE "late_fee_kind" AS ENUM ('FIXED', 'PERCENT');
CREATE TYPE "join_proration" AS ENUM ('FULL_MONTH', 'PRORATED', 'NEXT_MONTH');

CREATE TABLE "collection_rules" (
    "organization_id" UUID NOT NULL,
    "late_fee_enabled" BOOLEAN NOT NULL DEFAULT false,
    "late_fee_kind" "late_fee_kind",
    "late_fee_fixed_cents" BIGINT,
    "late_fee_percent_bp" INTEGER,
    "late_fee_days" INTEGER,
    "late_fee_enabled_on" DATE,
    "join_proration" "join_proration" NOT NULL DEFAULT 'FULL_MONTH',
    "updated_by_user_id" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collection_rules_pkey" PRIMARY KEY ("organization_id")
);

ALTER TABLE "collection_rules" ADD CONSTRAINT "collection_rules_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "collection_rules"
    ADD CONSTRAINT "collection_rules_fixed_check" CHECK ("late_fee_fixed_cents" > 0),
    ADD CONSTRAINT "collection_rules_percent_check" CHECK ("late_fee_percent_bp" BETWEEN 1 AND 10000),
    ADD CONSTRAINT "collection_rules_days_check" CHECK ("late_fee_days" BETWEEN 1 AND 365),
    ADD CONSTRAINT "collection_rules_enabled_check" CHECK (NOT "late_fee_enabled" OR (
        "late_fee_kind" IS NOT NULL AND "late_fee_days" IS NOT NULL AND "late_fee_enabled_on" IS NOT NULL
        AND (("late_fee_kind" = 'FIXED' AND "late_fee_fixed_cents" IS NOT NULL)
             OR ("late_fee_kind" = 'PERCENT' AND "late_fee_percent_bp" IS NOT NULL))));

ALTER TABLE "collection_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "collection_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY "collection_rules_tenant_isolation" ON "collection_rules"
    FOR ALL TO "miclub_app"
    USING ("organization_id" = "app_current_organization_id"())
    WITH CHECK ("organization_id" = "app_current_organization_id"());
-- Para `app_enqueue_late_fees` (SECURITY DEFINER), que recorre los clubes con la regla encendida.
CREATE POLICY "collection_rules_owner" ON "collection_rules" FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE ON "collection_rules" TO "miclub_app";

-- El recargo apunta a la cuota que lo origina. El índice único es la garantía de "una sola vez por cuota",
-- también ante reintentos, corridas simultáneas o un recargo anulado.
ALTER TABLE "charges" ADD COLUMN "source_charge_id" UUID;
ALTER TABLE "charges" ADD CONSTRAINT "charges_organization_id_source_charge_id_fkey"
    FOREIGN KEY ("organization_id", "source_charge_id") REFERENCES "charges"("organization_id", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "charges" ADD CONSTRAINT "charges_source_check"
    CHECK ("source_charge_id" IS NULL OR "type" = 'LATE_FEE');
CREATE UNIQUE INDEX "charges_late_fee_source_key" ON "charges" ("organization_id", "source_charge_id")
    WHERE "source_charge_id" IS NOT NULL;

-- Sin recargo sobre recargo ni sobre otra cuenta: el origen es una cuota de la misma cuenta.
CREATE FUNCTION "app_check_late_fee_source"() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM charges c WHERE c.organization_id = NEW.organization_id
                   AND c.id = NEW.source_charge_id AND c.account_id = NEW.account_id AND c.type = 'FEE') THEN
        RAISE EXCEPTION 'Un recargo sale de una cuota de la misma cuenta';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER "charges_late_fee_source" BEFORE INSERT ON "charges"
    FOR EACH ROW WHEN (NEW.source_charge_id IS NOT NULL) EXECUTE FUNCTION "app_check_late_fee_source"();

-- Un trabajo por club con el recargo encendido y por hora (hora de Argentina), aunque lo pidan varios procesos.
CREATE FUNCTION "app_enqueue_late_fees"() RETURNS void
    LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    INSERT INTO jobs (organization_id, type, payload, dedupe_key)
    SELECT r.organization_id, 'finance.late-fees', '{}'::jsonb,
           'late-fees:' || to_char(now() AT TIME ZONE 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD"T"HH24')
    FROM collection_rules r
    JOIN organizations o ON o.id = r.organization_id AND o.deleted_at IS NULL
    WHERE r.late_fee_enabled
    ON CONFLICT DO NOTHING
$$;

DO $$
DECLARE r text;
BEGIN
    REVOKE ALL ON FUNCTION "app_enqueue_late_fees"() FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION "app_enqueue_late_fees"() TO "miclub_app";
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
            EXECUTE format('REVOKE ALL ON FUNCTION "app_enqueue_late_fees"() FROM %I', r);
        END IF;
    END LOOP;
END
$$;
