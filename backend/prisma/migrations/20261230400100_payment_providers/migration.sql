-- Medios de cobro intercambiables (ADR 0003). No se borra ni se reescribe ningún dato: se agregan
-- columnas con el valor que ya describía a las filas existentes (Mercado Pago). La única
-- restricción que cambia es la que impedía guardar más de un proveedor por club.

-- 1. Una conexión por club y proveedor; a lo sumo una activa para los cobros nuevos.
ALTER TABLE "payment_integrations"
    ADD COLUMN "provider" TEXT NOT NULL DEFAULT 'mercado_pago',
    ADD COLUMN "is_active" BOOLEAN NOT NULL DEFAULT true,
    -- Desde cuándo el proveedor rechaza las credenciales. Null: no pasó o el dueño desconectó a
    -- propósito. Mientras tenga valor, los avisos se guardan para procesarlos al reconectar.
    ADD COLUMN "auth_failed_at" TIMESTAMPTZ(6);
-- Las conexiones del entorno local son del proveedor simulado.
UPDATE "payment_integrations" SET "provider" = 'simulated'
    WHERE "provider_user_id" LIKE 'fake-%' OR "provider_user_id" LIKE 'demo-%';
ALTER TABLE "payment_integrations"
    DROP CONSTRAINT "payment_integrations_pkey",
    ADD CONSTRAINT "payment_integrations_pkey" PRIMARY KEY ("organization_id", "provider"),
    ADD CONSTRAINT "payment_integrations_provider_check" CHECK ("provider" ~ '^[a-z][a-z0-9_]{1,31}$');
CREATE UNIQUE INDEX "payment_integrations_active_key" ON "payment_integrations" ("organization_id") WHERE "is_active";
-- Una cuenta de un proveedor cobra para un solo club.
DROP INDEX "payment_integrations_connected_user_key";
CREATE UNIQUE INDEX "payment_integrations_connected_user_key"
    ON "payment_integrations" ("provider", "provider_user_id") WHERE "status" = 'CONNECTED';

-- 2. Cada intención, aviso y reconciliación recuerda su proveedor.
ALTER TABLE "payment_intents"
    ADD COLUMN "provider" TEXT NOT NULL DEFAULT 'mercado_pago',
    -- Cuenta del club con la que se creó el checkout: cambiar de cuenta no lo reutiliza.
    ADD COLUMN "provider_user_id" TEXT,
    -- Pagos que el proveedor ya informó devueltos: un «aprobado» viejo no los acredita.
    ADD COLUMN "reversed_references" TEXT[] NOT NULL DEFAULT '{}';
-- El dueño de las tablas puede no tener BYPASSRLS: sin esto el UPDATE no vería filas.
ALTER TABLE "payment_intents" NO FORCE ROW LEVEL SECURITY;
UPDATE "payment_intents" SET "provider" = 'simulated' WHERE "preference_id" LIKE 'fake-%';
ALTER TABLE "payment_intents" FORCE ROW LEVEL SECURITY;

ALTER TABLE "webhook_events" ADD COLUMN "provider" TEXT NOT NULL DEFAULT 'mercado_pago';
DROP INDEX "webhook_events_organization_id_event_key_key";
CREATE UNIQUE INDEX "webhook_events_organization_id_provider_event_key_key"
    ON "webhook_events" ("organization_id", "provider", "event_key");

ALTER TABLE "reconciliation_runs" ADD COLUMN "provider" TEXT NOT NULL DEFAULT 'mercado_pago';

-- 3. Por dónde entró cada pago. `payments` es inmutable, así que los de Mercado Pago anteriores
--    quedan con NULL (se leen como 'mercado_pago'); efectivo y transferencias no tienen proveedor.
ALTER TABLE "payments" ADD COLUMN "provider" TEXT;
ALTER TABLE "payments" ADD CONSTRAINT "payments_provider_check" CHECK (
    CASE "method"::text
        WHEN 'ONLINE' THEN "provider" IS NOT NULL AND "provider" <> 'mercado_pago'
        WHEN 'MERCADO_PAGO' THEN "provider" IS NULL OR "provider" = 'mercado_pago'
        ELSE "provider" IS NULL
    END);
GRANT SELECT ("provider") ON "payments" TO "miclub_member";

-- 4. Un cobro de la app, sea cual sea el proveedor, lo revierte solo el proveedor (sin usuario).
CREATE OR REPLACE FUNCTION "app_check_manual_payment_reversal"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE original payments%ROWTYPE;
BEGIN
    SELECT * INTO original FROM payments WHERE organization_id = NEW.organization_id AND id = NEW.payment_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Pago % inexistente', NEW.payment_id; END IF;
    IF original.method::text IN ('MERCADO_PAGO', 'ONLINE') AND NEW.user_id IS NOT NULL THEN
        RAISE EXCEPTION 'Se requiere un pago manual del club';
    END IF;
    IF original.method::text NOT IN ('MERCADO_PAGO', 'ONLINE') AND NEW.user_id IS NULL THEN
        RAISE EXCEPTION 'La reversión de un pago manual requiere un usuario';
    END IF;
    PERFORM app_lock_ledger_accounts(ARRAY[original.account_id]);
    RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION "app_check_payment_permission"() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF NEW.method::text NOT IN ('MERCADO_PAGO', 'ONLINE') AND NEW.recorded_by_user_id IS NOT NULL THEN
        IF NOT (app_user_has_permission(NEW.recorded_by_user_id, NEW.organization_id, 'payments.record')
                OR (NEW.method = 'TRANSFER' AND app_user_has_permission(NEW.recorded_by_user_id, NEW.organization_id, 'transfers.reconcile'))) THEN
            RAISE EXCEPTION 'Falta el permiso para cargar pagos' USING ERRCODE = '42501';
        END IF;
    END IF;
    RETURN NEW;
END
$$;

-- 5. El aviso llega antes de saber el club: se busca por proveedor y cuenta, también en las
--    conexiones que dejaron de ser la activa (los avisos tardíos tienen que procesarse).
CREATE FUNCTION "app_organization_by_provider_account"(p_provider text, p_provider_user_id text) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    -- También las rechazadas por el proveedor (no las que desconectó el dueño): sus avisos se guardan.
    SELECT i.organization_id FROM payment_integrations i
    WHERE i.provider = p_provider AND i.provider_user_id = p_provider_user_id
      AND (i.status = 'CONNECTED' OR i.auth_failed_at IS NOT NULL)
    ORDER BY (i.status = 'CONNECTED') DESC, i.connected_at DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION "app_organization_by_provider_account"(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "app_organization_by_provider_account"(text, text) TO "miclub_app";

-- La anterior queda para una API todavía sin actualizar, limitada a Mercado Pago.
CREATE OR REPLACE FUNCTION "app_organization_by_provider_user"(p_provider_user_id text) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT i.organization_id FROM payment_integrations i
    WHERE i.provider = 'mercado_pago' AND i.provider_user_id = p_provider_user_id AND i.status = 'CONNECTED'
$$;

-- 6. El proveedor simulado (solo demo y desarrollo) hace de "servidor externo": acá guarda lo que
--    la persona eligió en la página simulada, que es lo que responde cuando se le consulta. No es
--    el ledger: un pago entra al ledger por el mismo aviso y consulta que uno real.
CREATE TABLE "simulated_payments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "intent_id" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "simulated_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "simulated_payments_status_check" CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED')),
    CONSTRAINT "simulated_payments_amount_check" CHECK ("amount_cents" > 0),
    CONSTRAINT "simulated_payments_organization_id_fkey" FOREIGN KEY ("organization_id")
        REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "simulated_payments_organization_id_intent_id_idx" ON "simulated_payments" ("organization_id", "intent_id");
-- Un cobro tiene a lo sumo un intento vivo (pendiente o aprobado).
CREATE UNIQUE INDEX "simulated_payments_live_key" ON "simulated_payments" ("organization_id", "intent_id")
    WHERE "status" <> 'REJECTED';
ALTER TABLE "simulated_payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "simulated_payments" FORCE ROW LEVEL SECURITY;
CREATE POLICY "simulated_payments_tenant_isolation" ON "simulated_payments" FOR ALL TO "miclub_app"
    USING ("organization_id" = "app_current_organization_id"())
    WITH CHECK ("organization_id" = "app_current_organization_id"());
GRANT SELECT, INSERT, UPDATE ON "simulated_payments" TO "miclub_app";
-- El dueño de las tablas puede no tener BYPASSRLS (Azure): sin esto un backup saldría vacío.
CREATE POLICY "simulated_payments_owner_read" ON "simulated_payments" FOR SELECT TO CURRENT_USER USING (true);
