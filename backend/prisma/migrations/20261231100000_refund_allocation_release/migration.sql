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
        -- ...y los adelantos de un pago anulado o devuelto entero del mismo cobro que todavía no tomó otro: uno por mes, persona y
        -- concepto, sin los liberados a mano, y solo si los pagos vigentes siguen cubriendo el cobro.
        + (SELECT COALESCE(SUM(pending.cents), 0) FROM (
            SELECT MAX(v.amount_cents) AS cents FROM payment_advances v
            JOIN payments p ON p.organization_id = v.organization_id AND p.id = v.payment_id
            WHERE v.organization_id = NEW.organization_id AND p.intent_id = v_payment.intent_id
              -- anulado o devuelto entero
              AND (EXISTS (SELECT 1 FROM payment_reversals x WHERE x.payment_id = p.id)
                   OR (SELECT COALESCE(SUM(r.amount_cents), 0) FROM payment_refunds r WHERE r.payment_id = p.id) >= p.amount_cents)
              AND NOT EXISTS (SELECT 1 FROM payment_advance_releases f
                  WHERE f.advance_id = v.id AND f.reason <> 'Devolución parcial del medio de cobro')
              AND NOT EXISTS (
                  SELECT 1 FROM payment_advances h
                  JOIN payments q ON q.organization_id = h.organization_id AND q.id = h.payment_id
                  WHERE h.organization_id = v.organization_id AND q.intent_id = p.intent_id AND q.id <> p.id
                    AND h.year = v.year AND h.month = v.month AND h.person_id IS NOT DISTINCT FROM v.person_id
                    AND h.discipline_id IS NOT DISTINCT FROM v.discipline_id
                    AND NOT EXISTS (SELECT 1 FROM payment_reversals y WHERE y.payment_id = q.id)
                    AND NOT EXISTS (SELECT 1 FROM payment_advance_releases g WHERE g.advance_id = h.id))
              AND (SELECT i.amount_cents FROM payment_intents i WHERE i.organization_id = p.organization_id AND i.id = p.intent_id)
                  <= (SELECT COALESCE(SUM(o.amount_cents - COALESCE(
                          (SELECT SUM(r.amount_cents) FROM payment_refunds r WHERE r.payment_id = o.id), 0)), 0)
                      FROM payments o
                      WHERE o.organization_id = p.organization_id AND o.intent_id = p.intent_id
                        AND NOT EXISTS (SELECT 1 FROM payment_reversals z WHERE z.payment_id = o.id))
            GROUP BY v.year, v.month, v.person_id, v.discipline_id) pending)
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

-- El tope de adelantos de un pago cuenta solo las reservas vigentes: una liberada ya no ocupa su plata.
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
    SELECT COALESCE(SUM(v.amount_cents), 0) INTO v_total FROM "payment_advances" v
        WHERE v.payment_id = NEW."payment_id"
          AND NOT EXISTS (SELECT 1 FROM "payment_advance_releases" x WHERE x.advance_id = v.id);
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
