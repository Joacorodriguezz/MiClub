-- Avisos pendientes: saber de qué cobro son, no perder los de cuentas que ya no se usan y dejar que
-- el dueño registre una devolución (ADR 0003). Segura sobre una base con datos.

-- 1. Lo que se sabe de un aviso que no se pudo acreditar.
ALTER TABLE "webhook_events"
    ADD COLUMN "intent_id" UUID,
    ADD COLUMN "amount_cents" BIGINT,
    ADD COLUMN "payment_status" TEXT;

-- 2. Una cuenta reemplazada o desconectada se recuerda sin vencimiento. Si hoy cobra para otro
--    club, la anterior solo recibe sus avisos mientras conserve credenciales; si no, se llega a
--    ella por la referencia del cobro.
CREATE OR REPLACE FUNCTION "app_organizations_by_provider_account"(p_provider text, p_provider_user_id text) RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT i.organization_id FROM payment_integrations i
    WHERE i.provider = p_provider AND i.provider_user_id = p_provider_user_id
      AND (i.status = 'CONNECTED' OR i.auth_failed_at IS NOT NULL)
    UNION
    SELECT r.organization_id FROM payment_retired_accounts r
    WHERE r.provider = p_provider AND r.provider_user_id = p_provider_user_id
      AND (r.access_token_enc IS NOT NULL OR NOT EXISTS (
          SELECT 1 FROM payment_integrations c
          WHERE c.provider = p_provider AND c.provider_user_id = p_provider_user_id AND c.status = 'CONNECTED'))
$$;

-- 3. De qué club es un cobro, solo si se creó con esa cuenta.
CREATE FUNCTION "app_organization_by_payment_intent"(p_intent uuid, p_provider text, p_provider_user_id text) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT i.organization_id FROM payment_intents i
    WHERE i.id = p_intent AND i.provider = p_provider AND i.provider_user_id = p_provider_user_id
$$;
REVOKE ALL ON FUNCTION "app_organization_by_payment_intent"(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "app_organization_by_payment_intent"(uuid, text, text) TO "miclub_app";

-- 4. Las desconectadas a mano antes de guardar este registro.
ALTER TABLE "payment_retired_accounts" NO FORCE ROW LEVEL SECURITY;
INSERT INTO "payment_retired_accounts" ("organization_id", "provider", "provider_user_id", "keep_until")
    SELECT "organization_id", "provider", "provider_user_id", now() FROM "payment_integrations"
    WHERE "status" = 'REVOKED' AND "auth_failed_at" IS NULL
    ON CONFLICT DO NOTHING;
ALTER TABLE "payment_retired_accounts" FORCE ROW LEVEL SECURITY;

-- 5. Un cobro de la app lo revierte el proveedor (sin usuario) o el dueño del club, cuando registra
--    una devolución que el proveedor no puede informar. La anulación común sigue sin poder.
ALTER TABLE "payment_reversals" ADD COLUMN "is_refund" BOOLEAN NOT NULL DEFAULT false;
CREATE OR REPLACE FUNCTION "app_check_manual_payment_reversal"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE original payments%ROWTYPE;
BEGIN
    SELECT * INTO original FROM payments WHERE organization_id = NEW.organization_id AND id = NEW.payment_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Pago % inexistente', NEW.payment_id; END IF;
    IF original.method::text IN ('MERCADO_PAGO', 'ONLINE') AND NEW.user_id IS NOT NULL AND NOT (NEW.is_refund AND EXISTS (
        SELECT 1 FROM organization_memberships m
        WHERE m.organization_id = NEW.organization_id AND m.user_id = NEW.user_id
          AND m.role = 'OWNER' AND m.deleted_at IS NULL)) THEN
        RAISE EXCEPTION 'Se requiere un pago manual del club';
    END IF;
    IF original.method::text NOT IN ('MERCADO_PAGO', 'ONLINE') AND NEW.user_id IS NULL THEN
        RAISE EXCEPTION 'La reversión de un pago manual requiere un usuario';
    END IF;
    PERFORM app_lock_ledger_accounts(ARRAY[original.account_id]);
    RETURN NEW;
END
$$;
