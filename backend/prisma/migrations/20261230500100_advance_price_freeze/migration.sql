-- Una cuota adelantada respeta el precio pagado: la suba se cubre al emitir con una bonificación «precio congelado»
-- y, si el pago se anula o se devuelve, con su contraasiento. Los cargos no se editan.
BEGIN;

ALTER TABLE "collection_rules" ADD COLUMN "freeze_advance_price" BOOLEAN NOT NULL DEFAULT true;

-- La regla y la cotización de cuando se pagó: un cambio posterior no quita un beneficio ya dado.
ALTER TABLE "payment_advances"
    ADD COLUMN "freeze_price" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "quoted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN "quoted_due_date" DATE;

-- Los trabajos emiten sin persona.
ALTER TABLE "charge_adjustments" ALTER COLUMN "user_id" DROP NOT NULL;
ALTER TABLE "charge_adjustments" ADD COLUMN "advance_id" UUID;
ALTER TABLE "charge_adjustments" ADD CONSTRAINT "charge_adjustments_organization_id_advance_id_fkey"
    FOREIGN KEY ("organization_id", "advance_id") REFERENCES "payment_advances"("organization_id", "id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "charge_adjustments_advance_id_idx" ON "charge_adjustments"("advance_id");
ALTER TABLE "charge_adjustments" DROP CONSTRAINT "charge_adjustments_amount_check";
ALTER TABLE "charge_adjustments" ADD CONSTRAINT "charge_adjustments_amount_check" CHECK (
    "amount_cents" <> 0 AND ("amount_cents" > 0 OR "advance_id" IS NOT NULL));
ALTER TABLE "charge_adjustments" ADD CONSTRAINT "charge_adjustments_price_freeze_check" CHECK (
    (COALESCE("kind"::text, '') = 'PRICE_FREEZE') = ("advance_id" IS NOT NULL)
    AND ("advance_id" IS NULL OR "type" = 'DISCOUNT')
    AND ("user_id" IS NOT NULL OR "advance_id" IS NOT NULL));

-- El congelado solo va a la cuota de su adelanto, y su contraasiento no supera lo congelado.
CREATE FUNCTION "app_check_price_freeze"() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF NEW.amount_cents > 0 AND NOT EXISTS (
        SELECT 1 FROM payment_advances v
        JOIN charges c ON c.organization_id = v.organization_id AND c.account_id = v.account_id AND c.type = 'FEE'
            AND c.person_id IS NOT DISTINCT FROM v.person_id AND c.discipline_id IS NOT DISTINCT FROM v.discipline_id
        JOIN billing_periods bp ON bp.organization_id = c.organization_id AND bp.id = c.billing_period_id
            AND bp.year = v.year AND bp.month = v.month
        WHERE v.organization_id = NEW.organization_id AND v.id = NEW.advance_id AND c.id = NEW.charge_id AND v.freeze_price
          AND NOT EXISTS (SELECT 1 FROM payment_reversals r WHERE r.payment_id = v.payment_id)) THEN
        RAISE EXCEPTION 'El precio congelado no corresponde a esa cuota' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.amount_cents < 0 AND (SELECT COALESCE(SUM(a.amount_cents), 0) FROM charge_adjustments a
            WHERE a.charge_id = NEW.charge_id AND a.advance_id = NEW.advance_id) + NEW.amount_cents < 0 THEN
        RAISE EXCEPTION 'No se puede revertir más de lo congelado' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER "charge_adjustments_price_freeze" BEFORE INSERT ON "charge_adjustments"
    FOR EACH ROW WHEN (NEW.advance_id IS NOT NULL) EXECUTE FUNCTION "app_check_price_freeze"();

-- El contraasiento y el congelado que emite un trabajo no tienen persona que autorizar.
CREATE OR REPLACE FUNCTION "app_check_adjustment_permission"() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF NEW.advance_id IS NOT NULL AND (NEW.amount_cents < 0 OR NEW.user_id IS NULL) THEN
        RETURN NEW;
    END IF;
    IF NEW.type = 'VOID' THEN
        IF NOT app_user_has_permission(NEW.user_id, NEW.organization_id, 'payments.void') THEN
            RAISE EXCEPTION 'Falta el permiso para anular cargos' USING ERRCODE = '42501';
        END IF;
    ELSIF NEW.kind IS NULL THEN
        IF NOT app_user_has_permission(NEW.user_id, NEW.organization_id, 'discounts.manage') THEN
            RAISE EXCEPTION 'Falta el permiso de descuentos y becas' USING ERRCODE = '42501';
        END IF;
    ELSIF NOT (app_user_has_permission(NEW.user_id, NEW.organization_id, 'billing.issue')
               OR app_user_has_permission(NEW.user_id, NEW.organization_id, 'discounts.manage')) THEN
        RAISE EXCEPTION 'Falta el permiso para emitir cuotas' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END
$$;

-- Si el pago se revierte o se devuelve una parte, el beneficio también: contraasiento en el mismo momento, venga de
-- donde venga (anulación, devolución del medio de cobro o conciliación). Una cuota anulada no se toca.
CREATE FUNCTION "app_revert_price_freeze"() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    INSERT INTO charge_adjustments (organization_id, charge_id, type, amount_cents, reason, user_id, kind, advance_id)
    SELECT a.organization_id, a.charge_id, 'DISCOUNT', -SUM(a.amount_cents),
           'Se revierte el precio congelado: el pago se anuló o se devolvió', NULL, a.kind, a.advance_id
    FROM charge_adjustments a
    JOIN payment_advances v ON v.organization_id = a.organization_id AND v.id = a.advance_id
    WHERE a.organization_id = NEW.organization_id AND v.payment_id = NEW.payment_id
      AND NOT EXISTS (SELECT 1 FROM charge_adjustments x WHERE x.charge_id = a.charge_id AND x.type = 'VOID')
    GROUP BY a.organization_id, a.charge_id, a.kind, a.advance_id
    HAVING SUM(a.amount_cents) > 0;
    RETURN NEW;
END $$;
CREATE TRIGGER "payment_reversals_price_freeze" AFTER INSERT ON "payment_reversals"
    FOR EACH ROW EXECUTE FUNCTION "app_revert_price_freeze"();
CREATE TRIGGER "payment_refunds_price_freeze" AFTER INSERT ON "payment_refunds"
    FOR EACH ROW EXECUTE FUNCTION "app_revert_price_freeze"();

COMMIT;
