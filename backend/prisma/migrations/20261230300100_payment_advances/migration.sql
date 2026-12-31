-- Adelanto de cuotas (doc 02). Solo aditiva: tablas nuevas y una columna nulable en `payment_intents`.
-- No cambia saldos a favor existentes ni políticas de tablas existentes.
--
-- Un adelanto es la parte de un pago reservada para la cuota de un mes y concepto. No es una aplicación:
-- la aplicación se hace cuando la cuota se emite, y queda asentada en `payment_advance_settlements`.

CREATE TABLE "payment_advances" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "year" INTEGER NOT NULL,
    "month" INTEGER NOT NULL,
    "person_id" UUID,
    "discipline_id" UUID,
    "amount_cents" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_advances_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_advances_amount_check" CHECK ("amount_cents" > 0),
    CONSTRAINT "payment_advances_month_check" CHECK ("month" BETWEEN 1 AND 12),
    CONSTRAINT "payment_advances_year_check" CHECK ("year" BETWEEN 2000 AND 2100)
);
CREATE UNIQUE INDEX "payment_advances_organization_id_id_key" ON "payment_advances"("organization_id", "id");
CREATE INDEX "payment_advances_organization_id_account_id_idx" ON "payment_advances"("organization_id", "account_id");
CREATE INDEX "payment_advances_payment_id_idx" ON "payment_advances"("payment_id");

CREATE TABLE "payment_advance_settlements" (
    "advance_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "charge_id" UUID NOT NULL,
    "applied_cents" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_advance_settlements_pkey" PRIMARY KEY ("advance_id"),
    CONSTRAINT "payment_advance_settlements_applied_check" CHECK ("applied_cents" >= 0)
);
CREATE UNIQUE INDEX "payment_advance_settlements_organization_id_advance_id_key"
    ON "payment_advance_settlements"("organization_id", "advance_id");

CREATE TABLE "payment_advance_releases" (
    "advance_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_advance_releases_pkey" PRIMARY KEY ("advance_id")
);
CREATE UNIQUE INDEX "payment_advance_releases_organization_id_advance_id_key"
    ON "payment_advance_releases"("organization_id", "advance_id");

-- Pagos con dinero de más que alguien tiene que mirar (pago online duplicado, transferencia mayor a la deuda).
CREATE TABLE "payment_reviews" (
    "payment_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "excess_cents" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMPTZ(6),
    "resolved_by_user_id" UUID,
    "resolution" TEXT,

    CONSTRAINT "payment_reviews_pkey" PRIMARY KEY ("payment_id"),
    CONSTRAINT "payment_reviews_reason_check" CHECK ("reason" IN ('ONLINE_EXCESS', 'TRANSFER_EXCESS')),
    CONSTRAINT "payment_reviews_excess_check" CHECK ("excess_cents" > 0)
);
CREATE UNIQUE INDEX "payment_reviews_organization_id_payment_id_key" ON "payment_reviews"("organization_id", "payment_id");

-- Lo que el pago online va a adelantar: cuotas y montos congelados al crear la intención.
ALTER TABLE "payment_intents" ADD COLUMN "advances" JSONB;

ALTER TABLE "payment_advances"
    ADD CONSTRAINT "payment_advances_payment_fkey" FOREIGN KEY ("organization_id", "payment_id")
        REFERENCES "payments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "payment_advances_account_fkey" FOREIGN KEY ("organization_id", "account_id")
        REFERENCES "accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "payment_advances_person_fkey" FOREIGN KEY ("organization_id", "person_id")
        REFERENCES "people"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "payment_advances_discipline_fkey" FOREIGN KEY ("organization_id", "discipline_id")
        REFERENCES "disciplines"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_advance_settlements"
    ADD CONSTRAINT "payment_advance_settlements_advance_fkey" FOREIGN KEY ("organization_id", "advance_id")
        REFERENCES "payment_advances"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "payment_advance_settlements_charge_fkey" FOREIGN KEY ("organization_id", "charge_id")
        REFERENCES "charges"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_advance_releases"
    ADD CONSTRAINT "payment_advance_releases_advance_fkey" FOREIGN KEY ("organization_id", "advance_id")
        REFERENCES "payment_advances"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_reviews"
    ADD CONSTRAINT "payment_reviews_payment_fkey" FOREIGN KEY ("organization_id", "payment_id")
        REFERENCES "payments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- El adelanto es de la misma cuenta que su pago y no supera su importe.
CREATE FUNCTION "app_check_payment_advance"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    v_payment "payments"%ROWTYPE;
    v_total BIGINT;
BEGIN
    SELECT * INTO v_payment FROM "payments"
        WHERE "organization_id" = NEW."organization_id" AND "id" = NEW."payment_id";
    IF NOT FOUND OR v_payment."account_id" <> NEW."account_id" THEN
        RAISE EXCEPTION 'El adelanto tiene que ser de la cuenta del pago' USING ERRCODE = 'check_violation';
    END IF;
    PERFORM app_lock_ledger_accounts(ARRAY[NEW."account_id"]);
    SELECT COALESCE(SUM("amount_cents"), 0) INTO v_total FROM "payment_advances" WHERE "payment_id" = NEW."payment_id";
    IF v_total + NEW."amount_cents" > v_payment."amount_cents" THEN
        RAISE EXCEPTION 'Los adelantos superan el importe del pago' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER "payment_advances_check" BEFORE INSERT ON "payment_advances"
    FOR EACH ROW EXECUTE FUNCTION "app_check_payment_advance"();

DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['payment_advances', 'payment_advance_settlements', 'payment_advance_releases', 'payment_reviews'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO "miclub_app" USING ("organization_id" = "app_current_organization_id"()) WITH CHECK ("organization_id" = "app_current_organization_id"())', t || '_tenant_isolation', t);
    END LOOP;
END $$;
-- Inmutables: solo se insertan. La revisión es lo único que se actualiza (quién la resolvió).
GRANT SELECT, INSERT ON "payment_advances", "payment_advance_settlements", "payment_advance_releases" TO "miclub_app";
GRANT SELECT, INSERT, UPDATE ON "payment_reviews" TO "miclub_app";

-- El socio ve los adelantos de sus pagos (siguen a `payments`, que ya filtra por cuenta vinculada).
GRANT SELECT ON "payment_advances", "payment_advance_settlements" TO "miclub_member";
GRANT SELECT ("advance_id", "organization_id", "reason", "created_at") ON "payment_advance_releases" TO "miclub_member";
CREATE POLICY "payment_advances_member_own" ON "payment_advances" FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND "payment_id" IN (SELECT "id" FROM "payments"));
CREATE POLICY "payment_advance_settlements_member_own" ON "payment_advance_settlements" FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND "advance_id" IN (SELECT "id" FROM "payment_advances"));
CREATE POLICY "payment_advance_releases_member_own" ON "payment_advance_releases" FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND "advance_id" IN (SELECT "id" FROM "payment_advances"));
