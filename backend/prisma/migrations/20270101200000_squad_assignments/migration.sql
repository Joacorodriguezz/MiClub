-- DT 1: acceso para directores técnicos. Un permiso (`squad.view`) y de qué planteles se ocupa cada persona del equipo.

CREATE OR REPLACE FUNCTION "app_permission_catalog"() RETURNS text[]
    LANGUAGE sql IMMUTABLE SET search_path = public AS $$
    SELECT ARRAY[
        'members.view', 'members.edit', 'finance.view', 'payments.record', 'payments.void', 'billing.issue',
        'discounts.manage', 'debtors.notify', 'transfers.reconcile', 'pricing.manage', 'club.settings', 'people.invite',
        'squad.view'
    ]::text[]
$$;

-- Plantel = una categoría deportiva de una liga (`category` nula: toda la liga). La categoría va por nombre porque se deriva
-- cada temporada: "Sub 13" sigue siendo la del DT aunque cambien los años de nacimiento que cubre.
CREATE TABLE "squad_assignments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "league_id" UUID NOT NULL,
    "category" TEXT,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_user_id" UUID,

    CONSTRAINT "squad_assignments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "squad_assignments_category_check" CHECK ("category" IS NULL OR btrim("category") <> '')
);
CREATE INDEX "squad_assignments_organization_id_membership_id_idx" ON "squad_assignments"("organization_id", "membership_id");
CREATE UNIQUE INDEX "squad_assignments_active_key" ON "squad_assignments"("membership_id", "league_id", lower(COALESCE("category", '')))
    WHERE "revoked_at" IS NULL;

ALTER TABLE "squad_assignments" ADD CONSTRAINT "squad_assignments_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "squad_assignments" ADD CONSTRAINT "squad_assignments_membership_id_organization_id_fkey"
    FOREIGN KEY ("membership_id", "organization_id") REFERENCES "organization_memberships"("id", "organization_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "squad_assignments" ADD CONSTRAINT "squad_assignments_organization_id_league_id_fkey"
    FOREIGN KEY ("organization_id", "league_id") REFERENCES "leagues"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- El rol de la API solo lee: asigna únicamente la función de abajo, que comprueba que lo pida el dueño.
ALTER TABLE "squad_assignments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "squad_assignments" FORCE ROW LEVEL SECURITY;
CREATE POLICY "squad_assignments_tenant_isolation" ON "squad_assignments"
    FOR SELECT TO "miclub_app" USING ("organization_id" = "app_current_organization_id"());
CREATE POLICY "squad_assignments_owner" ON "squad_assignments" FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true);
GRANT SELECT ON "squad_assignments" TO "miclub_app";

-- Deja a esa persona con exactamente estos planteles: `[{"leagueId": "...", "category": "Sub 13" | null}]`.
CREATE FUNCTION "app_set_squad_assignments"(
    p_actor_auth_user_id uuid, p_organization_id uuid, p_membership_id uuid, p_squads jsonb
) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
    v_actor uuid := app_user_id(p_actor_auth_user_id);
    v_target organization_memberships%ROWTYPE;
    v_before jsonb;
    v_after jsonb;
BEGIN
    IF app_membership_role(p_actor_auth_user_id, p_organization_id) IS DISTINCT FROM 'OWNER' THEN RETURN 'forbidden'; END IF;
    SELECT * INTO v_target FROM organization_memberships
     WHERE id = p_membership_id AND organization_id = p_organization_id AND deleted_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RETURN 'not_found'; END IF;
    IF v_target.role = 'OWNER' THEN RETURN 'target_is_owner'; END IF;
    IF EXISTS (
        SELECT 1 FROM jsonb_to_recordset(p_squads) AS s("leagueId" uuid, "category" text)
        WHERE NOT EXISTS (SELECT 1 FROM leagues l WHERE l.id = s."leagueId" AND l.organization_id = p_organization_id AND l.deleted_at IS NULL)
    ) THEN RETURN 'invalid_squad'; END IF;

    SELECT COALESCE(jsonb_agg(jsonb_build_object('leagueId', league_id, 'category', category) ORDER BY league_id, category), '[]'::jsonb)
      INTO v_before FROM squad_assignments WHERE membership_id = p_membership_id AND revoked_at IS NULL;

    UPDATE squad_assignments a SET revoked_at = now(), revoked_by_user_id = v_actor
     WHERE a.membership_id = p_membership_id AND a.revoked_at IS NULL AND NOT EXISTS (
        SELECT 1 FROM jsonb_to_recordset(p_squads) AS s("leagueId" uuid, "category" text)
        WHERE s."leagueId" = a.league_id AND lower(COALESCE(btrim(s."category"), '')) = lower(COALESCE(a.category, '')));
    INSERT INTO squad_assignments (organization_id, membership_id, league_id, category, created_by_user_id)
    SELECT p_organization_id, p_membership_id, s."leagueId", NULLIF(btrim(s."category"), ''), v_actor
      FROM jsonb_to_recordset(p_squads) AS s("leagueId" uuid, "category" text)
    ON CONFLICT DO NOTHING;

    SELECT COALESCE(jsonb_agg(jsonb_build_object('leagueId', league_id, 'category', category) ORDER BY league_id, category), '[]'::jsonb)
      INTO v_after FROM squad_assignments WHERE membership_id = p_membership_id AND revoked_at IS NULL;
    IF v_after <> v_before THEN
        INSERT INTO audit_logs (organization_id, user_id, entity, entity_id, action, before, after)
        VALUES (p_organization_id, v_actor, 'squad_assignments', p_membership_id, 'update', v_before, v_after);
    END IF;
    RETURN 'ok';
END
$$;
REVOKE ALL ON FUNCTION "app_set_squad_assignments"(uuid, uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "app_set_squad_assignments"(uuid, uuid, uuid, jsonb) TO "miclub_app";

-- Al quitar a alguien del equipo se van sus planteles: si más adelante vuelve a entrar, no recupera menores a cargo.
CREATE FUNCTION "app_revoke_squads_on_leave"() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
    UPDATE squad_assignments SET revoked_at = now() WHERE membership_id = NEW.id AND revoked_at IS NULL;
    RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION "app_revoke_squads_on_leave"() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "app_revoke_squads_on_leave"() TO "miclub_app";
CREATE TRIGGER "organization_memberships_revoke_squads" AFTER UPDATE OF "deleted_at" ON "organization_memberships"
    FOR EACH ROW WHEN (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL) EXECUTE FUNCTION "app_revoke_squads_on_leave"();
