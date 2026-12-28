-- Cierra la baja directa de miembros: con `UPDATE ("deleted_at")` abierto, el rol de
-- runtime podía dar de baja a un OWNER (o a cualquiera) por SQL directo, sin pasar por
-- ninguna comprobación. Misma lógica que `app_add_member` (revoke_membership_role_update):
-- la baja va por una función SECURITY DEFINER que exige que quien llama sea OWNER del club.
--
-- No se edita la migración anterior: se revoca acá.
REVOKE UPDATE ("updated_at", "deleted_at") ON "organization_memberships" FROM "miclub_app";

-- Da de baja (lógica) a un miembro. Devuelve el resultado como texto para que la API
-- elija el mensaje; nunca devuelve datos del miembro.
--   ok          se dio de baja
--   forbidden   quien llama no es OWNER activo de ese club
--   not_found   no hay un miembro activo con ese id en ese club
--   last_owner  es el único OWNER: el club no puede quedarse sin dueño
CREATE FUNCTION "app_remove_member"(p_owner_auth_user_id uuid, p_organization_id uuid, p_membership_id uuid) RETURNS text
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
    RETURN 'ok';
END
$$;

REVOKE ALL ON FUNCTION "app_remove_member"(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "app_remove_member"(uuid, uuid, uuid) TO "miclub_app";
