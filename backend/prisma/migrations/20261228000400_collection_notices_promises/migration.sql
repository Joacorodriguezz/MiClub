-- Avisos de cobranza y promesas de pago (solo se agregan). El envío del aviso sigue siendo manual (WhatsApp):
-- acá solo queda el registro de que se hizo, quién, cuándo y por qué canal.
--
-- Todo lo que sale de estas tablas (avisado, promesa cumplida, promesa vencida) se DERIVA de los pagos y de
-- la fecha: no se guarda ningún estado. Son datos internos del club: el socio (`miclub_member`) no recibe
-- ningún privilegio sobre ellas.

CREATE TYPE "notice_channel" AS ENUM ('WHATSAPP', 'PHONE', 'EMAIL', 'IN_PERSON', 'OTHER');

CREATE TABLE "collection_notices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "channel" "notice_channel" NOT NULL,
    "note" TEXT,
    "request_id" UUID,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collection_notices_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "payment_promises" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "promised_on" DATE NOT NULL,
    /** Lo que se prometió pagar, en centavos. */
    "amount_cents" BIGINT NOT NULL,
    "note" TEXT,
    "request_id" UUID,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_promises_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "collection_notices_organization_id_account_id_created_at_idx"
    ON "collection_notices"("organization_id", "account_id", "created_at" DESC);
CREATE INDEX "payment_promises_organization_id_account_id_created_at_idx"
    ON "payment_promises"("organization_id", "account_id", "created_at" DESC);
CREATE UNIQUE INDEX "collection_notices_organization_id_request_id_key"
    ON "collection_notices"("organization_id", "request_id") WHERE "request_id" IS NOT NULL;
CREATE UNIQUE INDEX "payment_promises_organization_id_request_id_key"
    ON "payment_promises"("organization_id", "request_id") WHERE "request_id" IS NOT NULL;

ALTER TABLE "collection_notices" ADD CONSTRAINT "collection_notices_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "collection_notices" ADD CONSTRAINT "collection_notices_organization_id_account_id_fkey"
    FOREIGN KEY ("organization_id", "account_id") REFERENCES "accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "collection_notices" ADD CONSTRAINT "collection_notices_created_by_user_id_fkey"
    FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_promises" ADD CONSTRAINT "payment_promises_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_promises" ADD CONSTRAINT "payment_promises_organization_id_account_id_fkey"
    FOREIGN KEY ("organization_id", "account_id") REFERENCES "accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_promises" ADD CONSTRAINT "payment_promises_created_by_user_id_fkey"
    FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "collection_notices" ADD CONSTRAINT "collection_notices_note_check"
    CHECK ("note" IS NULL OR length("note") BETWEEN 1 AND 500);
ALTER TABLE "payment_promises"
    ADD CONSTRAINT "payment_promises_amount_check" CHECK ("amount_cents" > 0),
    ADD CONSTRAINT "payment_promises_note_check" CHECK ("note" IS NULL OR length("note") BETWEEN 1 AND 500);

-- Solo se agregan (regla 6): ni UPDATE ni DELETE, ni siquiera el dueño de las tablas.
CREATE FUNCTION "app_forbid_collection_change"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Los avisos y las promesas no se modifican ni se borran: se agrega uno nuevo';
END
$$;
CREATE TRIGGER "collection_notices_append_only" BEFORE UPDATE OR DELETE ON "collection_notices"
    FOR EACH ROW EXECUTE FUNCTION "app_forbid_collection_change"();
CREATE TRIGGER "payment_promises_append_only" BEFORE UPDATE OR DELETE ON "payment_promises"
    FOR EACH ROW EXECUTE FUNCTION "app_forbid_collection_change"();

-- Aislamiento por club (RLS forzada) y permisos mínimos: el rol de clubes lee y agrega; el socio, nada.
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['collection_notices', 'payment_promises']
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO miclub_app USING (organization_id = app_current_organization_id())', t || '_tenant_select', t);
        EXECUTE format('CREATE POLICY %I ON %I FOR INSERT TO miclub_app WITH CHECK (organization_id = app_current_organization_id())', t || '_tenant_insert', t);
        EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true)', t || '_owner', t);
        EXECUTE format('GRANT SELECT, INSERT ON %I TO miclub_app', t);
    END LOOP;
END
$$;
