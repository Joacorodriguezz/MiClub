-- Fallas seguidas del código de la app (TOTP) por cuenta, con una espera que crece, y el último aviso enviado.
-- Reemplaza el bloqueo de la librería, que también frenaba los códigos de recuperación. Ver el README de auth.
CREATE TABLE auth.second_factor_guard (
    user_id      uuid        PRIMARY KEY,
    failures     integer     NOT NULL,
    locked_until timestamptz,
    last_failure timestamptz NOT NULL DEFAULT now(),
    notified_at  timestamptz
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'miclub_auth') THEN
    GRANT SELECT, INSERT, UPDATE ON auth.second_factor_guard TO miclub_auth;
  END IF;
END
$$;
