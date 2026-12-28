
-- CreateEnum
CREATE TYPE "adjustment_kind" AS ENUM ('MULTI_DISCIPLINE', 'SIBLING', 'SCHOLARSHIP');

-- CreateEnum
CREATE TYPE "equivalence_status" AS ENUM ('DRAFT', 'CONFIRMED');

-- CreateEnum
CREATE TYPE "discount_rule_kind" AS ENUM ('MULTI_DISCIPLINE', 'SIBLING');

-- CreateEnum
CREATE TYPE "discount_value_type" AS ENUM ('PERCENT', 'FIXED');

-- CreateEnum
CREATE TYPE "sibling_scope" AS ENUM ('FAMILY', 'SAME_DISCIPLINE');

-- DropIndex
DROP INDEX "charges_organization_id_account_id_billing_period_id_type_key";

-- AlterTable
ALTER TABLE "category_prices" ADD COLUMN     "billing_months" SMALLINT[],
ADD COLUMN     "discipline_id" UUID;

-- AlterTable
ALTER TABLE "charge_adjustments" ADD COLUMN     "discount_rule_id" UUID,
ADD COLUMN     "kind" "adjustment_kind",
ADD COLUMN     "scholarship_id" UUID;

-- AlterTable
ALTER TABLE "charges" ADD COLUMN     "discipline_id" UUID,
ADD COLUMN     "enrollment_id" UUID,
ADD COLUMN     "person_id" UUID;

-- CreateTable
CREATE TABLE "disciplines" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "disciplines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "leagues" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "discipline_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deleted_at" TIMESTAMPTZ(6),

    CONSTRAINT "leagues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seasons" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "year" INTEGER NOT NULL,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seasons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "category_equivalences" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "league_id" UUID NOT NULL,
    "season_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "birth_year_from" INTEGER NOT NULL,
    "birth_year_to" INTEGER NOT NULL,
    "status" "equivalence_status" NOT NULL DEFAULT 'DRAFT',
    "confirmed_at" TIMESTAMPTZ(6),
    "confirmed_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "category_equivalences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "enrollments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "discipline_id" UUID NOT NULL,
    "league_id" UUID NOT NULL,
    "started_on" DATE NOT NULL,
    "ended_on" DATE,
    "exception_equivalence_id" UUID,
    "exception_reason" TEXT,
    "created_by_user_id" UUID NOT NULL,
    "ended_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "enrollments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "discount_rules" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "kind" "discount_rule_kind" NOT NULL,
    "value_type" "discount_value_type" NOT NULL,
    "percent_bp" INTEGER,
    "fixed_cents" BIGINT,
    "sibling_scope" "sibling_scope",
    "active" BOOLEAN NOT NULL DEFAULT true,
    "updated_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "discount_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scholarships" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "discipline_id" UUID,
    "value_type" "discount_value_type" NOT NULL,
    "percent_bp" INTEGER,
    "fixed_cents" BIGINT,
    "valid_from" DATE NOT NULL,
    "valid_to" DATE,
    "reason" TEXT NOT NULL,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_user_id" UUID,

    CONSTRAINT "scholarships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_settings" (
    "organization_id" UUID NOT NULL,
    "stack_discounts" BOOLEAN NOT NULL DEFAULT false,
    "updated_by_user_id" UUID NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "billing_settings_pkey" PRIMARY KEY ("organization_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "disciplines_organization_id_id_key" ON "disciplines"("organization_id", "id");

-- CreateIndex
CREATE INDEX "leagues_organization_id_discipline_id_idx" ON "leagues"("organization_id", "discipline_id");

-- CreateIndex
CREATE UNIQUE INDEX "leagues_organization_id_id_key" ON "leagues"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "leagues_organization_id_discipline_id_id_key" ON "leagues"("organization_id", "discipline_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "seasons_organization_id_id_key" ON "seasons"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "seasons_organization_id_year_key" ON "seasons"("organization_id", "year");

-- CreateIndex
CREATE INDEX "category_equivalences_organization_id_league_id_season_id_idx" ON "category_equivalences"("organization_id", "league_id", "season_id");

-- CreateIndex
CREATE UNIQUE INDEX "category_equivalences_organization_id_id_key" ON "category_equivalences"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "category_equivalences_organization_id_league_id_id_key" ON "category_equivalences"("organization_id", "league_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "category_equivalences_organization_id_league_id_season_id_n_key" ON "category_equivalences"("organization_id", "league_id", "season_id", "name");

-- CreateIndex
CREATE INDEX "enrollments_organization_id_person_id_idx" ON "enrollments"("organization_id", "person_id");

-- CreateIndex
CREATE INDEX "enrollments_organization_id_discipline_id_league_id_idx" ON "enrollments"("organization_id", "discipline_id", "league_id");

-- CreateIndex
CREATE UNIQUE INDEX "enrollments_organization_id_id_key" ON "enrollments"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "discount_rules_organization_id_id_key" ON "discount_rules"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "discount_rules_organization_id_kind_key" ON "discount_rules"("organization_id", "kind");

-- CreateIndex
CREATE INDEX "scholarships_organization_id_person_id_idx" ON "scholarships"("organization_id", "person_id");

-- CreateIndex
CREATE UNIQUE INDEX "scholarships_organization_id_id_key" ON "scholarships"("organization_id", "id");

-- CreateIndex
CREATE INDEX "category_prices_organization_id_discipline_id_category_id_v_idx" ON "category_prices"("organization_id", "discipline_id", "category_id", "valid_from");

-- CreateIndex
CREATE INDEX "charges_organization_id_person_id_idx" ON "charges"("organization_id", "person_id");

-- CreateIndex
CREATE INDEX "charges_organization_id_discipline_id_idx" ON "charges"("organization_id", "discipline_id");

-- AddForeignKey
ALTER TABLE "charges" ADD CONSTRAINT "charges_organization_id_person_id_fkey" FOREIGN KEY ("organization_id", "person_id") REFERENCES "people"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "charges" ADD CONSTRAINT "charges_organization_id_discipline_id_fkey" FOREIGN KEY ("organization_id", "discipline_id") REFERENCES "disciplines"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "charges" ADD CONSTRAINT "charges_organization_id_enrollment_id_fkey" FOREIGN KEY ("organization_id", "enrollment_id") REFERENCES "enrollments"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "charge_adjustments" ADD CONSTRAINT "charge_adjustments_organization_id_discount_rule_id_fkey" FOREIGN KEY ("organization_id", "discount_rule_id") REFERENCES "discount_rules"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "charge_adjustments" ADD CONSTRAINT "charge_adjustments_organization_id_scholarship_id_fkey" FOREIGN KEY ("organization_id", "scholarship_id") REFERENCES "scholarships"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "category_prices" ADD CONSTRAINT "category_prices_organization_id_discipline_id_fkey" FOREIGN KEY ("organization_id", "discipline_id") REFERENCES "disciplines"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "disciplines" ADD CONSTRAINT "disciplines_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leagues" ADD CONSTRAINT "leagues_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leagues" ADD CONSTRAINT "leagues_organization_id_discipline_id_fkey" FOREIGN KEY ("organization_id", "discipline_id") REFERENCES "disciplines"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seasons" ADD CONSTRAINT "seasons_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "category_equivalences" ADD CONSTRAINT "category_equivalences_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "category_equivalences" ADD CONSTRAINT "category_equivalences_organization_id_league_id_fkey" FOREIGN KEY ("organization_id", "league_id") REFERENCES "leagues"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "category_equivalences" ADD CONSTRAINT "category_equivalences_organization_id_season_id_fkey" FOREIGN KEY ("organization_id", "season_id") REFERENCES "seasons"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_organization_id_person_id_fkey" FOREIGN KEY ("organization_id", "person_id") REFERENCES "people"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_organization_id_discipline_id_fkey" FOREIGN KEY ("organization_id", "discipline_id") REFERENCES "disciplines"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_organization_id_discipline_id_league_id_fkey" FOREIGN KEY ("organization_id", "discipline_id", "league_id") REFERENCES "leagues"("organization_id", "discipline_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "enrollments" ADD CONSTRAINT "enrollments_organization_id_league_id_exception_equivalenc_fkey" FOREIGN KEY ("organization_id", "league_id", "exception_equivalence_id") REFERENCES "category_equivalences"("organization_id", "league_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discount_rules" ADD CONSTRAINT "discount_rules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scholarships" ADD CONSTRAINT "scholarships_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scholarships" ADD CONSTRAINT "scholarships_organization_id_person_id_fkey" FOREIGN KEY ("organization_id", "person_id") REFERENCES "people"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scholarships" ADD CONSTRAINT "scholarships_organization_id_discipline_id_fkey" FOREIGN KEY ("organization_id", "discipline_id") REFERENCES "disciplines"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "billing_settings" ADD CONSTRAINT "billing_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ===========================================================================
-- Escrito a mano: Prisma no genera checks, índices parciales, triggers ni RLS.
--
-- Esta migración es solo aditiva: columnas nuevas y nulables, tablas nuevas, y el reemplazo
-- del único índice único de `charges` por tres parciales que lo contienen (ver 1.). Un club
-- que no usa disciplinas emite y cobra exactamente como antes.
-- ===========================================================================

-- 1. Emisión idempotente. El índice anterior (cuenta, período, tipo) impedía dos cuotas de una
--    misma cuenta en un período. Ahora hay tres claves, según qué es el cargo:
--    a. sin socio: la emisión anterior a las disciplinas (una cuota por cuenta), igual que antes.
--    b. de una inscripción: una cuota por inscripción y período.
--    c. cuota social: una por socio y período.
CREATE UNIQUE INDEX "charges_account_fee_key" ON "charges" ("organization_id", "account_id", "billing_period_id", "type")
    WHERE "person_id" IS NULL;
CREATE UNIQUE INDEX "charges_enrollment_fee_key" ON "charges" ("organization_id", "billing_period_id", "enrollment_id")
    WHERE "enrollment_id" IS NOT NULL AND "type" = 'FEE';
CREATE UNIQUE INDEX "charges_social_fee_key" ON "charges" ("organization_id", "billing_period_id", "person_id")
    WHERE "enrollment_id" IS NULL AND "person_id" IS NOT NULL AND "type" = 'FEE';

-- 2. Validaciones
ALTER TABLE "charges" ADD CONSTRAINT "charges_enrollment_check"
    CHECK ("enrollment_id" IS NULL OR ("person_id" IS NOT NULL AND "discipline_id" IS NOT NULL));
ALTER TABLE "category_prices" ADD CONSTRAINT "category_prices_months_check"
    CHECK ("billing_months" IS NULL OR (cardinality("billing_months") BETWEEN 1 AND 12
        AND "billing_months" <@ ARRAY[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]::smallint[]));
ALTER TABLE "disciplines" ADD CONSTRAINT "disciplines_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 80);
ALTER TABLE "leagues" ADD CONSTRAINT "leagues_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 80);
ALTER TABLE "seasons"
    ADD CONSTRAINT "seasons_year_check" CHECK ("year" BETWEEN 2000 AND 2100),
    ADD CONSTRAINT "seasons_dates_check" CHECK ("ends_on" > "starts_on");
ALTER TABLE "category_equivalences"
    ADD CONSTRAINT "category_equivalences_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 80),
    ADD CONSTRAINT "category_equivalences_years_check"
        CHECK ("birth_year_from" BETWEEN 1900 AND 2100 AND "birth_year_to" BETWEEN "birth_year_from" AND 2100),
    ADD CONSTRAINT "category_equivalences_confirmed_check" CHECK (("status" = 'CONFIRMED') = ("confirmed_at" IS NOT NULL));
ALTER TABLE "enrollments"
    ADD CONSTRAINT "enrollments_dates_check" CHECK ("ended_on" IS NULL OR "ended_on" >= "started_on"),
    ADD CONSTRAINT "enrollments_exception_check"
        CHECK (("exception_equivalence_id" IS NULL) = ("exception_reason" IS NULL)),
    ADD CONSTRAINT "enrollments_exception_reason_check"
        CHECK ("exception_reason" IS NULL OR length(btrim("exception_reason")) BETWEEN 1 AND 500);
ALTER TABLE "discount_rules"
    ADD CONSTRAINT "discount_rules_value_check" CHECK (
        ("value_type" = 'PERCENT' AND "percent_bp" BETWEEN 1 AND 10000 AND "fixed_cents" IS NULL)
        OR ("value_type" = 'FIXED' AND "fixed_cents" > 0 AND "percent_bp" IS NULL)),
    ADD CONSTRAINT "discount_rules_scope_check" CHECK (("kind" = 'SIBLING') = ("sibling_scope" IS NOT NULL));
ALTER TABLE "scholarships"
    ADD CONSTRAINT "scholarships_value_check" CHECK (
        ("value_type" = 'PERCENT' AND "percent_bp" BETWEEN 1 AND 10000 AND "fixed_cents" IS NULL)
        OR ("value_type" = 'FIXED' AND "fixed_cents" > 0 AND "percent_bp" IS NULL)),
    ADD CONSTRAINT "scholarships_dates_check" CHECK ("valid_to" IS NULL OR "valid_to" >= "valid_from"),
    ADD CONSTRAINT "scholarships_reason_check" CHECK (length(btrim("reason")) BETWEEN 1 AND 1000);

-- 3. Unicidad de lo vigente (baja lógica: un nombre dado de baja se puede reutilizar)
CREATE UNIQUE INDEX "disciplines_active_name_key" ON "disciplines" ("organization_id", lower("name")) WHERE "deleted_at" IS NULL;
CREATE UNIQUE INDEX "leagues_active_name_key" ON "leagues" ("organization_id", "discipline_id", lower("name")) WHERE "deleted_at" IS NULL;
-- Una inscripción vigente por socio y disciplina. Reinscribirse después de una baja crea otra fila.
CREATE UNIQUE INDEX "enrollments_active_key" ON "enrollments" ("organization_id", "person_id", "discipline_id") WHERE "ended_on" IS NULL;

-- 4. Reglas que se hacen cumplir en la base
-- Para inscribirse hace falta la fecha de nacimiento: de ella se deriva la categoría deportiva.
CREATE FUNCTION "app_check_enrollment_insert"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_birth date;
BEGIN
    SELECT birth_date INTO v_birth FROM people WHERE organization_id = NEW.organization_id AND id = NEW.person_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Socio % inexistente', NEW.person_id; END IF;
    IF v_birth IS NULL THEN
        RAISE EXCEPTION 'El socio necesita fecha de nacimiento para inscribirse en una disciplina';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER "enrollments_check_insert" BEFORE INSERT ON "enrollments"
    FOR EACH ROW EXECUTE FUNCTION "app_check_enrollment_insert"();

-- De una inscripción solo cambian el cierre y la excepción. Una baja no se deshace: se reinscribe.
CREATE FUNCTION "app_check_enrollment_update"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.organization_id <> OLD.organization_id OR NEW.person_id <> OLD.person_id
        OR NEW.discipline_id <> OLD.discipline_id OR NEW.league_id <> OLD.league_id
        OR NEW.started_on <> OLD.started_on OR NEW.created_by_user_id <> OLD.created_by_user_id THEN
        RAISE EXCEPTION 'Socio, disciplina, liga y alta de una inscripción no se modifican';
    END IF;
    IF OLD.ended_on IS NOT NULL AND NEW.ended_on IS DISTINCT FROM OLD.ended_on THEN
        RAISE EXCEPTION 'La inscripción ya está dada de baja: para volver, inscribir de nuevo';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER "enrollments_check_update" BEFORE UPDATE ON "enrollments"
    FOR EACH ROW EXECUTE FUNCTION "app_check_enrollment_update"();

-- Una tabla de equivalencias confirmada no se edita (conserva la historia de la temporada):
-- se reabre explícitamente (queda auditado) o se arma la de la temporada siguiente.
CREATE FUNCTION "app_check_equivalence_update"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.organization_id <> OLD.organization_id OR NEW.league_id <> OLD.league_id OR NEW.season_id <> OLD.season_id THEN
        RAISE EXCEPTION 'Liga y temporada de una equivalencia no se modifican';
    END IF;
    IF OLD.status = 'CONFIRMED' AND NEW.status = 'CONFIRMED'
        AND (NEW.name <> OLD.name OR NEW.birth_year_from <> OLD.birth_year_from OR NEW.birth_year_to <> OLD.birth_year_to) THEN
        RAISE EXCEPTION 'La tabla de equivalencias está confirmada: reabrirla para editarla';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER "category_equivalences_check_update" BEFORE UPDATE ON "category_equivalences"
    FOR EACH ROW EXECUTE FUNCTION "app_check_equivalence_update"();

-- De una beca solo cambia su revocación.
CREATE FUNCTION "app_check_scholarship_update"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF ROW(NEW.organization_id, NEW.person_id, NEW.discipline_id, NEW.value_type, NEW.percent_bp, NEW.fixed_cents,
           NEW.valid_from, NEW.valid_to, NEW.reason, NEW.created_by_user_id)
       IS DISTINCT FROM ROW(OLD.organization_id, OLD.person_id, OLD.discipline_id, OLD.value_type, OLD.percent_bp,
           OLD.fixed_cents, OLD.valid_from, OLD.valid_to, OLD.reason, OLD.created_by_user_id)
       OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS DISTINCT FROM OLD.revoked_at) THEN
        RAISE EXCEPTION 'Una beca solo se revoca: para cambiarla, otorgar una nueva';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER "scholarships_check_update" BEFORE UPDATE ON "scholarships"
    FOR EACH ROW EXECUTE FUNCTION "app_check_scholarship_update"();

-- 5. Permisos y aislamiento por club. Ninguna tabla nueva tiene DELETE (regla 6), salvo el punto 7.
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['disciplines', 'leagues', 'seasons', 'category_equivalences', 'enrollments',
        'discount_rules', 'scholarships', 'billing_settings']
    LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO miclub_app USING (organization_id = app_current_organization_id()) WITH CHECK (organization_id = app_current_organization_id())', t || '_tenant_isolation', t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO miclub_app', t);
    END LOOP;
END
$$;

-- 6. El socio (rol miclub_member) solo LEE, y solo lo suyo:
--    - sus inscripciones: las de las personas de sus cuentas vinculadas (la subconsulta a
--      `people` pasa por la política del socio, que ya limita a club Y cuenta);
--    - nombres de disciplinas, ligas, temporadas y tablas confirmadas, para entender su cuenta,
--      solo del club donde tiene un vínculo vigente.
--    No ve becas, reglas de descuento ni la configuración de cobranza.
GRANT SELECT ON "enrollments", "disciplines", "leagues", "seasons", "category_equivalences" TO "miclub_member";
CREATE POLICY "enrollments_member_own" ON "enrollments" FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND "person_id" IN (SELECT "id" FROM "people"));
CREATE POLICY "disciplines_member_linked" ON "disciplines" FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND EXISTS (SELECT 1 FROM "person_user_links"));
CREATE POLICY "leagues_member_linked" ON "leagues" FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND EXISTS (SELECT 1 FROM "person_user_links"));
CREATE POLICY "seasons_member_linked" ON "seasons" FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND EXISTS (SELECT 1 FROM "person_user_links"));
CREATE POLICY "category_equivalences_member_linked" ON "category_equivalences" FOR SELECT TO "miclub_member"
    USING ("organization_id" = "app_current_organization_id"() AND "status" = 'CONFIRMED'
           AND EXISTS (SELECT 1 FROM "person_user_links"));

-- 7. Una fila de una tabla de equivalencias en BORRADOR se puede quitar mientras se arma la
--    tabla de la temporada. Las confirmadas no se borran nunca (conservan la historia).
GRANT DELETE ON "category_equivalences" TO "miclub_app";
CREATE FUNCTION "app_check_equivalence_delete"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.status <> 'DRAFT' THEN
        RAISE EXCEPTION 'Una equivalencia confirmada no se borra';
    END IF;
    RETURN OLD;
END
$$;
CREATE TRIGGER "category_equivalences_check_delete" BEFORE DELETE ON "category_equivalences"
    FOR EACH ROW EXECUTE FUNCTION "app_check_equivalence_delete"();
