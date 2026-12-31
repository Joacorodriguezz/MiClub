-- Auditoría de cobros. Solo aditiva: dos tablas nuevas y un motivo más en `payment_reviews`.

-- El pedido original de cada pago cargado con Idempotency-Key. Los pagos anteriores no lo tienen.
CREATE TABLE "payment_requests" (
    "payment_id" UUID NOT NULL,
    "organization_id" UUID NOT NULL,
    "request" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_requests_pkey" PRIMARY KEY ("payment_id")
);
CREATE UNIQUE INDEX "payment_requests_organization_id_payment_id_key" ON "payment_requests"("organization_id", "payment_id");

-- «Dejar el recargo»: quién y cuándo sacó un recargo de la lista para revisar.
CREATE TABLE "late_fee_dismissals" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "charge_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "late_fee_dismissals_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "late_fee_dismissals_organization_id_charge_id_idx" ON "late_fee_dismissals"("organization_id", "charge_id");

ALTER TABLE "payment_requests"
    ADD CONSTRAINT "payment_requests_payment_fkey" FOREIGN KEY ("organization_id", "payment_id")
        REFERENCES "payments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "late_fee_dismissals"
    ADD CONSTRAINT "late_fee_dismissals_charge_fkey" FOREIGN KEY ("organization_id", "charge_id")
        REFERENCES "charges"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "payment_reviews" DROP CONSTRAINT "payment_reviews_reason_check";
ALTER TABLE "payment_reviews" ADD CONSTRAINT "payment_reviews_reason_check"
    CHECK ("reason" IN ('ONLINE_EXCESS', 'TRANSFER_EXCESS', 'ADVANCE_SHORT'));

DO $$
DECLARE t TEXT;
BEGIN
    FOREACH t IN ARRAY ARRAY['payment_requests', 'late_fee_dismissals'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO "miclub_app" USING ("organization_id" = "app_current_organization_id"()) WITH CHECK ("organization_id" = "app_current_organization_id"())', t || '_tenant_isolation', t);
        EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO CURRENT_USER USING (true)', t || '_owner_read', t);
    END LOOP;
END $$;
-- Inmutables: solo se insertan. El socio no las lee.
GRANT SELECT, INSERT ON "payment_requests", "late_fee_dismissals" TO "miclub_app";
