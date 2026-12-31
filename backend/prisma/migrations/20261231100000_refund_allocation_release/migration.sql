-- Lo devuelto deja de cubrir lo que cubría: además de recargos y adelantos, se desaplica (con contraasiento) cuando la
-- plata del pago se devolvió, o cuando tiene que tomar el adelanto de un pago revertido del mismo cobro. No toca RLS.
CREATE OR REPLACE FUNCTION "app_check_allocation_release"() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
DECLARE v_type text; v_payment payments%ROWTYPE; v_advanced bigint; v_released bigint; v_free bigint; v_owed bigint;
BEGIN
    SELECT * INTO v_payment FROM payments WHERE organization_id = NEW.organization_id AND id = NEW.payment_id;
    SELECT c.type::text INTO v_type FROM charges c
        WHERE c.organization_id = NEW.organization_id AND c.id = NEW.charge_id AND c.account_id = v_payment.account_id;
    IF v_type IS NULL THEN
        RAISE EXCEPTION 'Solo se desaplica un cargo de la cuenta del pago';
    END IF;
    IF (SELECT COALESCE(SUM(a.amount_cents), 0) FROM payment_allocations a
        WHERE a.organization_id = NEW.organization_id AND a.payment_id = NEW.payment_id AND a.charge_id = NEW.charge_id)
       + NEW.amount_cents < 0 THEN
        RAISE EXCEPTION 'No se puede desaplicar más de lo aplicado';
    END IF;

    -- Plata del pago sin aplicar después de este contraasiento, y cuánta está comprometida.
    v_free := v_payment.amount_cents - NEW.amount_cents - (SELECT COALESCE(SUM(a.amount_cents), 0) FROM payment_allocations a
        WHERE a.organization_id = NEW.organization_id AND a.payment_id = NEW.payment_id);
    v_owed := (SELECT COALESCE(SUM(r.amount_cents), 0) FROM payment_refunds r
            WHERE r.organization_id = NEW.organization_id AND r.payment_id = NEW.payment_id)
        + (SELECT COALESCE(SUM(v.amount_cents), 0) FROM payment_advances v
            JOIN payments p ON p.organization_id = v.organization_id AND p.id = v.payment_id
            JOIN payment_reversals x ON x.payment_id = p.id
            WHERE v.organization_id = NEW.organization_id AND p.intent_id = v_payment.intent_id)
        -- ...y los que este pago ya tomó (o tenía) sin cruzar.
        + (SELECT COALESCE(SUM(v.amount_cents), 0) FROM payment_advances v
            WHERE v.organization_id = NEW.organization_id AND v.payment_id = NEW.payment_id
              AND NOT EXISTS (SELECT 1 FROM payment_advance_settlements s WHERE s.advance_id = v.id)
              AND NOT EXISTS (SELECT 1 FROM payment_advance_releases x WHERE x.advance_id = v.id));
    IF v_free <= v_owed THEN
        RETURN NEW;
    END IF;

    IF v_type NOT IN ('LATE_FEE', 'FEE') THEN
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
    RETURN NEW;
END
$$;
