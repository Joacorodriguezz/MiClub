-- Rotación de APP_ENCRYPTION_KEY: qué clubes tienen credenciales de cobro guardadas. Solo devuelve ids; las credenciales
-- se leen y se escriben después con el aislamiento de cada club.
CREATE FUNCTION "app_organizations_with_credentials"() RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
    SELECT organization_id FROM payment_integrations WHERE access_token_enc <> '' OR refresh_token_enc IS NOT NULL
    UNION
    SELECT organization_id FROM payment_retired_accounts WHERE access_token_enc IS NOT NULL OR refresh_token_enc IS NOT NULL
$$;
REVOKE ALL ON FUNCTION "app_organizations_with_credentials"() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "app_organizations_with_credentials"() TO "miclub_app";
