-- CreateEnum
CREATE TYPE "charge_adjustment_type" AS ENUM ('VOID', 'DISCOUNT');

-- CreateEnum
CREATE TYPE "person_status" AS ENUM ('ACTIVE', 'SUSPENDED', 'INACTIVE');

-- CreateEnum
CREATE TYPE "integration_status" AS ENUM ('CONNECTED', 'REVOKED');

-- CreateEnum
CREATE TYPE "payment_intent_status" AS ENUM ('CREATED', 'PAID');

-- CreateEnum
CREATE TYPE "job_status" AS ENUM ('PENDING', 'RUNNING', 'DONE', 'FAILED');

-- CreateEnum
CREATE TYPE "import_status" AS ENUM ('ANALYZING', 'READY', 'CONFIRMED');

-- CreateEnum
CREATE TYPE "transfer_status" AS ENUM ('PENDING', 'CONFIRMED', 'DISCARDED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "charge_type" ADD VALUE 'REGISTRATION';
ALTER TYPE "charge_type" ADD VALUE 'EXTRAORDINARY';

-- AlterTable
ALTER TABLE "charges" ALTER COLUMN "billing_period_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "due_day" INTEGER NOT NULL DEFAULT 10;

-- AlterTable
ALTER TABLE "payment_reversals" ALTER COLUMN "user_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "charge_adjustments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "charge_id" UUID NOT NULL,
    "type" "charge_adjustment_type" NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "reason" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "charge_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "categories" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "category_prices" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "valid_from" DATE NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "category_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "accounts" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "people" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "first_name" TEXT NOT NULL,
    "last_name" TEXT NOT NULL,
    "dni" TEXT,
    "birth_date" DATE,
    "status" "person_status" NOT NULL DEFAULT 'ACTIVE',
    "joined_on" DATE NOT NULL,
    "left_on" DATE,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "people_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "user_id" UUID,
    "entity" TEXT NOT NULL,
    "entity_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_integrations" (
    "organization_id" UUID NOT NULL,
    "provider_user_id" TEXT NOT NULL,
    "access_token_enc" TEXT NOT NULL,
    "refresh_token_enc" TEXT,
    "token_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "status" "integration_status" NOT NULL DEFAULT 'CONNECTED',
    "connected_by_user_id" UUID NOT NULL,
    "connected_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_integrations_pkey" PRIMARY KEY ("organization_id")
);

-- CreateTable
CREATE TABLE "payment_links" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_intents" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "charge_ids" UUID[],
    "amount_cents" BIGINT NOT NULL,
    "preference_id" TEXT,
    "checkout_url" TEXT,
    "status" "payment_intent_status" NOT NULL DEFAULT 'CREATED',
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_intents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "event_key" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "resource_id" TEXT NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(6),
    "outcome" TEXT,

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "jobs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "status" "job_status" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "run_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(6),

    CONSTRAINT "jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "checked_count" INTEGER NOT NULL,
    "created_count" INTEGER NOT NULL,
    "discrepancies" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reconciliation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_batches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "file_name" TEXT NOT NULL,
    "status" "import_status" NOT NULL DEFAULT 'ANALYZING',
    "rows" JSONB NOT NULL,
    "plan" JSONB NOT NULL,
    "plan_source" TEXT NOT NULL,
    "notice" TEXT,
    "report" JSONB,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmed_at" TIMESTAMPTZ(6),

    CONSTRAINT "import_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transfers" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "description" TEXT NOT NULL,
    "amount_cents" BIGINT NOT NULL,
    "occurred_on" DATE NOT NULL,
    "external_reference" TEXT NOT NULL,
    "status" "transfer_status" NOT NULL DEFAULT 'PENDING',
    "suggestion" JSONB,
    "payment_id" UUID,
    "resolved_by_user_id" UUID,
    "resolved_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payer_aliases" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "alias" TEXT NOT NULL,
    "confirmed_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payer_aliases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_calls" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "task" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "input_hash" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "input_tokens" INTEGER NOT NULL,
    "output_tokens" INTEGER NOT NULL,
    "latency_ms" INTEGER NOT NULL,
    "result" JSONB,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_calls_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "charge_adjustments_organization_id_charge_id_idx" ON "charge_adjustments"("organization_id", "charge_id");

-- CreateIndex
CREATE UNIQUE INDEX "categories_organization_id_id_key" ON "categories"("organization_id", "id");

-- CreateIndex
CREATE INDEX "category_prices_organization_id_category_id_valid_from_idx" ON "category_prices"("organization_id", "category_id", "valid_from");

-- CreateIndex
CREATE UNIQUE INDEX "accounts_organization_id_id_key" ON "accounts"("organization_id", "id");

-- CreateIndex
CREATE INDEX "people_organization_id_account_id_idx" ON "people"("organization_id", "account_id");

-- CreateIndex
CREATE INDEX "people_organization_id_last_name_first_name_idx" ON "people"("organization_id", "last_name", "first_name");

-- CreateIndex
CREATE INDEX "audit_logs_organization_id_entity_entity_id_idx" ON "audit_logs"("organization_id", "entity", "entity_id");

-- CreateIndex
CREATE INDEX "audit_logs_organization_id_created_at_idx" ON "audit_logs"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "payment_links_organization_id_account_id_idx" ON "payment_links"("organization_id", "account_id");

-- CreateIndex
CREATE INDEX "payment_intents_organization_id_account_id_idx" ON "payment_intents"("organization_id", "account_id");

-- CreateIndex
CREATE INDEX "webhook_events_organization_id_received_at_idx" ON "webhook_events"("organization_id", "received_at");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_events_organization_id_event_key_key" ON "webhook_events"("organization_id", "event_key");

-- CreateIndex
CREATE INDEX "jobs_status_run_at_idx" ON "jobs"("status", "run_at");

-- CreateIndex
CREATE UNIQUE INDEX "jobs_organization_id_dedupe_key_key" ON "jobs"("organization_id", "dedupe_key");

-- CreateIndex
CREATE INDEX "reconciliation_runs_organization_id_created_at_idx" ON "reconciliation_runs"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "import_batches_organization_id_created_at_idx" ON "import_batches"("organization_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "transfers_payment_id_key" ON "transfers"("payment_id");

-- CreateIndex
CREATE INDEX "transfers_organization_id_status_idx" ON "transfers"("organization_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "transfers_organization_id_external_reference_key" ON "transfers"("organization_id", "external_reference");

-- CreateIndex
CREATE UNIQUE INDEX "transfers_organization_id_payment_id_key" ON "transfers"("organization_id", "payment_id");

-- CreateIndex
CREATE UNIQUE INDEX "payer_aliases_organization_id_alias_account_id_key" ON "payer_aliases"("organization_id", "alias", "account_id");

-- CreateIndex
CREATE INDEX "ai_calls_organization_id_task_input_hash_idx" ON "ai_calls"("organization_id", "task", "input_hash");

-- CreateIndex
CREATE INDEX "ai_calls_organization_id_created_at_idx" ON "ai_calls"("organization_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "charges_organization_id_id_key" ON "charges"("organization_id", "id");

-- AddForeignKey
ALTER TABLE "charges" ADD CONSTRAINT "charges_organization_id_account_id_fkey" FOREIGN KEY ("organization_id", "account_id") REFERENCES "accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_organization_id_account_id_fkey" FOREIGN KEY ("organization_id", "account_id") REFERENCES "accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "charge_adjustments" ADD CONSTRAINT "charge_adjustments_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "charge_adjustments" ADD CONSTRAINT "charge_adjustments_organization_id_charge_id_fkey" FOREIGN KEY ("organization_id", "charge_id") REFERENCES "charges"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "charge_adjustments" ADD CONSTRAINT "charge_adjustments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "categories" ADD CONSTRAINT "categories_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "category_prices" ADD CONSTRAINT "category_prices_organization_id_category_id_fkey" FOREIGN KEY ("organization_id", "category_id") REFERENCES "categories"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "people" ADD CONSTRAINT "people_organization_id_account_id_fkey" FOREIGN KEY ("organization_id", "account_id") REFERENCES "accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "people" ADD CONSTRAINT "people_organization_id_category_id_fkey" FOREIGN KEY ("organization_id", "category_id") REFERENCES "categories"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_integrations" ADD CONSTRAINT "payment_integrations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_organization_id_account_id_fkey" FOREIGN KEY ("organization_id", "account_id") REFERENCES "accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_organization_id_account_id_fkey" FOREIGN KEY ("organization_id", "account_id") REFERENCES "accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation_runs" ADD CONSTRAINT "reconciliation_runs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_organization_id_payment_id_fkey" FOREIGN KEY ("organization_id", "payment_id") REFERENCES "payments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payer_aliases" ADD CONSTRAINT "payer_aliases_organization_id_account_id_fkey" FOREIGN KEY ("organization_id", "account_id") REFERENCES "accounts"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_calls" ADD CONSTRAINT "ai_calls_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ===========================================================================
-- Escrito a mano: Prisma no genera checks, triggers, RLS ni funciones.
-- ===========================================================================

-- El advisor de Supabase marcaba esta función con search_path mutable (AID-011).
ALTER FUNCTION "app_current_organization_id"() SET search_path = public;

-- 1. Validaciones
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_due_day_check" CHECK ("due_day" BETWEEN 1 AND 28);
ALTER TABLE "category_prices" ADD CONSTRAINT "category_prices_amount_check" CHECK ("amount_cents" >= 0);
ALTER TABLE "transfers" ADD CONSTRAINT "transfers_amount_check" CHECK ("amount_cents" > 0);
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_amount_check" CHECK ("amount_cents" > 0);
ALTER TABLE "charge_adjustments"
    ADD CONSTRAINT "charge_adjustments_amount_check" CHECK ("amount_cents" > 0),
    ADD CONSTRAINT "charge_adjustments_reason_check" CHECK (length(btrim("reason")) BETWEEN 1 AND 1000);
-- Las cuotas y recargos son de un período; la matrícula y las extraordinarias, no.
ALTER TABLE "charges" ADD CONSTRAINT "charges_period_check"
    CHECK (("billing_period_id" IS NULL) = ("type"::text IN ('REGISTRATION', 'EXTRAORDINARY')));

CREATE UNIQUE INDEX "categories_active_name_key" ON "categories" ("organization_id", lower("name")) WHERE "deleted_at" IS NULL;
CREATE UNIQUE INDEX "people_active_dni_key" ON "people" ("organization_id", "dni") WHERE "dni" IS NOT NULL AND "status" <> 'INACTIVE';
-- Una cuenta de Mercado Pago cobra para un solo club: así el webhook sabe de quién es.
CREATE UNIQUE INDEX "payment_integrations_connected_user_key" ON "payment_integrations" ("provider_user_id") WHERE "status" = 'CONNECTED';

-- 2. Registros que no se modifican ni se borran
CREATE TRIGGER "charge_adjustments_immutable" BEFORE UPDATE OR DELETE ON "charge_adjustments"
    FOR EACH ROW EXECUTE FUNCTION "app_forbid_ledger_mutation"();
CREATE TRIGGER "category_prices_immutable" BEFORE UPDATE OR DELETE ON "category_prices"
    FOR EACH ROW EXECUTE FUNCTION "app_forbid_ledger_mutation"();
CREATE TRIGGER "audit_logs_immutable" BEFORE UPDATE OR DELETE ON "audit_logs"
    FOR EACH ROW EXECUTE FUNCTION "app_forbid_ledger_mutation"();

-- 3. Topes del ledger. Lo que falta pagar de un cargo es:
--    importe - ajustes - aplicaciones de pagos no revertidos.
CREATE FUNCTION "app_charge_outstanding"(p_organization_id uuid, p_charge_id uuid) RETURNS bigint
    LANGUAGE sql STABLE SET search_path = public
    AS $$
    SELECT c.amount_cents
        - COALESCE((SELECT SUM(d.amount_cents) FROM charge_adjustments d
                    WHERE d.organization_id = p_organization_id AND d.charge_id = c.id), 0)::bigint
        - COALESCE((SELECT SUM(a.amount_cents) FROM payment_allocations a
                    WHERE a.organization_id = p_organization_id AND a.charge_id = c.id
                      AND NOT EXISTS (SELECT 1 FROM payment_reversals r
                                      WHERE r.organization_id = p_organization_id AND r.payment_id = a.payment_id)), 0)::bigint
    FROM charges c WHERE c.organization_id = p_organization_id AND c.id = p_charge_id
$$;

CREATE FUNCTION "app_check_charge_adjustment"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_account uuid; v_outstanding bigint;
BEGIN
    SELECT account_id INTO v_account FROM charges WHERE organization_id = NEW.organization_id AND id = NEW.charge_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Cargo % inexistente', NEW.charge_id; END IF;
    PERFORM app_lock_ledger_accounts(ARRAY[v_account]);
    v_outstanding := app_charge_outstanding(NEW.organization_id, NEW.charge_id);
    IF NEW.amount_cents > v_outstanding THEN
        RAISE EXCEPTION 'El ajuste supera lo que falta pagar del cargo %', NEW.charge_id;
    END IF;
    IF NEW.type = 'VOID' AND NEW.amount_cents <> v_outstanding THEN
        RAISE EXCEPTION 'Una anulación cancela todo lo que falta pagar del cargo %', NEW.charge_id;
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER "charge_adjustments_check" BEFORE INSERT ON "charge_adjustments"
    FOR EACH ROW EXECUTE FUNCTION "app_check_charge_adjustment"();

CREATE OR REPLACE FUNCTION "app_check_payment_allocation"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    v_payment "payments"%ROWTYPE;
    v_charge "charges"%ROWTYPE;
    v_used BIGINT;
BEGIN
    SELECT * INTO v_payment FROM "payments" WHERE "id" = NEW."payment_id";
    IF NOT FOUND THEN RAISE EXCEPTION 'Pago % inexistente', NEW."payment_id"; END IF;
    SELECT * INTO v_charge FROM "charges" WHERE "id" = NEW."charge_id";
    IF NOT FOUND THEN RAISE EXCEPTION 'Cargo % inexistente', NEW."charge_id"; END IF;
    IF v_payment."organization_id" <> NEW."organization_id" OR v_charge."organization_id" <> NEW."organization_id" THEN
        RAISE EXCEPTION 'Pago y cargo deben ser del mismo club que la aplicación';
    END IF;
    IF v_payment."account_id" <> v_charge."account_id" THEN
        RAISE EXCEPTION 'Pago y cargo deben ser de la misma cuenta';
    END IF;

    PERFORM app_lock_ledger_accounts(ARRAY[v_charge."account_id"]);

    IF EXISTS (SELECT 1 FROM payment_reversals WHERE payment_id = NEW.payment_id AND organization_id = NEW.organization_id) THEN
        RAISE EXCEPTION 'El pago fue revertido';
    END IF;
    SELECT COALESCE(SUM("amount_cents"), 0) INTO v_used FROM "payment_allocations" WHERE "payment_id" = NEW."payment_id";
    IF v_used + NEW."amount_cents" > v_payment."amount_cents" THEN
        RAISE EXCEPTION 'La aplicación supera el saldo disponible del pago %', NEW."payment_id";
    END IF;
    IF NEW."amount_cents" > app_charge_outstanding(NEW.organization_id, NEW.charge_id) THEN
        RAISE EXCEPTION 'La aplicación supera lo que falta pagar del cargo %', NEW."charge_id";
    END IF;
    RETURN NEW;
END
$$;

-- Un pago manual lo revierte una persona; uno de Mercado Pago, solo la devolución
-- informada por Mercado Pago (sin usuario).
CREATE OR REPLACE FUNCTION "app_check_manual_payment_reversal"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE original payments%ROWTYPE;
BEGIN
    SELECT * INTO original FROM payments WHERE organization_id = NEW.organization_id AND id = NEW.payment_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Pago % inexistente', NEW.payment_id; END IF;
    IF original.method = 'MERCADO_PAGO' AND NEW.user_id IS NOT NULL THEN
        RAISE EXCEPTION 'Se requiere un pago manual del club';
    END IF;
    IF original.method <> 'MERCADO_PAGO' AND NEW.user_id IS NULL THEN
        RAISE EXCEPTION 'La reversión de un pago manual requiere un usuario';
    END IF;
    PERFORM app_lock_ledger_accounts(ARRAY[original.account_id]);
    RETURN NEW;
END
$$;

-- 4. Permisos y RLS de las tablas nuevas. Ninguna tiene DELETE.
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['charge_adjustments', 'categories', 'category_prices', 'accounts', 'people',
        'audit_logs', 'payment_integrations', 'payment_links', 'payment_intents', 'webhook_events', 'jobs',
        'reconciliation_runs', 'import_batches', 'transfers', 'payer_aliases', 'ai_calls']
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO miclub_app USING (organization_id = app_current_organization_id()) WITH CHECK (organization_id = app_current_organization_id())', t || '_tenant_isolation', t);
        EXECUTE format('GRANT SELECT, INSERT ON %I TO miclub_app', t);
    END LOOP;
    FOREACH t IN ARRAY ARRAY['categories', 'accounts', 'people', 'payment_integrations', 'payment_links',
        'payment_intents', 'webhook_events', 'jobs', 'import_batches', 'transfers']
    LOOP
        EXECUTE format('GRANT UPDATE ON %I TO miclub_app', t);
    END LOOP;
END
$$;

-- 5. Operaciones que ocurren antes de conocer el club. Son SECURITY DEFINER: corren
--    como el dueño de las tablas y devuelven lo mínimo.
--
--    En Supabase el dueño tiene BYPASSRLS, pero en Cloud SQL o Azure Database for
--    PostgreSQL no, y con FORCE ROW LEVEL SECURITY estas funciones no verían ninguna
--    fila. Estas políticas le dan acceso explícito al dueño (el rol de migraciones),
--    nunca al de runtime, para no depender del proveedor.
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['users', 'organizations', 'organization_memberships', 'payment_links', 'payment_integrations', 'jobs']
    LOOP
        EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true)', t || '_owner', t);
    END LOOP;
END
$$;

CREATE FUNCTION "app_ensure_user"(p_auth_user_id uuid, p_email text) RETURNS uuid
    LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    INSERT INTO users (auth_user_id, email) VALUES (p_auth_user_id, lower(p_email))
    ON CONFLICT (auth_user_id) DO UPDATE SET email = EXCLUDED.email, updated_at = now()
    RETURNING id
$$;

CREATE FUNCTION "app_my_organizations"(p_auth_user_id uuid) RETURNS TABLE (id uuid, name text, role text)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT o.id, o.name, m.role::text
    FROM organization_memberships m
    JOIN users u ON u.id = m.user_id AND u.deleted_at IS NULL
    JOIN organizations o ON o.id = m.organization_id AND o.deleted_at IS NULL
    WHERE u.auth_user_id = p_auth_user_id AND m.deleted_at IS NULL
    ORDER BY o.name
$$;

CREATE FUNCTION "app_create_organization"(p_auth_user_id uuid, p_email text, p_name text, p_slug text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_user uuid; v_org uuid;
BEGIN
    v_user := app_ensure_user(p_auth_user_id, p_email);
    INSERT INTO organizations (name, slug) VALUES (p_name, p_slug) RETURNING organizations.id INTO v_org;
    INSERT INTO organization_memberships (organization_id, user_id, role) VALUES (v_org, v_user, 'OWNER');
    RETURN v_org;
END
$$;

-- Suma un administrador que ya tiene cuenta. Solo la puede usar un OWNER del club.
CREATE FUNCTION "app_add_member"(p_owner_auth_user_id uuid, p_organization_id uuid, p_email text, p_role text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_user uuid;
BEGIN
    IF app_membership_role(p_owner_auth_user_id, p_organization_id) IS DISTINCT FROM 'OWNER' THEN
        RETURN false;
    END IF;
    SELECT u.id INTO v_user FROM users u WHERE u.email = lower(p_email) AND u.deleted_at IS NULL;
    IF NOT FOUND THEN RETURN false; END IF;
    INSERT INTO organization_memberships (organization_id, user_id, role)
    VALUES (p_organization_id, v_user, p_role::membership_role)
    -- Un miembro activo conserva su rol: sumarlo de nuevo no puede degradar a un dueño.
    ON CONFLICT (organization_id, user_id) DO UPDATE
        SET role = EXCLUDED.role, deleted_at = NULL, updated_at = now()
        WHERE organization_memberships.deleted_at IS NOT NULL;
    RETURN true;
END
$$;

CREATE FUNCTION "app_resolve_payment_link"(p_link_id uuid) RETURNS TABLE (organization_id uuid, account_id uuid)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT l.organization_id, l.account_id
    FROM payment_links l JOIN organizations o ON o.id = l.organization_id AND o.deleted_at IS NULL
    WHERE l.id = p_link_id AND l.revoked_at IS NULL AND l.expires_at > now()
$$;

CREATE FUNCTION "app_organization_by_provider_user"(p_provider_user_id text) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT i.organization_id FROM payment_integrations i
    WHERE i.provider_user_id = p_provider_user_id AND i.status = 'CONNECTED'
$$;

-- Toma un trabajo. SKIP LOCKED permite varios workers. Un trabajo que quedó RUNNING
-- más de 10 minutos es de un proceso que murió: se retoma.
CREATE FUNCTION "app_claim_job"() RETURNS TABLE (id uuid, organization_id uuid, type text, payload jsonb, attempts int)
    LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    UPDATE jobs j SET status = 'RUNNING', attempts = j.attempts + 1, locked_at = now()
    WHERE j.id = (
        SELECT c.id FROM jobs c
        WHERE (c.status = 'PENDING' AND c.run_at <= now())
           OR (c.status = 'RUNNING' AND c.locked_at < now() - interval '10 minutes' AND c.attempts < 5)
        ORDER BY c.run_at LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING j.id, j.organization_id, j.type, j.payload, j.attempts
$$;

-- Una reconciliación por hora y por club conectado, aunque la pidan varios procesos.
CREATE FUNCTION "app_enqueue_reconciliations"() RETURNS void
    LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    INSERT INTO jobs (organization_id, type, payload, dedupe_key)
    SELECT i.organization_id, 'payments.reconcile', '{}'::jsonb,
           'reconcile:' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24')
    FROM payment_integrations i WHERE i.status = 'CONNECTED'
    ON CONFLICT DO NOTHING
$$;

-- Solo el rol de runtime puede ejecutar estas funciones. Supabase otorga EXECUTE a
-- anon y authenticated por defecto, y PostgREST las publicaría como RPC.
DO $$
DECLARE f regprocedure; r text;
BEGIN
    FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname LIKE 'app\_%'
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO miclub_app', f);
        FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
            IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
                EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %I', f, r);
            END IF;
        END LOOP;
    END LOOP;
END
$$;
