-- Lista los clubes en los que un usuario de Supabase Auth es miembro activo.
--
-- Igual que `app_membership_role`: el rol de runtime no ve filas de otros clubes
-- sin `app.organization_id`, así que la lectura cross-club corre como dueño de la
-- migración. Solo devuelve las membresías del `auth_user_id` que llega, y ese id
-- sale del JWT verificado. Nunca devuelve email ni datos de otros usuarios.

CREATE FUNCTION "app_user_memberships"(p_auth_user_id uuid)
RETURNS TABLE (organization_id uuid, organization_name text, role text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT o."id", o."name", m."role"::text
  FROM "organization_memberships" AS m
  INNER JOIN "users" AS u ON u."id" = m."user_id"
  INNER JOIN "organizations" AS o ON o."id" = m."organization_id"
  WHERE u."auth_user_id" = p_auth_user_id
    AND u."deleted_at" IS NULL
    AND m."deleted_at" IS NULL
    AND o."deleted_at" IS NULL
  ORDER BY o."name", o."id"
$$;

REVOKE ALL ON FUNCTION "app_user_memberships"(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "app_user_memberships"(uuid) TO "miclub_app";

-- En Supabase, los privilegios por defecto pueden otorgar EXECUTE a estos roles.
DO $$
DECLARE
  role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated', 'service_role']
  LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('REVOKE ALL ON FUNCTION "app_user_memberships"(uuid) FROM %I', role_name);
    END IF;
  END LOOP;
END
$$;
