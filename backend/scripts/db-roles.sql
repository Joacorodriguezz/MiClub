-- Roles de conexión de MiClub. Idempotente. Se corre DESPUÉS de las migraciones
-- (usa miclub_app y miclub_member, que crean ellas) con un usuario que pueda crear roles.
--
-- Variables psql (-v): runtime_password y auth_password. Las credenciales son del ambiente,
-- no del repo: en el compose son solo de desarrollo.
--
--   miclub_runtime  LOGIN, sin SUPERUSER ni BYPASSRLS, miembro de miclub_app (clubes) y de
--                   miclub_member (socios). Es la conexión de la API para el negocio.
--   miclub_auth     LOGIN, sin SUPERUSER ni BYPASSRLS. Solo ve el esquema `auth` (identidad).
\set ON_ERROR_STOP on

SELECT format('CREATE ROLE miclub_runtime LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD %L', :'runtime_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'miclub_runtime') \gexec
SELECT format('ALTER ROLE miclub_runtime PASSWORD %L', :'runtime_password') \gexec
GRANT miclub_app TO miclub_runtime;
GRANT miclub_member TO miclub_runtime;

SELECT format('CREATE ROLE miclub_auth LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD %L', :'auth_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'miclub_auth') \gexec
SELECT format('ALTER ROLE miclub_auth PASSWORD %L', :'auth_password') \gexec

GRANT USAGE ON SCHEMA auth TO miclub_auth;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA auth TO miclub_auth;
GRANT DELETE ON auth.session, auth.verification, auth."rateLimit", auth.attempt_counter TO miclub_auth;
GRANT EXECUTE ON FUNCTION auth.hit_attempt(text, integer, integer) TO miclub_auth;
GRANT DELETE ON auth."twoFactor" TO miclub_auth;
-- La auditoría de seguridad solo se agrega.
REVOKE UPDATE ON auth.security_event FROM miclub_auth;
GRANT DELETE ON auth.trusted_login, auth.account_turn TO miclub_auth;
GRANT EXECUTE ON FUNCTION auth.take_turn(text, integer, integer) TO miclub_auth;
ALTER ROLE miclub_auth SET search_path = auth;
