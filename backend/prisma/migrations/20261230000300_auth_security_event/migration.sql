-- Auditoría de la cuenta (segundo factor): quién, cuándo y qué. No guarda códigos, secretos ni tokens.
-- Va en `auth` porque es de la persona, no de un club (`audit_logs` es por club). Solo se agrega:
-- el rol de identidad no puede modificar ni borrar (regla 6). Sin FK: la historia no depende de la cuenta.
CREATE TABLE auth.security_event (
    id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id    uuid        NOT NULL,
    event      text        NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX security_event_user_id_idx ON auth.security_event (user_id, created_at);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'miclub_auth') THEN
    GRANT SELECT, INSERT ON auth.security_event TO miclub_auth;
  END IF;
END
$$;
