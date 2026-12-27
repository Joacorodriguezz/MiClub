-- Dos tablas del esquema `auth` (identidad, fuera de schema.prisma) para que el límite de intentos
-- funcione igual con varias réplicas de la API:
--
--  * auth.trusted_login: desde qué IP o dispositivo (cookie) ya ingresó BIEN una cuenta. Se guarda solo
--    el hash del mail, de la IP y del dispositivo. Lo escribe un ingreso correcto; sirve para que una
--    equivocación de contraseña de quien ya entró desde ahí no gaste el tope por IP (el wifi de la facultad)
--    y para que no la dejen afuera cuando alguien ataca su cuenta desde muchas IP.
--  * auth.account_turn: la cola de turnos (un intento cada tanto) de una cuenta o de una IP. Guarda una fila
--    por clave con la hora del próximo turno libre: el trabajo de reservar uno es atómico en la base, no
--    en la memoria de cada réplica.

CREATE TABLE auth.trusted_login (
    account_key text        NOT NULL,
    kind        text        NOT NULL CHECK (kind IN ('ip', 'device')),
    key_hash    text        NOT NULL,
    last_ok     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (account_key, kind, key_hash)
);
CREATE INDEX trusted_login_last_ok_idx ON auth.trusted_login (last_ok);

CREATE TABLE auth.account_turn (
    key     text        PRIMARY KEY,
    next_at timestamptz NOT NULL
);
CREATE INDEX account_turn_next_at_idx ON auth.account_turn (next_at);

-- Reserva el próximo turno de `p_key`: devuelve cuántos milisegundos hay que esperar, o -1 si la cola ya
-- está llena (esperaría más de `p_max_wait_ms`: en ese caso no reserva nada, así la cola no crece sin límite).
-- Atómica: el ON CONFLICT toma el lock de la fila, dos pedidos simultáneos reciben turnos distintos.
CREATE FUNCTION auth.take_turn(p_key text, p_spacing_ms integer, p_max_wait_ms integer) RETURNS integer
    LANGUAGE sql SET search_path = auth, pg_catalog AS $$
    WITH slot AS (
        INSERT INTO auth.account_turn AS q (key, next_at)
        VALUES (p_key, clock_timestamp() + make_interval(secs => p_spacing_ms / 1000.0))
        ON CONFLICT (key) DO UPDATE
            SET next_at = GREATEST(q.next_at, clock_timestamp()) + make_interval(secs => p_spacing_ms / 1000.0)
            WHERE GREATEST(q.next_at, clock_timestamp()) - clock_timestamp()
                  <= make_interval(secs => (p_max_wait_ms - p_spacing_ms) / 1000.0)
        RETURNING (extract(epoch FROM q.next_at - clock_timestamp()) * 1000)::integer AS wait_ms
    )
    SELECT COALESCE((SELECT wait_ms FROM slot), -1)
$$;
REVOKE EXECUTE ON FUNCTION auth.take_turn(text, integer, integer) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'miclub_auth') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON auth.trusted_login, auth.account_turn TO miclub_auth;
    GRANT EXECUTE ON FUNCTION auth.take_turn(text, integer, integer) TO miclub_auth;
  END IF;
END
$$;
