-- Color del club: tiñe el panel y la página de pago. Null = el de MiClub.
ALTER TABLE "organizations" ADD COLUMN "color" TEXT;
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_color_check" CHECK ("color" ~ '^#[0-9a-f]{6}$');

-- La lista de clubes incluye el color, para teñir el panel sin otra consulta. Cambiar las
-- columnas que devuelve obliga a recrearla, y con ella sus permisos.
DROP FUNCTION "app_my_organizations"(uuid);
CREATE FUNCTION "app_my_organizations"(p_auth_user_id uuid) RETURNS TABLE (id uuid, name text, role text, color text)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT o.id, o.name, m.role::text, o.color
    FROM organization_memberships m
    JOIN users u ON u.id = m.user_id AND u.deleted_at IS NULL
    JOIN organizations o ON o.id = m.organization_id AND o.deleted_at IS NULL
    WHERE u.auth_user_id = p_auth_user_id AND m.deleted_at IS NULL
    ORDER BY o.name
$$;
REVOKE ALL ON FUNCTION "app_my_organizations"(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "app_my_organizations"(uuid) TO "miclub_app";
DO $$
DECLARE r text;
BEGIN
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
            EXECUTE format('REVOKE ALL ON FUNCTION app_my_organizations(uuid) FROM %I', r);
        END IF;
    END LOOP;
END
$$;
