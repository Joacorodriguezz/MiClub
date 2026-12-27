-- Anular un recargo ya pagado: lo aplicado se devuelve con una aplicación en negativo (contraasiento), así el dinero
-- queda como saldo a favor. Las sumas existentes no cambian de forma. No toca políticas RLS.

ALTER TABLE "payment_allocations" DROP CONSTRAINT "payment_allocations_amount_cents_check";
ALTER TABLE "payment_allocations"
    ADD CONSTRAINT "payment_allocations_amount_cents_check" CHECK ("amount_cents" <> 0);

-- Solo un recargo se puede desaplicar, y nunca más de lo que ese pago le había aplicado.
CREATE FUNCTION "app_check_allocation_release"() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM charges c WHERE c.organization_id = NEW.organization_id
                   AND c.id = NEW.charge_id AND c.type = 'LATE_FEE') THEN
        RAISE EXCEPTION 'Solo se puede desaplicar el pago de un recargo';
    END IF;
    IF (SELECT COALESCE(SUM(a.amount_cents), 0) FROM payment_allocations a
        WHERE a.organization_id = NEW.organization_id AND a.payment_id = NEW.payment_id AND a.charge_id = NEW.charge_id)
       + NEW.amount_cents < 0 THEN
        RAISE EXCEPTION 'No se puede desaplicar más de lo aplicado';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER "payment_allocations_release_check" BEFORE INSERT ON "payment_allocations"
    FOR EACH ROW WHEN (NEW.amount_cents < 0) EXECUTE FUNCTION "app_check_allocation_release"();
