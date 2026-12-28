-- Correcciones de la revisión de cobros. No borra ni fusiona nada.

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

-- 2. Una beca o anulación posterior a un adelanto pago devuelve lo que sobra con un contraasiento, igual que al
--    anular un recargo: se puede desaplicar un recargo o lo que un adelanto aplicó a su cuota.
CREATE OR REPLACE FUNCTION "app_check_allocation_release"() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM charges c WHERE c.organization_id = NEW.organization_id
                   AND c.id = NEW.charge_id AND c.type = 'LATE_FEE')
       AND NOT EXISTS (SELECT 1 FROM payment_advance_settlements s
                       JOIN payment_advances v ON v.organization_id = s.organization_id AND v.id = s.advance_id
                       WHERE s.organization_id = NEW.organization_id AND s.charge_id = NEW.charge_id
                         AND v.payment_id = NEW.payment_id) THEN
        RAISE EXCEPTION 'Solo se puede desaplicar un recargo o lo que aplicó un adelanto';
    END IF;
    IF (SELECT COALESCE(SUM(a.amount_cents), 0) FROM payment_allocations a
        WHERE a.organization_id = NEW.organization_id AND a.payment_id = NEW.payment_id AND a.charge_id = NEW.charge_id)
       + NEW.amount_cents < 0 THEN
        RAISE EXCEPTION 'No se puede desaplicar más de lo aplicado';
    END IF;
    RETURN NEW;
END
$$;
