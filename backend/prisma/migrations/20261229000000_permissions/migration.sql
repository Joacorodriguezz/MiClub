-- Permisos por persona (doc 02, «Cuentas y permisos»). El OWNER del club le asigna a cada
-- persona del equipo lo que puede hacer; el OWNER tiene todo siempre (sin filas).
--
-- Migración aditiva: tabla nueva, una columna con valor por defecto en las invitaciones y
-- funciones. Las que ya existían se reemplazan con la misma firma, salvo la invitación del
-- personal, que gana el parámetro `p_permissions`.
--
--   1. membership_permissions: RLS forzada; el rol de runtime solo LEE. Todo cambio va por
--      `app_set_member_permissions` (SECURITY DEFINER), que comprueba quién llama y audita.
--   2. Los administrativos que ya existen conservan lo que hoy pueden hacer: todo menos la
--      configuración del club (hoy solo la toca el dueño).
--   3. Las acciones de dinero se controlan también en la base (triggers, al final).

-- ---------------------------------------------------------------------------
-- Catálogo. Es la fuente de verdad en la base; el código tiene el mismo listado con
-- nombres y descripciones, y un test comprueba que coincidan.
-- ---------------------------------------------------------------------------
CREATE FUNCTION "app_permission_catalog"() RETURNS text[]
    LANGUAGE sql IMMUTABLE SET search_path = public AS $$
    SELECT ARRAY[
        'members.view', 'members.edit', 'finance.view', 'payments.record', 'payments.void', 'billing.issue',
        'discounts.manage', 'debtors.notify', 'transfers.reconcile', 'pricing.manage', 'club.settings', 'people.invite'
    ]::text[]
$$;

-- ---------------------------------------------------------------------------
-- Tabla
-- ---------------------------------------------------------------------------
-- La membresía tiene que ser del mismo club: clave compuesta.
CREATE UNIQUE INDEX "organization_memberships_id_organization_id_key" ON "organization_memberships"("id", "organization_id");

CREATE TABLE "membership_permissions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "permission" TEXT NOT NULL,
    "granted_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_user_id" UUID,

    CONSTRAINT "membership_permissions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "membership_permissions_known" CHECK ("permission" = ANY ("app_permission_catalog"()))
);

CREATE INDEX "membership_permissions_membership_id_idx" ON "membership_permissions"("membership_id");
CREATE INDEX "membership_permissions_organization_id_idx" ON "membership_permissions"("organization_id");
-- Un permiso vigente por persona. Quitarlo lo revoca (queda la historia en la tabla y en la auditoría).
CREATE UNIQUE INDEX "membership_permissions_active_key" ON "membership_permissions"("membership_id", "permission") WHERE "revoked_at" IS NULL;

ALTER TABLE "membership_permissions" ADD CONSTRAINT "membership_permissions_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "membership_permissions" ADD CONSTRAINT "membership_permissions_membership_id_organization_id_fkey"
    FOREIGN KEY ("membership_id", "organization_id") REFERENCES "organization_memberships"("id", "organization_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "membership_permissions" ADD CONSTRAINT "membership_permissions_granted_by_user_id_fkey"
    FOREIGN KEY ("granted_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "membership_permissions" ADD CONSTRAINT "membership_permissions_revoked_by_user_id_fkey"
    FOREIGN KEY ("revoked_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "membership_permissions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "membership_permissions" FORCE ROW LEVEL SECURITY;
-- El runtime solo lee, y solo su club. No tiene INSERT, UPDATE ni DELETE: nadie se da permisos por SQL.
CREATE POLICY "membership_permissions_tenant_isolation" ON "membership_permissions"
    FOR SELECT TO "miclub_app" USING ("organization_id" = "app_current_organization_id"());
GRANT SELECT ON "membership_permissions" TO "miclub_app";
-- Acceso explícito del dueño de las tablas, para las funciones SECURITY DEFINER (ver `mvp`, punto 5).
CREATE POLICY "membership_permissions_owner" ON "membership_permissions" FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);

-- Permisos que trae una invitación del personal. Los recibe quien la acepta.
ALTER TABLE "membership_invitations" ADD COLUMN "permissions" TEXT[] NOT NULL DEFAULT ARRAY[]::text[];
ALTER TABLE "membership_invitations" ADD CONSTRAINT "membership_invitations_permissions_known"
    CHECK ("permissions" <@ "app_permission_catalog"());

-- ---------------------------------------------------------------------------
-- Funciones de lectura
-- ---------------------------------------------------------------------------
-- Permisos vigentes de una persona en un club. NULL si no es miembro activo. El OWNER recibe
-- todo el catálogo. La API la consulta en CADA pedido: quitar un permiso corta al instante,
-- sin esperar a que venza el token.
CREATE FUNCTION "app_member_permissions"(p_auth_user_id uuid, p_organization_id uuid) RETURNS text[]
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT CASE m.role
        WHEN 'OWNER' THEN app_permission_catalog()
        ELSE COALESCE((
            SELECT array_agg(p.permission ORDER BY p.permission)
            FROM membership_permissions p
            WHERE p.membership_id = m.id AND p.organization_id = m.organization_id AND p.revoked_at IS NULL
        ), ARRAY[]::text[])
    END
    FROM organization_memberships m
    JOIN users u ON u.id = m.user_id AND u.deleted_at IS NULL
    JOIN organizations o ON o.id = m.organization_id AND o.deleted_at IS NULL
    WHERE u.auth_user_id = p_auth_user_id AND m.organization_id = p_organization_id AND m.deleted_at IS NULL
$$;

-- ¿Este usuario (`users.id`) tiene el permiso en el club? Lo usan los triggers de dinero.
CREATE FUNCTION "app_user_has_permission"(p_user_id uuid, p_organization_id uuid, p_permission text) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT EXISTS (
        SELECT 1 FROM organization_memberships m
        WHERE m.user_id = p_user_id AND m.organization_id = p_organization_id AND m.deleted_at IS NULL
          AND (m.role = 'OWNER' OR EXISTS (
              SELECT 1 FROM membership_permissions p
              WHERE p.membership_id = m.id AND p.organization_id = m.organization_id
                AND p.permission = p_permission AND p.revoked_at IS NULL))
    )
$$;

-- ---------------------------------------------------------------------------
-- Asignación: SOLO el OWNER, nunca a sí mismo, nunca a otro OWNER.
-- Reemplaza el conjunto de permisos de esa persona y audita antes y después.
--   ok | forbidden | not_found | self | target_is_owner | invalid_permission
-- ---------------------------------------------------------------------------
CREATE FUNCTION "app_set_member_permissions"(
    p_actor_auth_user_id uuid, p_organization_id uuid, p_membership_id uuid, p_permissions text[]
) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_actor uuid := app_user_id(p_actor_auth_user_id);
    v_target organization_memberships%ROWTYPE;
    v_new text[];
    v_before text[];
BEGIN
    IF app_membership_role(p_actor_auth_user_id, p_organization_id) IS DISTINCT FROM 'OWNER' THEN RETURN 'forbidden'; END IF;
    -- Bloquea las membresías del club: serializa con altas, bajas y otras asignaciones.
    PERFORM 1 FROM organization_memberships WHERE organization_id = p_organization_id FOR UPDATE;
    SELECT * INTO v_target FROM organization_memberships
     WHERE id = p_membership_id AND organization_id = p_organization_id AND deleted_at IS NULL;
    IF NOT FOUND THEN RETURN 'not_found'; END IF;
    IF v_target.user_id = v_actor THEN RETURN 'self'; END IF;
    IF v_target.role = 'OWNER' THEN RETURN 'target_is_owner'; END IF;
    SELECT COALESCE(array_agg(DISTINCT x ORDER BY x), ARRAY[]::text[]) INTO v_new FROM unnest(COALESCE(p_permissions, ARRAY[]::text[])) AS x;
    IF NOT (v_new <@ app_permission_catalog()) THEN RETURN 'invalid_permission'; END IF;

    SELECT COALESCE(array_agg(permission ORDER BY permission), ARRAY[]::text[]) INTO v_before
      FROM membership_permissions WHERE membership_id = p_membership_id AND revoked_at IS NULL;
    IF v_before = v_new THEN RETURN 'ok'; END IF;

    UPDATE membership_permissions SET revoked_at = now(), revoked_by_user_id = v_actor
     WHERE membership_id = p_membership_id AND revoked_at IS NULL AND NOT (permission = ANY (v_new));
    INSERT INTO membership_permissions (organization_id, membership_id, permission, granted_by_user_id)
    SELECT p_organization_id, p_membership_id, x, v_actor FROM unnest(v_new) AS x WHERE NOT (x = ANY (v_before));
    INSERT INTO audit_logs (organization_id, user_id, entity, entity_id, action, before, after)
    VALUES (p_organization_id, v_actor, 'membership_permissions', p_membership_id, 'update', to_jsonb(v_before), to_jsonb(v_new));
    RETURN 'ok';
END
$$;

-- ---------------------------------------------------------------------------
-- Invitación del personal con permisos. Reemplaza la anterior (sin permisos).
-- ---------------------------------------------------------------------------
DROP FUNCTION "app_create_membership_invitation"(uuid, uuid, text, text, bytea, timestamptz);
CREATE FUNCTION "app_create_membership_invitation"(
    p_auth_user_id uuid, p_organization_id uuid, p_email text, p_role text, p_token_hash bytea, p_expires_at timestamptz,
    p_permissions text[]
) RETURNS TABLE (status text, id uuid)
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE v_actor uuid; v_email text := lower(btrim(p_email)); v_new uuid; v_perms text[];
BEGIN
    IF app_membership_role(p_auth_user_id, p_organization_id) IS DISTINCT FROM 'OWNER' THEN
        RETURN QUERY SELECT 'forbidden'::text, NULL::uuid; RETURN;
    END IF;
    IF p_role <> 'ADMIN' THEN RAISE EXCEPTION 'Rol de invitación inválido'; END IF;
    SELECT COALESCE(array_agg(DISTINCT x ORDER BY x), ARRAY[]::text[]) INTO v_perms FROM unnest(COALESCE(p_permissions, ARRAY[]::text[])) AS x;
    IF NOT (v_perms <@ app_permission_catalog()) THEN
        RETURN QUERY SELECT 'invalid_permission'::text, NULL::uuid; RETURN;
    END IF;
    v_actor := app_user_id(p_auth_user_id);
    IF EXISTS (
        SELECT 1 FROM organization_memberships m JOIN users u ON u.id = m.user_id
        WHERE m.organization_id = p_organization_id AND u.email = v_email AND m.deleted_at IS NULL
    ) THEN
        RETURN QUERY SELECT 'already_member'::text, NULL::uuid; RETURN;
    END IF;
    UPDATE membership_invitations i SET revoked_at = now(), revoked_by_user_id = v_actor
     WHERE i.organization_id = p_organization_id AND i.email = v_email AND i.used_at IS NULL AND i.revoked_at IS NULL;
    INSERT INTO membership_invitations (organization_id, email, role, token_hash, expires_at, created_by_user_id, permissions)
    VALUES (p_organization_id, v_email, p_role::membership_role, p_token_hash, p_expires_at, v_actor, v_perms)
    RETURNING membership_invitations.id INTO v_new;
    INSERT INTO audit_logs (organization_id, user_id, entity, entity_id, action, after)
    VALUES (p_organization_id, v_actor, 'membership_invitation', v_new, 'create',
            jsonb_build_object('role', p_role, 'permissions', to_jsonb(v_perms)));
    RETURN QUERY SELECT 'ok'::text, v_new;
END
$$;

-- Aceptar la invitación: crea la membresía y le da los permisos que el dueño tildó. Un miembro
-- activo conserva lo suyo (aceptar no cambia permisos ni degrada a un dueño). Una membresía
-- dada de baja y reactivada arranca SOLO con los permisos de esta invitación.
CREATE OR REPLACE FUNCTION "app_accept_invitation"(p_token_hash bytea, p_auth_user_id uuid, p_email text)
    RETURNS TABLE (kind text, organization_id uuid)
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
#variable_conflict use_column
DECLARE
    v_email text := lower(btrim(p_email));
    v_user uuid;
    v_membership uuid;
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
            WHERE organization_memberships.deleted_at IS NOT NULL
        RETURNING id INTO v_membership;
        IF v_membership IS NOT NULL THEN
            UPDATE membership_permissions p SET revoked_at = now(), revoked_by_user_id = v_user
             WHERE p.membership_id = v_membership AND p.revoked_at IS NULL;
            IF m.role <> 'OWNER' THEN
                INSERT INTO membership_permissions (organization_id, membership_id, permission, granted_by_user_id)
                SELECT m.organization_id, v_membership, x, m.created_by_user_id FROM unnest(m.permissions) AS x;
                INSERT INTO audit_logs (organization_id, user_id, entity, entity_id, action, after)
                VALUES (m.organization_id, m.created_by_user_id, 'membership_permissions', v_membership, 'update', to_jsonb(m.permissions));
            END IF;
        END IF;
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

-- Dar de baja a alguien le revoca los permisos: si vuelve, no recupera lo anterior.
CREATE OR REPLACE FUNCTION "app_remove_member"(p_owner_auth_user_id uuid, p_organization_id uuid, p_membership_id uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_role membership_role;
BEGIN
    IF app_membership_role(p_owner_auth_user_id, p_organization_id) IS DISTINCT FROM 'OWNER' THEN
        RETURN 'forbidden';
    END IF;
    -- Bloquea las membresías del club: dos bajas simultáneas no pueden dejarlo sin dueño.
    PERFORM 1 FROM organization_memberships WHERE organization_id = p_organization_id FOR UPDATE;
    SELECT role INTO v_role FROM organization_memberships
     WHERE id = p_membership_id AND organization_id = p_organization_id AND deleted_at IS NULL;
    IF NOT FOUND THEN RETURN 'not_found'; END IF;
    IF v_role = 'OWNER' AND (
        SELECT count(*) FROM organization_memberships
         WHERE organization_id = p_organization_id AND role = 'OWNER' AND deleted_at IS NULL) < 2 THEN
        RETURN 'last_owner';
    END IF;
    UPDATE organization_memberships SET deleted_at = now(), updated_at = now()
     WHERE id = p_membership_id AND organization_id = p_organization_id;
    UPDATE membership_permissions SET revoked_at = now(), revoked_by_user_id = app_user_id(p_owner_auth_user_id)
     WHERE membership_id = p_membership_id AND revoked_at IS NULL;
    RETURN 'ok';
END
$$;

-- Sumar a alguien que ya tiene cuenta. Si se reactiva una membresía vieja, arranca sin permisos.
CREATE OR REPLACE FUNCTION "app_add_member"(p_owner_auth_user_id uuid, p_organization_id uuid, p_email text, p_role text) RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_user uuid; v_membership uuid;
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
        WHERE organization_memberships.deleted_at IS NOT NULL
    RETURNING id INTO v_membership;
    IF v_membership IS NOT NULL THEN
        UPDATE membership_permissions SET revoked_at = now(), revoked_by_user_id = app_user_id(p_owner_auth_user_id)
         WHERE membership_id = v_membership AND revoked_at IS NULL;
    END IF;
    RETURN true;
END
$$;

-- ---------------------------------------------------------------------------
-- Los administrativos que ya existen conservan lo que hoy pueden hacer: todo menos la
-- configuración del club, que hoy es solo del dueño.
-- ---------------------------------------------------------------------------
INSERT INTO membership_permissions (organization_id, membership_id, permission)
SELECT m.organization_id, m.id, x
FROM organization_memberships m
CROSS JOIN LATERAL unnest(app_permission_catalog()) AS x
WHERE m.role = 'ADMIN' AND m.deleted_at IS NULL AND x <> 'club.settings';
INSERT INTO audit_logs (organization_id, user_id, entity, entity_id, action, after)
SELECT m.organization_id, NULL, 'membership_permissions', m.id, 'backfill',
       to_jsonb(array_remove(app_permission_catalog(), 'club.settings'))
FROM organization_memberships m WHERE m.role = 'ADMIN' AND m.deleted_at IS NULL;

-- ---------------------------------------------------------------------------
-- Control de las acciones de dinero en la base. Cada fila de dinero guarda la persona que la
-- hizo: el trigger comprueba que esa persona tenga el permiso en ESE club. Si una ruta se
-- olvidara de comprobarlo, la base igual lo frena. Solo mira filas hechas por una persona:
-- los cobros de Mercado Pago y los jobs no llevan usuario y no pasan por acá.
-- (Aclaración: no frena a un cliente que falsifique el id de otra persona; para eso no hay
-- nada que hacer sin una conexión por usuario. Frena errores de la API.)
-- ---------------------------------------------------------------------------
CREATE FUNCTION "app_check_payment_permission"() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF NEW.method <> 'MERCADO_PAGO' AND NEW.recorded_by_user_id IS NOT NULL THEN
        IF NOT (app_user_has_permission(NEW.recorded_by_user_id, NEW.organization_id, 'payments.record')
                OR (NEW.method = 'TRANSFER' AND app_user_has_permission(NEW.recorded_by_user_id, NEW.organization_id, 'transfers.reconcile'))) THEN
            RAISE EXCEPTION 'Falta el permiso para cargar pagos' USING ERRCODE = '42501';
        END IF;
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER "payments_permission" BEFORE INSERT ON "payments"
    FOR EACH ROW EXECUTE FUNCTION "app_check_payment_permission"();

CREATE FUNCTION "app_check_reversal_permission"() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF NEW.user_id IS NOT NULL AND NOT app_user_has_permission(NEW.user_id, NEW.organization_id, 'payments.void') THEN
        RAISE EXCEPTION 'Falta el permiso para anular pagos' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER "payment_reversals_permission" BEFORE INSERT ON "payment_reversals"
    FOR EACH ROW EXECUTE FUNCTION "app_check_reversal_permission"();

-- Anular un cargo: payments.void. Descuento manual: discounts.manage. Los descuentos que sale
-- solos al emitir (`kind` informado) los hace quien emite: billing.issue (o discounts.manage).
CREATE FUNCTION "app_check_adjustment_permission"() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF NEW.type = 'VOID' THEN
        IF NOT app_user_has_permission(NEW.user_id, NEW.organization_id, 'payments.void') THEN
            RAISE EXCEPTION 'Falta el permiso para anular cargos' USING ERRCODE = '42501';
        END IF;
    ELSIF NEW.kind IS NULL THEN
        IF NOT app_user_has_permission(NEW.user_id, NEW.organization_id, 'discounts.manage') THEN
            RAISE EXCEPTION 'Falta el permiso de descuentos y becas' USING ERRCODE = '42501';
        END IF;
    ELSIF NOT (app_user_has_permission(NEW.user_id, NEW.organization_id, 'billing.issue')
               OR app_user_has_permission(NEW.user_id, NEW.organization_id, 'discounts.manage')) THEN
        RAISE EXCEPTION 'Falta el permiso para emitir cuotas' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER "charge_adjustments_permission" BEFORE INSERT ON "charge_adjustments"
    FOR EACH ROW EXECUTE FUNCTION "app_check_adjustment_permission"();

CREATE FUNCTION "app_check_charge_permission"() RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
    IF NEW.created_by_user_id IS NOT NULL AND NOT app_user_has_permission(NEW.created_by_user_id, NEW.organization_id, 'billing.issue') THEN
        RAISE EXCEPTION 'Falta el permiso para emitir cuotas y cargos' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER "charges_permission" BEFORE INSERT ON "charges"
    FOR EACH ROW EXECUTE FUNCTION "app_check_charge_permission"();

-- ---------------------------------------------------------------------------
-- Permisos de ejecución: solo el rol de runtime de los clubes.
-- ---------------------------------------------------------------------------
DO $$
DECLARE f regprocedure; r text;
BEGIN
    FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname IN ('app_permission_catalog', 'app_member_permissions', 'app_user_has_permission',
                            'app_set_member_permissions', 'app_create_membership_invitation')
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
