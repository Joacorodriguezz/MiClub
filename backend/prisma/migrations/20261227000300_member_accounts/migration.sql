-- CreateEnum
CREATE TYPE "person_relation" AS ENUM ('TITULAR', 'FAMILIAR', 'TUTOR');

-- CreateTable
CREATE TABLE "membership_invitations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "role" "membership_role" NOT NULL DEFAULT 'ADMIN',
    "token_hash" BYTEA NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "used_by_user_id" UUID,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_user_id" UUID,

    CONSTRAINT "membership_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "person_invitations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "invited_email" TEXT NOT NULL,
    "relation" "person_relation" NOT NULL DEFAULT 'TITULAR',
    "token_hash" BYTEA NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "used_at" TIMESTAMPTZ(6),
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_user_id" UUID,

    CONSTRAINT "person_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "person_user_links" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "relation" "person_relation" NOT NULL,
    "invitation_id" UUID,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_user_id" UUID,

    CONSTRAINT "person_user_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "membership_invitations_token_hash_key" ON "membership_invitations"("token_hash");

-- CreateIndex
CREATE INDEX "membership_invitations_organization_id_created_at_idx" ON "membership_invitations"("organization_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "person_invitations_token_hash_key" ON "person_invitations"("token_hash");

-- CreateIndex
CREATE INDEX "person_invitations_organization_id_person_id_idx" ON "person_invitations"("organization_id", "person_id");

-- CreateIndex
CREATE INDEX "person_user_links_organization_id_person_id_idx" ON "person_user_links"("organization_id", "person_id");

-- CreateIndex
CREATE INDEX "person_user_links_user_id_organization_id_idx" ON "person_user_links"("user_id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "people_organization_id_id_key" ON "people"("organization_id", "id");

-- AddForeignKey
ALTER TABLE "membership_invitations" ADD CONSTRAINT "membership_invitations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "person_invitations" ADD CONSTRAINT "person_invitations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "person_invitations" ADD CONSTRAINT "person_invitations_organization_id_person_id_fkey" FOREIGN KEY ("organization_id", "person_id") REFERENCES "people"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "person_user_links" ADD CONSTRAINT "person_user_links_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "person_user_links" ADD CONSTRAINT "person_user_links_organization_id_person_id_fkey" FOREIGN KEY ("organization_id", "person_id") REFERENCES "people"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "person_user_links" ADD CONSTRAINT "person_user_links_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "person_user_links" ADD CONSTRAINT "person_user_links_invitation_id_fkey" FOREIGN KEY ("invitation_id") REFERENCES "person_invitations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- A mano desde acá (Prisma no genera checks, RLS, roles ni funciones).
-- ---------------------------------------------------------------------------

-- Un vínculo vigente por (persona, usuario). Prisma no representa índices parciales.
CREATE UNIQUE INDEX "person_user_links_active_key" ON "person_user_links"("person_id", "user_id") WHERE "revoked_at" IS NULL;

ALTER TABLE "membership_invitations" ADD CONSTRAINT "membership_invitations_email_lower" CHECK ("email" = lower("email"));
ALTER TABLE "person_invitations" ADD CONSTRAINT "person_invitations_email_lower" CHECK ("invited_email" = lower("invited_email"));
-- El token es el SHA-256 de 32 bytes aleatorios: 32 bytes. Impide guardar uno en claro por error.
ALTER TABLE "membership_invitations" ADD CONSTRAINT "membership_invitations_token_hash_len" CHECK (octet_length("token_hash") = 32);
ALTER TABLE "person_invitations" ADD CONSTRAINT "person_invitations_token_hash_len" CHECK (octet_length("token_hash") = 32);

-- Rol de la cuenta del socio. Sin LOGIN, sin BYPASSRLS y sin ningún privilegio de
-- escritura: un descuido en una ruta del socio no puede escribir en el ledger porque el
-- rol no tiene el privilegio. La API lo asume con `SET LOCAL ROLE` (ver `withMember`), y
-- la conexión de runtime tiene que ser miembro de él (`scripts/db-roles.sql`).
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'miclub_member') THEN
        CREATE ROLE "miclub_member" NOLOGIN NOBYPASSRLS;
    END IF;
END
$$;
GRANT USAGE ON SCHEMA "public" TO "miclub_member";

-- Usuario de la transacción (`users.id`), puesto por `withMember`. Sin él, falla cerrado.
CREATE FUNCTION "app_current_user_id"() RETURNS UUID
    LANGUAGE sql STABLE
    AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;
GRANT EXECUTE ON FUNCTION "app_current_user_id"() TO "miclub_member", "miclub_app";
GRANT EXECUTE ON FUNCTION "app_current_organization_id"() TO "miclub_member";

-- Tablas nuevas: RLS forzada. El rol de clubes solo las LEE: las filas las crean y las
-- usan las funciones de abajo (que comprueban rol, vencimiento y mail).
ALTER TABLE "membership_invitations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "membership_invitations" FORCE ROW LEVEL SECURITY;
ALTER TABLE "person_invitations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "person_invitations" FORCE ROW LEVEL SECURITY;
ALTER TABLE "person_user_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "person_user_links" FORCE ROW LEVEL SECURITY;

CREATE POLICY "membership_invitations_tenant_isolation" ON "membership_invitations"
    FOR SELECT TO "miclub_app" USING ("organization_id" = "app_current_organization_id"());
CREATE POLICY "person_invitations_tenant_isolation" ON "person_invitations"
    FOR SELECT TO "miclub_app" USING ("organization_id" = "app_current_organization_id"());
CREATE POLICY "person_user_links_tenant_isolation" ON "person_user_links"
    FOR SELECT TO "miclub_app" USING ("organization_id" = "app_current_organization_id"());
GRANT SELECT ON "membership_invitations", "person_invitations", "person_user_links" TO "miclub_app";

-- El socio ve solo sus vínculos, y solo en el club actual. Sin app.user_id o sin
-- app.organization_id no ve ninguno.
CREATE POLICY "person_user_links_member_own" ON "person_user_links"
    FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND "user_id" = "app_current_user_id"());
GRANT SELECT ON "person_user_links" TO "miclub_member";
-- Las invitaciones no son legibles por el socio (no se le concede nada sobre ellas).

-- Acceso explícito del dueño de las tablas (el rol de migraciones), para las funciones
-- SECURITY DEFINER: en Azure o Cloud SQL el dueño no tiene BYPASSRLS (ver `mvp`, punto 5).
CREATE POLICY "membership_invitations_owner" ON "membership_invitations" FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY "person_invitations_owner" ON "person_invitations" FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY "person_user_links_owner" ON "person_user_links" FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY "people_owner" ON "people" FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY "audit_logs_owner" ON "audit_logs" FOR INSERT TO CURRENT_USER WITH CHECK (true);

-- ---------------------------------------------------------------------------
-- Funciones SECURITY DEFINER. Todas con search_path fijo, sin EXECUTE para PUBLIC y
-- ejecutables solo por el rol de runtime de los clubes (`miclub_app`), salvo
-- `app_member_account_ids`, que usan las políticas del socio. Las llama la API con
-- datos que salen de la sesión validada en el servidor, nunca del cliente.
-- ---------------------------------------------------------------------------

-- `users.id` de una identidad. Devuelve NULL si no hay usuario.
CREATE FUNCTION "app_user_id"(p_auth_user_id uuid) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT u.id FROM users u WHERE u.auth_user_id = p_auth_user_id AND u.deleted_at IS NULL
$$;

-- Cuentas a las que el usuario actual está vinculado EN el club actual (vínculo vigente).
-- Es lo que usan las políticas del socio: dentro de un club, un socio no ve la cuenta
-- del vecino. Sin app.user_id o sin app.organization_id devuelve vacío.
CREATE FUNCTION "app_member_account_ids"() RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT p.account_id
    FROM person_user_links l
    JOIN people p ON p.organization_id = l.organization_id AND p.id = l.person_id
    JOIN users u ON u.id = l.user_id AND u.deleted_at IS NULL
    JOIN organizations o ON o.id = l.organization_id AND o.deleted_at IS NULL
    WHERE l.user_id = app_current_user_id()
      AND l.organization_id = app_current_organization_id()
      AND l.revoked_at IS NULL
$$;
GRANT EXECUTE ON FUNCTION "app_member_account_ids"() TO "miclub_member";

-- Clubes donde la identidad tiene un vínculo vigente (para decidir adónde va al ingresar).
CREATE FUNCTION "app_member_clubs"(p_auth_user_id uuid) RETURNS TABLE (id uuid, name text, color text)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT DISTINCT o.id, o.name, o.color
    FROM person_user_links l
    JOIN users u ON u.id = l.user_id AND u.deleted_at IS NULL
    JOIN organizations o ON o.id = l.organization_id AND o.deleted_at IS NULL
    WHERE u.auth_user_id = p_auth_user_id AND l.revoked_at IS NULL
    ORDER BY o.name, o.id
$$;

-- Invitación a personal administrativo. Solo la crea un OWNER del club. Reinvitar al mismo
-- mail reemplaza la invitación pendiente. Devuelve el estado y el id.
CREATE FUNCTION "app_create_membership_invitation"(
    p_auth_user_id uuid, p_organization_id uuid, p_email text, p_role text, p_token_hash bytea, p_expires_at timestamptz
) RETURNS TABLE (status text, id uuid)
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE v_actor uuid; v_email text := lower(btrim(p_email)); v_new uuid;
BEGIN
    IF app_membership_role(p_auth_user_id, p_organization_id) IS DISTINCT FROM 'OWNER' THEN
        RETURN QUERY SELECT 'forbidden'::text, NULL::uuid; RETURN;
    END IF;
    IF p_role <> 'ADMIN' THEN RAISE EXCEPTION 'Rol de invitación inválido'; END IF;
    v_actor := app_user_id(p_auth_user_id);
    IF EXISTS (
        SELECT 1 FROM organization_memberships m JOIN users u ON u.id = m.user_id
        WHERE m.organization_id = p_organization_id AND u.email = v_email AND m.deleted_at IS NULL
    ) THEN
        RETURN QUERY SELECT 'already_member'::text, NULL::uuid; RETURN;
    END IF;
    UPDATE membership_invitations i SET revoked_at = now(), revoked_by_user_id = v_actor
     WHERE i.organization_id = p_organization_id AND i.email = v_email AND i.used_at IS NULL AND i.revoked_at IS NULL;
    INSERT INTO membership_invitations (organization_id, email, role, token_hash, expires_at, created_by_user_id)
    VALUES (p_organization_id, v_email, p_role::membership_role, p_token_hash, p_expires_at, v_actor)
    RETURNING membership_invitations.id INTO v_new;
    INSERT INTO audit_logs (organization_id, user_id, entity, entity_id, action, after)
    VALUES (p_organization_id, v_actor, 'membership_invitation', v_new, 'create', jsonb_build_object('role', p_role));
    RETURN QUERY SELECT 'ok'::text, v_new;
END
$$;

-- Invitación a una persona del padrón (vínculo de la cuenta del socio). La crea un OWNER o
-- un ADMIN del club, para una persona de ESE club.
CREATE FUNCTION "app_create_person_invitation"(
    p_auth_user_id uuid, p_organization_id uuid, p_person_id uuid, p_email text, p_relation text,
    p_token_hash bytea, p_expires_at timestamptz
) RETURNS TABLE (status text, id uuid)
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE v_actor uuid; v_email text := lower(btrim(p_email)); v_new uuid;
BEGIN
    IF app_membership_role(p_auth_user_id, p_organization_id) IS NULL THEN
        RETURN QUERY SELECT 'forbidden'::text, NULL::uuid; RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM people p WHERE p.organization_id = p_organization_id AND p.id = p_person_id) THEN
        RETURN QUERY SELECT 'not_found'::text, NULL::uuid; RETURN;
    END IF;
    v_actor := app_user_id(p_auth_user_id);
    UPDATE person_invitations i SET revoked_at = now(), revoked_by_user_id = v_actor
     WHERE i.organization_id = p_organization_id AND i.person_id = p_person_id AND i.invited_email = v_email
       AND i.used_at IS NULL AND i.revoked_at IS NULL;
    INSERT INTO person_invitations (organization_id, person_id, invited_email, relation, token_hash, expires_at, created_by_user_id)
    VALUES (p_organization_id, p_person_id, v_email, p_relation::person_relation, p_token_hash, p_expires_at, v_actor)
    RETURNING person_invitations.id INTO v_new;
    INSERT INTO audit_logs (organization_id, user_id, entity, entity_id, action, after)
    VALUES (p_organization_id, v_actor, 'person_invitation', v_new, 'create',
            jsonb_build_object('personId', p_person_id, 'relation', p_relation));
    RETURN QUERY SELECT 'ok'::text, v_new;
END
$$;

-- Revoca una invitación pendiente. kind: 'STAFF' (solo OWNER) o 'MEMBER' (OWNER o ADMIN).
CREATE FUNCTION "app_revoke_invitation"(p_auth_user_id uuid, p_organization_id uuid, p_kind text, p_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE v_actor uuid := app_user_id(p_auth_user_id); v_role text := app_membership_role(p_auth_user_id, p_organization_id); v_count int;
BEGIN
    IF p_kind = 'STAFF' AND v_role IS NOT DISTINCT FROM 'OWNER' THEN
        UPDATE membership_invitations i SET revoked_at = now(), revoked_by_user_id = v_actor
         WHERE i.organization_id = p_organization_id AND i.id = p_id AND i.used_at IS NULL AND i.revoked_at IS NULL;
        GET DIAGNOSTICS v_count = ROW_COUNT;
    ELSIF p_kind = 'MEMBER' AND v_role IS NOT NULL THEN
        UPDATE person_invitations i SET revoked_at = now(), revoked_by_user_id = v_actor
         WHERE i.organization_id = p_organization_id AND i.id = p_id AND i.used_at IS NULL AND i.revoked_at IS NULL;
        GET DIAGNOSTICS v_count = ROW_COUNT;
    ELSE
        RETURN false;
    END IF;
    IF v_count > 0 THEN
        INSERT INTO audit_logs (organization_id, user_id, entity, entity_id, action)
        VALUES (p_organization_id, v_actor, CASE p_kind WHEN 'STAFF' THEN 'membership_invitation' ELSE 'person_invitation' END, p_id, 'revoke');
    END IF;
    RETURN v_count > 0;
END
$$;

-- Revoca un vínculo vigente. Efecto inmediato: la política del socio deja de verlo.
CREATE FUNCTION "app_revoke_person_link"(p_auth_user_id uuid, p_organization_id uuid, p_link_id uuid) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE v_actor uuid := app_user_id(p_auth_user_id); v_count int;
BEGIN
    IF app_membership_role(p_auth_user_id, p_organization_id) IS NULL THEN RETURN false; END IF;
    UPDATE person_user_links l SET revoked_at = now(), revoked_by_user_id = v_actor
     WHERE l.organization_id = p_organization_id AND l.id = p_link_id AND l.revoked_at IS NULL;
    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count > 0 THEN
        INSERT INTO audit_logs (organization_id, user_id, entity, entity_id, action)
        VALUES (p_organization_id, v_actor, 'person_user_link', p_link_id, 'revoke');
    END IF;
    RETURN v_count > 0;
END
$$;

-- Qué es una invitación, para mostrarle a quien abre el link. Solo si sigue vigente; si
-- no, no devuelve filas (la API responde igual para "no existe", "vencida" y "usada").
CREATE FUNCTION "app_invitation_preview"(p_token_hash bytea)
    RETURNS TABLE (kind text, organization_name text, invited_email text, first_name text, expires_at timestamptz)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT 'STAFF'::text, o.name, i.email, NULL::text, i.expires_at
    FROM membership_invitations i JOIN organizations o ON o.id = i.organization_id AND o.deleted_at IS NULL
    WHERE i.token_hash = p_token_hash AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
    UNION ALL
    SELECT 'MEMBER'::text, o.name, i.invited_email, p.first_name, i.expires_at
    FROM person_invitations i
    JOIN organizations o ON o.id = i.organization_id AND o.deleted_at IS NULL
    JOIN people p ON p.organization_id = i.organization_id AND p.id = i.person_id
    WHERE i.token_hash = p_token_hash AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
$$;

-- ÚNICO camino para crear un vínculo o una membresía por invitación. Crea lo que
-- corresponda solo si el token existe, no se usó, no se revocó, no venció y el mail de la
-- cuenta coincide con el invitado. Un solo uso (el UPDATE y el INSERT van juntos, con la
-- fila bloqueada). Sin filas = rechazada.
CREATE FUNCTION "app_accept_invitation"(p_token_hash bytea, p_auth_user_id uuid, p_email text)
    RETURNS TABLE (kind text, organization_id uuid)
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
    v_email text := lower(btrim(p_email));
    v_user uuid;
    m membership_invitations%ROWTYPE;
    pi person_invitations%ROWTYPE;
    v_link uuid;
BEGIN
    SELECT * INTO m FROM membership_invitations i WHERE i.token_hash = p_token_hash FOR UPDATE;
    IF FOUND THEN
        IF m.used_at IS NOT NULL OR m.revoked_at IS NOT NULL OR m.expires_at <= now() OR m.email <> v_email THEN RETURN; END IF;
        v_user := app_ensure_user(p_auth_user_id, v_email);
        INSERT INTO organization_memberships (organization_id, user_id, role)
        VALUES (m.organization_id, v_user, m.role)
        -- Un miembro activo conserva su rol: aceptar no puede degradar a un dueño.
        ON CONFLICT (organization_id, user_id) DO UPDATE
            SET role = EXCLUDED.role, deleted_at = NULL, updated_at = now()
            WHERE organization_memberships.deleted_at IS NOT NULL;
        UPDATE membership_invitations SET used_at = now(), used_by_user_id = v_user WHERE id = m.id;
        INSERT INTO audit_logs (organization_id, user_id, entity, entity_id, action, after)
        VALUES (m.organization_id, v_user, 'membership_invitation', m.id, 'accept', jsonb_build_object('role', m.role));
        RETURN QUERY SELECT 'STAFF'::text, m.organization_id;
        RETURN;
    END IF;

    SELECT * INTO pi FROM person_invitations i WHERE i.token_hash = p_token_hash FOR UPDATE;
    IF FOUND THEN
        IF pi.used_at IS NOT NULL OR pi.revoked_at IS NOT NULL OR pi.expires_at <= now() OR pi.invited_email <> v_email THEN RETURN; END IF;
        v_user := app_ensure_user(p_auth_user_id, v_email);
        INSERT INTO person_user_links (organization_id, person_id, user_id, relation, invitation_id, created_by_user_id)
        VALUES (pi.organization_id, pi.person_id, v_user, pi.relation, pi.id, pi.created_by_user_id)
        ON CONFLICT (person_id, user_id) WHERE revoked_at IS NULL DO NOTHING
        RETURNING id INTO v_link;
        UPDATE person_invitations SET used_at = now() WHERE id = pi.id;
        INSERT INTO audit_logs (organization_id, user_id, entity, entity_id, action, after)
        VALUES (pi.organization_id, v_user, 'person_user_link', COALESCE(v_link, pi.id), 'accept',
                jsonb_build_object('personId', pi.person_id, 'relation', pi.relation, 'invitationId', pi.id));
        RETURN QUERY SELECT 'MEMBER'::text, pi.organization_id;
        RETURN;
    END IF;
END
$$;

-- Solo el rol de runtime de los clubes ejecuta estas funciones. Postgres otorga EXECUTE a
-- PUBLIC por defecto en toda función nueva: se revoca explícitamente (el rol del socio
-- podría, si no, aceptar invitaciones o crear vínculos).
DO $$
DECLARE f regprocedure;
BEGIN
    FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
          AND p.proname IN ('app_user_id', 'app_member_account_ids', 'app_member_clubs', 'app_create_membership_invitation',
                            'app_create_person_invitation', 'app_revoke_invitation', 'app_revoke_person_link',
                            'app_invitation_preview', 'app_accept_invitation')
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO miclub_app', f);
    END LOOP;
END
$$;

-- ---------------------------------------------------------------------------
-- El socio LEE, solo lo suyo. Dos capas en la base, ninguna en el código de la API:
--   1. club:   organization_id = app_current_organization_id()
--   2. cuenta: account_id IN (SELECT app_member_account_ids())  (vínculo vigente)
-- Sin app.organization_id o sin app.user_id no ve ninguna fila.
-- Privilegios SOLO de lectura; y sin las columnas que no le tocan (DNI, nacimiento,
-- teléfono y mail del grupo).
-- ---------------------------------------------------------------------------
GRANT SELECT ("id", "organization_id", "account_id", "category_id", "first_name", "last_name", "status", "joined_on", "left_on") ON "people" TO "miclub_member";
GRANT SELECT ("id", "organization_id", "name", "created_at", "updated_at", "deleted_at") ON "accounts" TO "miclub_member";
GRANT SELECT ("id", "organization_id", "name", "deleted_at") ON "categories" TO "miclub_member";
GRANT SELECT ("id", "name", "color", "due_day", "deleted_at") ON "organizations" TO "miclub_member";
GRANT SELECT ON "billing_periods", "charges", "payments", "payment_allocations", "charge_adjustments", "payment_reversals" TO "miclub_member";

CREATE POLICY "accounts_member_own" ON "accounts" FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND "id" IN (SELECT "app_member_account_ids"()));
CREATE POLICY "people_member_own" ON "people" FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND "account_id" IN (SELECT "app_member_account_ids"()));
CREATE POLICY "charges_member_own" ON "charges" FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND "account_id" IN (SELECT "app_member_account_ids"()));
CREATE POLICY "payments_member_own" ON "payments" FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND "account_id" IN (SELECT "app_member_account_ids"()));
-- Las tablas hijas siguen a su cargo o pago (que ya pasó por la política de arriba).
CREATE POLICY "payment_allocations_member_own" ON "payment_allocations" FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND "payment_id" IN (SELECT "id" FROM "payments"));
CREATE POLICY "charge_adjustments_member_own" ON "charge_adjustments" FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND "charge_id" IN (SELECT "id" FROM "charges"));
CREATE POLICY "payment_reversals_member_own" ON "payment_reversals" FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND "payment_id" IN (SELECT "id" FROM "payments"));
-- Datos del club que necesita para entender su cuenta (nombre, color, períodos, categorías):
-- solo del club donde tiene un vínculo vigente.
CREATE POLICY "organizations_member_linked" ON "organizations" FOR SELECT TO "miclub_member"
    USING ("id" = "app_current_organization_id"() AND EXISTS (SELECT 1 FROM "person_user_links"));
CREATE POLICY "billing_periods_member_linked" ON "billing_periods" FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND EXISTS (SELECT 1 FROM "person_user_links"));
CREATE POLICY "categories_member_linked" ON "categories" FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND EXISTS (SELECT 1 FROM "person_user_links"));
