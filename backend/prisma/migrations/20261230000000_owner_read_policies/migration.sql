-- Lectura del dueño de las tablas sobre TODAS las tablas con FORCE ROW LEVEL SECURITY.
--
-- En Azure Database for PostgreSQL (y Cloud SQL) el dueño no es superusuario ni tiene BYPASSRLS:
-- con FORCE RLS y sin política, no ve ninguna fila. Lo que se rompe sin avisar:
--   * un backup lógico del dueño (`pg_dump --enable-row-security`) sale con tablas vacías;
--   * una migración de datos que lea esas tablas no encuentra nada y "termina bien";
--   * las consultas de verificación y soporte devuelven cero filas.
--
-- Menor privilegio: solo SELECT. Las tablas que las funciones SECURITY DEFINER escriben ya tienen
-- su política (ver `mvp`, punto 5); para el resto el dueño no necesita escribir. Una migración de
-- datos que tenga que escribir en una de estas tablas crea su política y la borra en la misma
-- migración (ver backend/README o el test `owner-role.integration.test.ts`).
--
-- No cambia nada para `miclub_app` ni `miclub_member`: la política es solo del rol que migra.
DO $$
DECLARE t record;
BEGIN
    FOR t IN
        SELECT c.relname
        FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND c.relforcerowsecurity
          AND NOT EXISTS (
              SELECT 1 FROM pg_policy p
              WHERE p.polrelid = c.oid AND p.polcmd IN ('r', '*')
                AND (SELECT r.oid FROM pg_roles r WHERE r.rolname = current_user) = ANY (p.polroles))
        ORDER BY c.relname
    LOOP
        EXECUTE format('CREATE POLICY %I ON %I FOR SELECT TO CURRENT_USER USING (true)', t.relname || '_owner_read', t.relname);
    END LOOP;
END
$$;
