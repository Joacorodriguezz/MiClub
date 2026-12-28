-- Segundo color del club, OPCIONAL. Null = la pantalla lo calcula a partir del principal. Aditiva: no toca datos.
ALTER TABLE "organizations" ADD COLUMN "secondary_color" TEXT;
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_secondary_color_check" CHECK ("secondary_color" ~ '^#[0-9a-f]{6}$');
GRANT SELECT ("secondary_color") ON "organizations" TO "miclub_member";

-- Las dos listas de clubes (administración y socio) lo incluyen, para pintar la pantalla sin otra consulta.
-- Cambiar las columnas que devuelve una función obliga a recrearla, y con ella sus permisos.
DROP FUNCTION "app_my_organizations"(uuid);
CREATE FUNCTION "app_my_organizations"(p_auth_user_id uuid)
    RETURNS TABLE (id uuid, name text, role text, color text, secondary_color text)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT o.id, o.name, m.role::text, o.color, o.secondary_color
    FROM organization_memberships m
    JOIN users u ON u.id = m.user_id AND u.deleted_at IS NULL
    JOIN organizations o ON o.id = m.organization_id AND o.deleted_at IS NULL
    WHERE u.auth_user_id = p_auth_user_id AND m.deleted_at IS NULL
    ORDER BY o.name
$$;

DROP FUNCTION "app_member_clubs"(uuid);
CREATE FUNCTION "app_member_clubs"(p_auth_user_id uuid)
    RETURNS TABLE (id uuid, name text, color text, secondary_color text)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT DISTINCT o.id, o.name, o.color, o.secondary_color
    FROM person_user_links l
    JOIN users u ON u.id = l.user_id AND u.deleted_at IS NULL
    JOIN organizations o ON o.id = l.organization_id AND o.deleted_at IS NULL
    WHERE u.auth_user_id = p_auth_user_id AND l.revoked_at IS NULL
    ORDER BY o.name, o.id
$$;

DO $$
DECLARE f text; r text;
BEGIN
    FOREACH f IN ARRAY ARRAY['app_my_organizations(uuid)', 'app_member_clubs(uuid)'] LOOP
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
