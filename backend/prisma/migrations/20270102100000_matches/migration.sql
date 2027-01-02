-- DT 2: partidos de cada plantel, quiénes jugaron y los cambios. Los minutos no se guardan: se calculan con los cambios.

CREATE OR REPLACE FUNCTION "app_permission_catalog"() RETURNS text[]
    LANGUAGE sql IMMUTABLE SET search_path = public AS $$
    SELECT ARRAY[
        'members.view', 'members.edit', 'finance.view', 'payments.record', 'payments.void', 'billing.issue',
        'discounts.manage', 'debtors.notify', 'transfers.reconcile', 'pricing.manage', 'club.settings', 'people.invite',
        'squad.view', 'matches.edit'
    ]::text[]
$$;

-- Cómo se juega cada disciplina. Son los valores con los que arranca un partido nuevo; todo nulo: sin definir.
ALTER TABLE "disciplines"
    ADD COLUMN "match_minutes" INTEGER,
    ADD COLUMN "match_starters" INTEGER,
    ADD COLUMN "match_max_substitutions" INTEGER,
    ADD COLUMN "match_reentry" BOOLEAN NOT NULL DEFAULT false,
    ADD CONSTRAINT "disciplines_match_rules_check" CHECK (
        "match_minutes" BETWEEN 1 AND 300 AND "match_starters" BETWEEN 1 AND 30 AND "match_max_substitutions" BETWEEN 0 AND 100);

CREATE TYPE "MatchVenue" AS ENUM ('HOME', 'AWAY', 'NEUTRAL');

-- El partido guarda sus propias reglas: cambiar las de la disciplina no altera los minutos de lo ya jugado.
CREATE TABLE "matches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "league_id" UUID NOT NULL,
    "category" TEXT,
    "played_on" DATE NOT NULL,
    "opponent" TEXT NOT NULL,
    "venue" "MatchVenue" NOT NULL,
    "own_score" INTEGER,
    "opponent_score" INTEGER,
    "minutes" INTEGER,
    "starters" INTEGER,
    "max_substitutions" INTEGER,
    "reentry" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "request_id" UUID,
    "created_by_user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voided_at" TIMESTAMPTZ(6),
    "voided_by_user_id" UUID,

    CONSTRAINT "matches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "matches_opponent_check" CHECK (btrim("opponent") <> ''),
    CONSTRAINT "matches_score_check" CHECK (("own_score" IS NULL) = ("opponent_score" IS NULL) AND "own_score" >= 0 AND "opponent_score" >= 0),
    CONSTRAINT "matches_rules_check" CHECK ("minutes" BETWEEN 1 AND 300 AND "starters" BETWEEN 1 AND 30 AND "max_substitutions" BETWEEN 0 AND 100)
);
CREATE UNIQUE INDEX "matches_organization_id_id_key" ON "matches"("organization_id", "id");
CREATE UNIQUE INDEX "matches_organization_id_request_id_key" ON "matches"("organization_id", "request_id");
CREATE INDEX "matches_organization_id_league_id_played_on_idx" ON "matches"("organization_id", "league_id", "played_on");

-- Quiénes fueron citados. Sacar a alguien no borra la fila: la marca con `removed_at`.
CREATE TABLE "match_players" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "match_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "starter" BOOLEAN NOT NULL,
    "manual_minutes" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMPTZ(6),

    CONSTRAINT "match_players_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "match_players_manual_minutes_check" CHECK ("manual_minutes" BETWEEN 0 AND 300)
);
CREATE UNIQUE INDEX "match_players_organization_id_match_id_person_id_key" ON "match_players"("organization_id", "match_id", "person_id");
CREATE INDEX "match_players_organization_id_person_id_idx" ON "match_players"("organization_id", "person_id");

CREATE TABLE "match_substitutions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "match_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "minute" INTEGER,
    "out_person_id" UUID NOT NULL,
    "in_person_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "removed_at" TIMESTAMPTZ(6),

    CONSTRAINT "match_substitutions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "match_substitutions_check" CHECK ("minute" BETWEEN 0 AND 300 AND "out_person_id" <> "in_person_id")
);
CREATE UNIQUE INDEX "match_substitutions_active_key" ON "match_substitutions"("match_id", "position") WHERE "removed_at" IS NULL;
CREATE INDEX "match_substitutions_organization_id_match_id_idx" ON "match_substitutions"("organization_id", "match_id");

ALTER TABLE "matches" ADD CONSTRAINT "matches_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "matches" ADD CONSTRAINT "matches_organization_id_league_id_fkey"
    FOREIGN KEY ("organization_id", "league_id") REFERENCES "leagues"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "match_players" ADD CONSTRAINT "match_players_organization_id_match_id_fkey"
    FOREIGN KEY ("organization_id", "match_id") REFERENCES "matches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "match_players" ADD CONSTRAINT "match_players_organization_id_person_id_fkey"
    FOREIGN KEY ("organization_id", "person_id") REFERENCES "people"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "match_substitutions" ADD CONSTRAINT "match_substitutions_organization_id_match_id_fkey"
    FOREIGN KEY ("organization_id", "match_id") REFERENCES "matches"("organization_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- Los del cambio tienen que estar citados en ese mismo partido.
ALTER TABLE "match_substitutions" ADD CONSTRAINT "match_substitutions_out_fkey"
    FOREIGN KEY ("organization_id", "match_id", "out_person_id") REFERENCES "match_players"("organization_id", "match_id", "person_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "match_substitutions" ADD CONSTRAINT "match_substitutions_in_fkey"
    FOREIGN KEY ("organization_id", "match_id", "in_person_id") REFERENCES "match_players"("organization_id", "match_id", "person_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Sin DELETE: un partido se anula y un jugador se saca, pero queda.
DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['matches', 'match_players', 'match_substitutions'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO "miclub_app" USING ("organization_id" = "app_current_organization_id"()) WITH CHECK ("organization_id" = "app_current_organization_id"())', t || '_tenant_isolation', t);
        EXECUTE format('CREATE POLICY %I ON %I FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true)', t || '_owner', t);
        EXECUTE format('GRANT SELECT, INSERT, UPDATE ON %I TO "miclub_app"', t);
    END LOOP;
END
$$;
