-- Las cuotas se emiten solas: encendido por defecto, el día que elija el club. No toca políticas RLS.
ALTER TABLE "collection_rules" ADD COLUMN "auto_issue_enabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "collection_rules" ADD COLUMN "auto_issue_day" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "collection_rules" ADD CONSTRAINT "collection_rules_auto_issue_day_check" CHECK ("auto_issue_day" BETWEEN 1 AND 28);

-- Un trabajo por club y por hora (hora de Argentina) desde el día elegido hasta fin de mes: así quien se suma después
-- también recibe su cuota, y si el proceso estuvo caído se pone al día con el mes en curso. Sin fila rige el día 1.
CREATE FUNCTION "app_enqueue_auto_issues"(p_now timestamptz DEFAULT now()) RETURNS void
    LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
    INSERT INTO jobs (organization_id, type, payload, dedupe_key)
    SELECT o.id, 'finance.auto-issue', '{}'::jsonb,
           'auto-issue:' || to_char(p_now AT TIME ZONE 'America/Argentina/Buenos_Aires', 'YYYY-MM-DD"T"HH24')
    FROM organizations o
    LEFT JOIN collection_rules r ON r.organization_id = o.id
    WHERE o.deleted_at IS NULL AND COALESCE(r.auto_issue_enabled, true)
      AND EXTRACT(DAY FROM p_now AT TIME ZONE 'America/Argentina/Buenos_Aires') >= COALESCE(r.auto_issue_day, 1)
    ON CONFLICT DO NOTHING
$$;

DO $$
DECLARE r text;
BEGIN
    REVOKE ALL ON FUNCTION "app_enqueue_auto_issues"(timestamptz) FROM PUBLIC;
    GRANT EXECUTE ON FUNCTION "app_enqueue_auto_issues"(timestamptz) TO "miclub_app";
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
            EXECUTE format('REVOKE ALL ON FUNCTION "app_enqueue_auto_issues"(timestamptz) FROM %I', r);
        END IF;
    END LOOP;
END
$$;
