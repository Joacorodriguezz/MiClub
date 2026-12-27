-- Ajustes a los medios de cobro intercambiables (ADR 0003). Solo agrega columnas, reemplaza una
-- función y suma una política: es segura sobre una base con datos.

-- Desde cuándo el proveedor rechaza las credenciales. Null: no pasó o el dueño desconectó a
-- propósito. Mientras tenga valor, los avisos se guardan para procesarlos al reconectar.
ALTER TABLE "payment_integrations" ADD COLUMN "auth_failed_at" TIMESTAMPTZ(6);

ALTER TABLE "payment_intents"
    -- Cuenta del club con la que se creó el checkout: cambiar de cuenta no lo reutiliza. Null en los
    -- anteriores, que por eso no se reutilizan.
    ADD COLUMN "provider_user_id" TEXT,
    -- Pagos que el proveedor ya informó devueltos: un «aprobado» viejo no los acredita.
    ADD COLUMN "reversed_references" TEXT[] NOT NULL DEFAULT '{}';

-- También las conexiones rechazadas por el proveedor (no las que desconectó el dueño).
CREATE OR REPLACE FUNCTION "app_organization_by_provider_account"(p_provider text, p_provider_user_id text) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT i.organization_id FROM payment_integrations i
    WHERE i.provider = p_provider AND i.provider_user_id = p_provider_user_id
      AND (i.status = 'CONNECTED' OR i.auth_failed_at IS NOT NULL)
    ORDER BY (i.status = 'CONNECTED') DESC, i.connected_at DESC LIMIT 1
$$;

-- El dueño de las tablas puede no tener BYPASSRLS (Azure): sin esto un backup saldría vacío.
DROP POLICY IF EXISTS "simulated_payments_owner_read" ON "simulated_payments";
CREATE POLICY "simulated_payments_owner_read" ON "simulated_payments" FOR SELECT TO CURRENT_USER USING (true);
