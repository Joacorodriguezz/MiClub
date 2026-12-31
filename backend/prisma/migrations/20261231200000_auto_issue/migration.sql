-- Las cuotas se emiten solas: encendido por defecto, el día que elija el club. No toca políticas RLS.
ALTER TABLE "collection_rules" ADD COLUMN "auto_issue_enabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "collection_rules" ADD COLUMN "auto_issue_day" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "collection_rules" ADD CONSTRAINT "collection_rules_auto_issue_day_check" CHECK ("auto_issue_day" BETWEEN 1 AND 28);

-- Un trabajo por club y por hora (hora de Argentina) desde el día elegido hasta fin de mes: así quien se suma después
-- también recibe su cuota, y si el proceso estuvo caído se pone al día con el mes en curso. Sin fila rige el día 1.
CREATE FUNCTION "app_enqueue_auto_issues"(p_now timestamptz DEFAULT now()) RETURNS void
    LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    INSERT INTO jobs (organization_id, type, payload, dedupe_key)
    SELECT o.id, 'finance.auto-issue', '{}'::jsonb,
           'auto-issue:' || to_char(p_now AT TIME ZONE 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD"T"HH24')
    FROM organizations o
    LEFT JOIN collection_rules r ON r.organization_id = o.id
    WHERE o.deleted_at IS NULL AND COALESCE(r.auto_issue_enabled, true)
      AND EXTRACT(DAY FROM p_now AT TIME ZONE 'America/Argentina/Buenos_Aires') >= COALESCE(r.auto_issue_day, 1)
    ON CONFLICT DO NOTHING
$$;

DO $$
DECLARE r text;
BEGIN
    REVOKE ALL ON FUNCTION "app_enqueue_auto_issues"(timestamptz) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION "app_enqueue_auto_issues"(timestamptz) TO "miclub_app";
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
            EXECUTE format('REVOKE ALL ON FUNCTION "app_enqueue_auto_issues"(timestamptz) FROM %I', r);
        END IF;
    END LOOP;
END
$$;

-- La emisión automática aplica los descuentos y becas sin persona: solo sobre una cuota que también salió sin persona, y
-- con la regla o la beca que los origina.
ALTER TABLE "charge_adjustments" DROP CONSTRAINT "charge_adjustments_price_freeze_check";
ALTER TABLE "charge_adjustments" ADD CONSTRAINT "charge_adjustments_price_freeze_check" CHECK (
    (COALESCE("kind"::text, '') = 'PRICE_FREEZE') = ("advance_id" IS NOT NULL)
    AND ("advance_id" IS NULL OR "type" = 'DISCOUNT')
    AND ("user_id" IS NOT NULL OR "advance_id" IS NOT NULL
         OR ("type" = 'DISCOUNT' AND ("discount_rule_id" IS NOT NULL OR "scholarship_id" IS NOT NULL))));

CREATE OR REPLACE FUNCTION "app_check_adjustment_permission"() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF NEW.advance_id IS NOT NULL AND (NEW.amount_cents < 0 OR NEW.user_id IS NULL) THEN
        RETURN NEW;
    END IF;
    IF NEW.user_id IS NULL AND NEW.type = 'DISCOUNT' AND (NEW.discount_rule_id IS NOT NULL OR NEW.scholarship_id IS NOT NULL)
       AND EXISTS (SELECT 1 FROM charges c WHERE c.organization_id = NEW.organization_id AND c.id = NEW.charge_id
                   AND c.type = 'FEE' AND c.created_by_user_id IS NULL) THEN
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
