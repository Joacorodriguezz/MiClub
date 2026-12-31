-- Correcciones de la revisión de cobros. No borra ni fusiona nada.

-- Es atómica: si algo falla no queda la política temporal abierta.
BEGIN;

-- 1. DNI guardados con ceros adelante o puntos («07123456» y «7123456» eran dos personas). Se normalizan donde no
--    hay choque entre socios vigentes; los que chocan quedan como están y se listan en `GET /people/dni-conflicts`.
--    El dueño no escribe en `people` (RLS forzada): la política es solo para esta migración.
CREATE POLICY "people_dni_fix" ON "people" FOR UPDATE TO CURRENT_USER USING (true) WITH CHECK (true);

WITH compact AS (
    SELECT id, organization_id, status, regexp_replace(upper(regexp_replace(dni, '[.[:space:]-]', '', 'g')), '^DNI:?', '') AS c
    FROM people WHERE dni IS NOT NULL),
keyed AS (
    SELECT id, organization_id, status,
           CASE WHEN c ~ '^[0-9]+$' AND length(ltrim(c, '0')) >= 6 THEN ltrim(c, '0')
                WHEN c ~ '^[A-Z]{1,3}[0-9]{5,9}$' THEN c END AS key
    FROM compact),
clash AS (
    SELECT organization_id, key FROM keyed WHERE status <> 'INACTIVE' AND key IS NOT NULL
    GROUP BY organization_id, key HAVING count(*) > 1)
UPDATE people p SET dni = k.key
FROM keyed k
WHERE p.id = k.id AND k.key IS NOT NULL AND p.dni <> k.key
  AND NOT EXISTS (SELECT 1 FROM clash x WHERE x.organization_id = k.organization_id AND x.key = k.key);

DROP POLICY "people_dni_fix" ON "people";

-- 2. Una beca o anulación posterior a un adelanto pago devuelve lo que sobra con un contraasiento. Solo se desaplica
--    un recargo, o una cuota hasta lo que los adelantos de ese pago le aplicaron, siempre de la cuenta del pago.
CREATE OR REPLACE FUNCTION "app_check_allocation_release"() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_type text; v_advanced bigint; v_released bigint;
BEGIN
    SELECT c.type::text INTO v_type FROM charges c
        JOIN payments p ON p.organization_id = c.organization_id AND p.account_id = c.account_id AND p.id = NEW.payment_id
        WHERE c.organization_id = NEW.organization_id AND c.id = NEW.charge_id;
    IF v_type IS NULL OR v_type NOT IN ('LATE_FEE', 'FEE') THEN
        RAISE EXCEPTION 'Solo se puede desaplicar un recargo o lo que aplicó un adelanto, de la cuenta del pago';
    END IF;
    IF v_type = 'FEE' THEN
        SELECT COALESCE(SUM(s.applied_cents), 0) INTO v_advanced FROM payment_advance_settlements s
            JOIN payment_advances v ON v.organization_id = s.organization_id AND v.id = s.advance_id
            WHERE s.organization_id = NEW.organization_id AND s.charge_id = NEW.charge_id AND v.payment_id = NEW.payment_id;
        SELECT COALESCE(-SUM(a.amount_cents), 0) INTO v_released FROM payment_allocations a
            WHERE a.organization_id = NEW.organization_id AND a.payment_id = NEW.payment_id AND a.charge_id = NEW.charge_id
              AND a.amount_cents < 0;
        IF v_released - NEW.amount_cents > v_advanced THEN
            RAISE EXCEPTION 'No se puede desaplicar más de lo que aplicó el adelanto';
        END IF;
    END IF;
    IF (SELECT COALESCE(SUM(a.amount_cents), 0) FROM payment_allocations a
        WHERE a.organization_id = NEW.organization_id AND a.payment_id = NEW.payment_id AND a.charge_id = NEW.charge_id)
       + NEW.amount_cents < 0 THEN
        RAISE EXCEPTION 'No se puede desaplicar más de lo aplicado';
    END IF;
    RETURN NEW;
END
$$;

-- 3. Devoluciones parciales informadas por el medio de cobro: esa plata ya no está disponible. Solo se insertan.
CREATE TABLE "payment_refunds" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payment_refunds_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_refunds_amount_check" CHECK ("amount_cents" > 0),
    CONSTRAINT "payment_refunds_payment_fkey" FOREIGN KEY ("organization_id", "payment_id")
        REFERENCES "payments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "payment_refunds_organization_id_payment_id_idx" ON "payment_refunds"("organization_id", "payment_id");
ALTER TABLE "payment_refunds" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_refunds" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payment_refunds_tenant_isolation" ON "payment_refunds" FOR ALL TO "miclub_app"
    USING ("organization_id" = "app_current_organization_id"()) WITH CHECK ("organization_id" = "app_current_organization_id"());
CREATE POLICY "payment_refunds_owner_read" ON "payment_refunds" FOR SELECT TO CURRENT_USER USING (true);
GRANT SELECT, INSERT ON "payment_refunds" TO "miclub_app";
GRANT SELECT ("id", "organization_id", "payment_id", "amount_cents") ON "payment_refunds" TO "miclub_member";
CREATE POLICY "payment_refunds_member_own" ON "payment_refunds" FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND "payment_id" IN (SELECT "id" FROM "payments"));

-- Lo que libera una devolución no lo decide ninguna persona.
ALTER TABLE "payment_advance_releases" ALTER COLUMN "user_id" DROP NOT NULL;
ALTER TABLE "payment_reviews" DROP CONSTRAINT "payment_reviews_reason_check";
ALTER TABLE "payment_reviews" ADD CONSTRAINT "payment_reviews_reason_check"
    CHECK ("reason" IN ('ONLINE_EXCESS', 'TRANSFER_EXCESS', 'ADVANCE_SHORT', 'PARTIAL_REFUND'));

-- 4. Un adelanto solo reserva plata libre del pago (ni aplicada, ni ya reservada, ni devuelta)...
CREATE OR REPLACE FUNCTION "app_check_payment_advance"() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE
    v_payment "payments"%ROWTYPE;
    v_total BIGINT;
    v_taken BIGINT;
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
    SELECT (SELECT COALESCE(SUM(amount_cents), 0) FROM payment_allocations WHERE payment_id = NEW.payment_id)
         + (SELECT COALESCE(SUM(v.amount_cents - COALESCE(s.applied_cents, 0)), 0) FROM payment_advances v
            LEFT JOIN payment_advance_settlements s ON s.advance_id = v.id
            WHERE v.payment_id = NEW.payment_id
              AND NOT EXISTS (SELECT 1 FROM payment_advance_releases x WHERE x.advance_id = v.id))
         + (SELECT COALESCE(SUM(amount_cents), 0) FROM payment_refunds WHERE payment_id = NEW.payment_id)
      INTO v_taken;
    IF v_taken + NEW."amount_cents" > v_payment."amount_cents" THEN
        RAISE EXCEPTION 'El adelanto solo puede reservar plata libre del pago' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;

-- ...y un cruce solo asienta la cuota de ese mes, concepto y cuenta, hasta lo que ese pago le aplicó.
CREATE FUNCTION "app_check_advance_settlement"() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_advance "payment_advances"%ROWTYPE;
BEGIN
    SELECT * INTO v_advance FROM payment_advances WHERE organization_id = NEW.organization_id AND id = NEW.advance_id;
    IF NOT FOUND
       OR EXISTS (SELECT 1 FROM payment_advance_releases x WHERE x.advance_id = NEW.advance_id)
       OR NOT EXISTS (
           SELECT 1 FROM charges c
           JOIN billing_periods bp ON bp.organization_id = c.organization_id AND bp.id = c.billing_period_id
           WHERE c.organization_id = NEW.organization_id AND c.id = NEW.charge_id AND c.type = 'FEE'
             AND c.account_id = v_advance.account_id AND bp.year = v_advance.year AND bp.month = v_advance.month
             AND c.person_id IS NOT DISTINCT FROM v_advance.person_id
             AND c.discipline_id IS NOT DISTINCT FROM v_advance.discipline_id)
       OR NEW.applied_cents > v_advance.amount_cents
       OR NEW.applied_cents
          + (SELECT COALESCE(SUM(s.applied_cents), 0) FROM payment_advance_settlements s
             JOIN payment_advances v ON v.id = s.advance_id
             WHERE s.charge_id = NEW.charge_id AND v.payment_id = v_advance.payment_id)
          > (SELECT COALESCE(SUM(a.amount_cents), 0) FROM payment_allocations a
             WHERE a.payment_id = v_advance.payment_id AND a.charge_id = NEW.charge_id) THEN
        RAISE EXCEPTION 'El cruce no corresponde a ese adelanto' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER "payment_advance_settlements_check" BEFORE INSERT ON "payment_advance_settlements"
    FOR EACH ROW EXECUTE FUNCTION "app_check_advance_settlement"();

COMMIT;
