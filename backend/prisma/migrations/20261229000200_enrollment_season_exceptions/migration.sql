-- Excepciones manuales de categoría por inscripción y temporada. `enrollments.exception_equivalence_id` guarda UNA:
-- copiarla a la temporada nueva re-apuntándola cambiaba la categoría de la anterior. Acá quedan las demás, sin tocar
-- la que ya estaba. No se borran: se revocan (regla 6).

CREATE TABLE "enrollment_season_exceptions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "enrollment_id" UUID NOT NULL,
    "season_id" UUID NOT NULL,
    "equivalence_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_user_id" UUID,

    CONSTRAINT "enrollment_season_exceptions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "enrollment_season_exceptions_organization_id_enrollment_id_idx"
    ON "enrollment_season_exceptions" ("organization_id", "enrollment_id");
-- Una excepción vigente por inscripción y temporada.
CREATE UNIQUE INDEX "enrollment_season_exceptions_active_key"
    ON "enrollment_season_exceptions" ("organization_id", "enrollment_id", "season_id") WHERE "revoked_at" IS NULL;

ALTER TABLE "enrollment_season_exceptions"
    ADD CONSTRAINT "enrollment_season_exceptions_organization_id_fkey"
        FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "enrollment_season_exceptions_organization_id_enrollment_id_fkey"
        FOREIGN KEY ("organization_id", "enrollment_id") REFERENCES "enrollments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "enrollment_season_exceptions_organization_id_season_id_fkey"
        FOREIGN KEY ("organization_id", "season_id") REFERENCES "seasons"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "enrollment_season_exceptions_organization_id_equivalence_i_fkey"
        FOREIGN KEY ("organization_id", "equivalence_id") REFERENCES "category_equivalences"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "enrollment_season_exceptions_created_by_user_id_fkey"
        FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "enrollment_season_exceptions_revoked_by_user_id_fkey"
        FOREIGN KEY ("revoked_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "enrollment_season_exceptions_reason_check" CHECK (length(btrim("reason")) BETWEEN 1 AND 500),
    ADD CONSTRAINT "enrollment_season_exceptions_revocation_check" CHECK (("revoked_at" IS NULL) = ("revoked_by_user_id" IS NULL));

-- La categoría tiene que ser de la liga de la inscripción y de la temporada indicada; después solo se revoca.
CREATE FUNCTION "app_check_season_exception"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NOT EXISTS (
            SELECT 1 FROM enrollments e
            JOIN category_equivalences x ON x.organization_id = e.organization_id AND x.league_id = e.league_id
            WHERE e.organization_id = NEW.organization_id AND e.id = NEW.enrollment_id
              AND x.id = NEW.equivalence_id AND x.season_id = NEW.season_id
        ) THEN
            RAISE EXCEPTION 'La categoría no es de la liga de la inscripción en esa temporada';
        END IF;
    ELSIF ROW(NEW.organization_id, NEW.enrollment_id, NEW.season_id, NEW.equivalence_id, NEW.reason, NEW.created_by_user_id, NEW.created_at)
          IS DISTINCT FROM ROW(OLD.organization_id, OLD.enrollment_id, OLD.season_id, OLD.equivalence_id, OLD.reason, OLD.created_by_user_id, OLD.created_at)
          OR OLD.revoked_at IS NOT NULL THEN
        RAISE EXCEPTION 'Una excepción de temporada solo se revoca';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER "enrollment_season_exceptions_check" BEFORE INSERT OR UPDATE ON "enrollment_season_exceptions"
    FOR EACH ROW EXECUTE FUNCTION "app_check_season_exception"();

ALTER TABLE "enrollment_season_exceptions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "enrollment_season_exceptions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "enrollment_season_exceptions_tenant_isolation" ON "enrollment_season_exceptions" FOR ALL TO miclub_app
    USING ("organization_id" = app_current_organization_id()) WITH CHECK ("organization_id" = app_current_organization_id());
GRANT SELECT, INSERT, UPDATE ON "enrollment_season_exceptions" TO "miclub_app";
-- El socio no recibe ningún privilegio: el motivo es del club.
