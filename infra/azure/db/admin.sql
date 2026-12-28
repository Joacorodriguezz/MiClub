-- Se corre con el ADMIN del servidor contra la base `postgres`. En Azure ese admin NO es
-- superusuario: tiene CREATEROLE y CREATEDB. Idempotente.
--
-- Variable psql (-v): owner_password.
--
--   miclub_owner  dueño de la base y de las tablas; corre las migraciones y db-roles.sql.
--                 LOGIN y CREATEROLE, sin SUPERUSER ni BYPASSRLS.
\set ON_ERROR_STOP on

SELECT format('CREATE ROLE miclub_owner LOGIN CREATEROLE PASSWORD %L', :'owner_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'miclub_owner') \gexec
SELECT format('ALTER ROLE miclub_owner PASSWORD %L', :'owner_password') \gexec
-- Migraciones y roles usan una conexión por vez (los demás roles: limits.sql).
ALTER ROLE miclub_owner CONNECTION LIMIT 3;

-- PostgreSQL 16: para crear una base a nombre de otro rol hay que poder asumirlo.
GRANT miclub_owner TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;

SELECT 'CREATE DATABASE miclub OWNER miclub_owner'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'miclub') \gexec
ALTER DATABASE miclub SET timezone TO 'UTC';

\connect miclub

-- En PostgreSQL común el esquema `public` es del dueño de la base; en Azure puede ser de
-- azure_pg_admin, y entonces las migraciones no podrían crear tablas ni dar USAGE.
SELECT 'ALTER SCHEMA public OWNER TO miclub_owner'
FROM pg_namespace
WHERE nspname = 'public' AND nspowner::regrole::text NOT IN ('pg_database_owner', 'miclub_owner') \gexec

-- Corta el trabajo si el dueño quedó pudiendo saltear RLS.
SELECT 1 / (CASE WHEN rolsuper OR rolbypassrls THEN 0 ELSE 1 END) AS dueno_sin_privilegios
FROM pg_roles WHERE rolname = 'miclub_owner';
