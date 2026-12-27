-- Segundo factor (TOTP + códigos de recuperación) del plugin `twoFactor` de Better Auth 1.7.32, en el
-- esquema `auth` (ver la migración `auth_identity`). SQL generado con `getMigrations().compileMigrations()`.
-- `secret` y `backupCodes` se guardan CIFRADOS con el secreto de la identidad, nunca en claro.
ALTER TABLE auth."user" ADD COLUMN "twoFactorEnabled" boolean DEFAULT false;

CREATE TABLE auth."twoFactor" ("id" uuid default pg_catalog.gen_random_uuid() not null primary key, "secret" text not null, "backupCodes" text not null, "userId" uuid not null references auth."user" ("id") on delete cascade, "verified" boolean, "failedVerificationCount" integer, "lockedUntil" timestamptz);

CREATE INDEX "twoFactor_secret_idx" ON auth."twoFactor" ("secret");
CREATE INDEX "twoFactor_userId_idx" ON auth."twoFactor" ("userId");

-- DELETE: desactivar el segundo factor borra el secreto (no es un dato del club ni de dinero: no se conserva).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'miclub_auth') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON auth."twoFactor" TO miclub_auth;
  END IF;
END
$$;
