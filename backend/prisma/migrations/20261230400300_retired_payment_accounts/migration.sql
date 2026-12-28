-- Cambiar de cuenta de cobro sin perder pagos (ADR 0003). Segura sobre una base con datos.

-- 1. Cuentas que dejaron de usarse y todavía tienen cobros abiertos. Las credenciales (cifradas) se
--    borran cuando ya no quedan; la fila sirve para reconocer avisos tardíos.
CREATE TABLE "payment_retired_accounts" (
    "organization_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "provider_user_id" TEXT NOT NULL,
    "access_token_enc" TEXT,
    "refresh_token_enc" TEXT,
    "token_expires_at" TIMESTAMPTZ(6),
    "keep_until" TIMESTAMPTZ(6) NOT NULL,
    "retired_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "payment_retired_accounts_pkey" PRIMARY KEY ("organization_id", "provider", "provider_user_id"),
    CONSTRAINT "payment_retired_accounts_organization_id_fkey" FOREIGN KEY ("organization_id")
        REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "payment_retired_accounts_provider_provider_user_id_idx"
    ON "payment_retired_accounts" ("provider", "provider_user_id");
ALTER TABLE "payment_retired_accounts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_retired_accounts" FORCE ROW LEVEL SECURITY;
CREATE POLICY "payment_retired_accounts_tenant_isolation" ON "payment_retired_accounts" FOR ALL TO "miclub_app"
    USING ("organization_id" = "app_current_organization_id"())
    WITH CHECK ("organization_id" = "app_current_organization_id"());
-- Para los backups y para las funciones que buscan de qué club es un aviso.
CREATE POLICY "payment_retired_accounts_owner_read" ON "payment_retired_accounts" FOR SELECT TO CURRENT_USER USING (true);
GRANT SELECT, INSERT, UPDATE ON "payment_retired_accounts" TO "miclub_app";

-- 2. Cada aviso recuerda de qué cuenta es.
ALTER TABLE "webhook_events" ADD COLUMN "provider_user_id" TEXT;
-- Los pendientes son de la cuenta que figura hoy en la conexión (todavía no se pudo cambiar sin
-- procesarlos con la anterior).
ALTER TABLE "webhook_events" NO FORCE ROW LEVEL SECURITY;
UPDATE "webhook_events" e SET "provider_user_id" = i."provider_user_id"
    FROM "payment_integrations" i
    WHERE e."processed_at" IS NULL AND i."organization_id" = e."organization_id" AND i."provider" = e."provider";
ALTER TABLE "webhook_events" FORCE ROW LEVEL SECURITY;

-- 3. De qué club(es) es un aviso: la cuenta conectada (o rechazada por el proveedor) y las
--    reemplazadas con cobros recientes. Si la cuenta hoy cobra para otro club, la anterior solo
--    cuenta mientras conserve credenciales.
CREATE FUNCTION "app_organizations_by_provider_account"(p_provider text, p_provider_user_id text) RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT i.organization_id FROM payment_integrations i
    WHERE i.provider = p_provider AND i.provider_user_id = p_provider_user_id
      AND (i.status = 'CONNECTED' OR i.auth_failed_at IS NOT NULL)
    UNION
    SELECT r.organization_id FROM payment_retired_accounts r
    WHERE r.provider = p_provider AND r.provider_user_id = p_provider_user_id AND r.keep_until > now()
      AND (r.access_token_enc IS NOT NULL OR NOT EXISTS (
          SELECT 1 FROM payment_integrations c
          WHERE c.provider = p_provider AND c.provider_user_id = p_provider_user_id AND c.status = 'CONNECTED'))
$$;
REVOKE ALL ON FUNCTION "app_organizations_by_provider_account"(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "app_organizations_by_provider_account"(text, text) TO "miclub_app";

-- 4. La reconciliación por hora también pasa por los clubes con credenciales retenidas (y las borra
--    cuando corresponde).
CREATE OR REPLACE FUNCTION "app_enqueue_reconciliations"() RETURNS void
    LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    INSERT INTO jobs (organization_id, type, payload, dedupe_key)
    SELECT c.organization_id, 'payments.reconcile', '{}'::jsonb,
           'reconcile:' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24')
    FROM (
        SELECT organization_id FROM payment_integrations WHERE status = 'CONNECTED'
        UNION
        SELECT organization_id FROM payment_retired_accounts WHERE access_token_enc IS NOT NULL
    ) c
    ON CONFLICT DO NOTHING
$$;
