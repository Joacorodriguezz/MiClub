-- A quién cubre cada cuota por cuenta: aunque después se mude a otra cuenta, no se le cobra dos veces el mismo mes.
-- No toca políticas RLS.
ALTER TABLE "charges" ADD COLUMN "member_ids" UUID[] NOT NULL DEFAULT '{}';

-- Las cuotas ya emitidas: los socios que hoy tiene la cuenta y ya estaban cargados cuando salió. Solo completa la
-- columna nueva; ningún importe cambia. El dueño puede no tener BYPASSRLS: sin esto el UPDATE no vería filas.
ALTER TABLE "charges" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "charges" DISABLE TRIGGER "charges_immutable";
UPDATE "charges" c SET "member_ids" = ARRAY(
        SELECT p.id FROM people p
        WHERE p.organization_id = c.organization_id AND p.account_id = c.account_id AND p.created_at <= c.created_at
          AND p.joined_on < make_date(b.year, b.month, 1) + INTERVAL '1 month')
    FROM billing_periods b
    WHERE b.organization_id = c.organization_id AND b.id = c.billing_period_id AND c.type = 'FEE' AND c.person_id IS NULL;
ALTER TABLE "charges" ENABLE TRIGGER "charges_immutable";
ALTER TABLE "charges" FORCE ROW LEVEL SECURITY;

-- Solo se encolan los clubes que ya emitieron alguna vez.
CREATE OR REPLACE FUNCTION "app_enqueue_auto_issues"(p_now timestamptz DEFAULT now()) RETURNS void
    LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    INSERT INTO jobs (organization_id, type, payload, dedupe_key)
    SELECT o.id, 'finance.auto-issue', '{}'::jsonb,
           'auto-issue:' || to_char(p_now AT TIME ZONE 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD"T"HH24')
    FROM organizations o
    LEFT JOIN collection_rules r ON r.organization_id = o.id
    WHERE o.deleted_at IS NULL AND COALESCE(r.auto_issue_enabled, true)
      AND EXTRACT(DAY FROM p_now AT TIME ZONE 'America/Argentina/Buenos_Aires') >= COALESCE(r.auto_issue_day, 1)
      AND EXISTS (SELECT 1 FROM billing_periods b WHERE b.organization_id = o.id AND b.status <> 'OPEN')
    ON CONFLICT DO NOTHING
$$;

-- Sin persona solo entra el descuento que le corresponde a esa cuota: la beca de ese socio (y esa disciplina), vigente
-- en el mes, o la regla activa de ese tipo.
CREATE OR REPLACE FUNCTION "app_check_adjustment_permission"() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF NEW.advance_id IS NOT NULL AND (NEW.amount_cents < 0 OR NEW.user_id IS NULL) THEN
        RETURN NEW;
    END IF;
    IF NEW.user_id IS NULL AND NEW.type = 'DISCOUNT' AND EXISTS (
        SELECT 1 FROM charges c
        JOIN billing_periods b ON b.organization_id = c.organization_id AND b.id = c.billing_period_id
        WHERE c.organization_id = NEW.organization_id AND c.id = NEW.charge_id AND c.type = 'FEE'
          AND c.created_by_user_id IS NULL AND c.person_id IS NOT NULL
          AND ((NEW.kind::text = 'SCHOLARSHIP' AND NEW.discount_rule_id IS NULL AND EXISTS (
                    SELECT 1 FROM scholarships s
                    WHERE s.organization_id = c.organization_id AND s.id = NEW.scholarship_id AND s.person_id = c.person_id
                      AND (s.discipline_id IS NULL OR s.discipline_id = c.discipline_id) AND s.revoked_at IS NULL
                      AND s.valid_from < make_date(b.year, b.month, 1) + INTERVAL '1 month'
                      AND (s.valid_to IS NULL OR s.valid_to >= make_date(b.year, b.month, 1))))
            OR (NEW.scholarship_id IS NULL AND EXISTS (
                    SELECT 1 FROM discount_rules d
                    WHERE d.organization_id = c.organization_id AND d.id = NEW.discount_rule_id AND d.active
                      AND d.kind::text = NEW.kind::text)))
    ) THEN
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
