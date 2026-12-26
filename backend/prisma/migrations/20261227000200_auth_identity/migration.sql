-- Identidad propia (Better Auth 1.7.32) en un esquema aparte: `auth`.
--
-- Por qué SQL a mano junto a las migraciones y no en schema.prisma:
-- * Better Auth se conecta con `pg` directo (rol `miclub_auth`, search_path = auth). Prisma
--   no conoce este esquema (sin multiSchema): `prisma migrate diff --from-migrations
--   --to-schema --exit-code` sigue dando "No difference detected", el chequeo de drift
--   no cambia, y `schema.prisma` no mezcla identidad con el dominio.
-- * Las tablas se generaron con `getMigrations(auth.options).compileMigrations()` de la
--   versión fijada. Una versión nueva de la librería que cambie su esquema se agrega como
--   migración nueva; esta no se edita.
-- * El rol de runtime de los clubes (`miclub_app`) no ve este esquema: no lee contraseñas
--   ni sesiones. Las tablas de identidad son de plataforma y no llevan `organization_id`
--   (excepción consciente a la regla 3: no tienen datos de socios ni de dinero).
--
-- Ids UUID nativos. Las FK `on delete cascade` son de la librería; el producto no borra
-- usuarios: los desactiva (`banned`), de acuerdo con la regla 6.

CREATE SCHEMA IF NOT EXISTS auth;
REVOKE ALL ON SCHEMA auth FROM PUBLIC;

create table auth."user" ("id" uuid default pg_catalog.gen_random_uuid() not null primary key, "name" text not null, "email" text not null unique, "emailVerified" boolean not null, "image" text, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz default CURRENT_TIMESTAMP not null, "role" text, "banned" boolean, "banReason" text, "banExpires" timestamptz);

create table auth."session" ("id" uuid default pg_catalog.gen_random_uuid() not null primary key, "expiresAt" timestamptz not null, "token" text not null unique, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz not null, "ipAddress" text, "userAgent" text, "userId" uuid not null references auth."user" ("id") on delete cascade, "impersonatedBy" text);

create table auth."account" ("id" uuid default pg_catalog.gen_random_uuid() not null primary key, "accountId" text not null, "providerId" text not null, "userId" uuid not null references auth."user" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" timestamptz, "refreshTokenExpiresAt" timestamptz, "scope" text, "password" text, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz not null);

create table auth."verification" ("id" uuid default pg_catalog.gen_random_uuid() not null primary key, "identifier" text not null, "value" text not null, "expiresAt" timestamptz not null, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz default CURRENT_TIMESTAMP not null);

create table auth."jwks" ("id" uuid default pg_catalog.gen_random_uuid() not null primary key, "publicKey" text not null, "privateKey" text not null, "createdAt" timestamptz not null, "expiresAt" timestamptz, "alg" text, "crv" text);

create table auth."rateLimit" ("id" uuid default pg_catalog.gen_random_uuid() not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null);

create index "session_userId_idx" on auth."session" ("userId");
create index "account_userId_idx" on auth."account" ("userId");
create index "verification_identifier_idx" on auth."verification" ("identifier");

-- Mails que la API "envía" con el transporte `outbox` (solo desarrollo y demo): quedan acá
-- con su link. Nunca hay un transporte `outbox` en producción: la API no arranca así.
-- `organization_id`, `invitation_id` y `created_by` (users.id) permiten mostrarle el link
-- solo a quien invitó. No son claves foráneas: viven en otro esquema y rol.
create table auth.email_outbox (
  id uuid default gen_random_uuid() primary key,
  kind text not null,
  to_email text not null,
  subject text not null,
  body text not null,
  link text not null,
  organization_id uuid,
  invitation_id uuid,
  created_by uuid,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);
create index email_outbox_invitation_idx on auth.email_outbox (invitation_id, created_at desc);

-- Contadores del límite de intentos por cuenta y por IP (en base: lo comparten todas las
-- réplicas de la API). La clave es un hash: no guarda mails ni tokens.
create table auth.attempt_counter (
  key text primary key,
  window_start timestamptz not null default now(),
  count integer not null
);

-- Cuenta un intento y dice si pasó el tope. Atómica: dos pedidos simultáneos no se pisan.
CREATE FUNCTION auth.hit_attempt(p_key text, p_window_seconds integer, p_max integer) RETURNS boolean
    LANGUAGE sql SET search_path = auth, pg_catalog AS $$
    WITH hit AS (
        INSERT INTO auth.attempt_counter AS c (key, window_start, count) VALUES (p_key, now(), 1)
        ON CONFLICT (key) DO UPDATE SET
            count = CASE WHEN c.window_start < now() - make_interval(secs => p_window_seconds) THEN 1 ELSE c.count + 1 END,
            window_start = CASE WHEN c.window_start < now() - make_interval(secs => p_window_seconds) THEN now() ELSE c.window_start END
        RETURNING c.count
    )
    SELECT count <= p_max FROM hit
$$;
REVOKE EXECUTE ON FUNCTION auth.hit_attempt(text, integer, integer) FROM PUBLIC;

-- Permisos del rol de identidad (`miclub_auth`), si ya existe. `scripts/db-roles.sql` los
-- repite al crear el rol después de las migraciones (CI, compose).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'miclub_auth') THEN
    GRANT USAGE ON SCHEMA auth TO miclub_auth;
    GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA auth TO miclub_auth;
    GRANT DELETE ON auth.session, auth.verification, auth."rateLimit", auth.attempt_counter TO miclub_auth;
    GRANT EXECUTE ON FUNCTION auth.hit_attempt(text, integer, integer) TO miclub_auth;
  END IF;
END
$$;
