-- Cuando el cambio lo hace alguien del equipo de MiClub (comando `auth:reset-2fa`), queda quién lo hizo y por qué.
-- Vacías en los cambios que hace la propia persona. El rol de identidad sigue sin poder modificar ni borrar (regla 6).
ALTER TABLE auth.security_event ADD COLUMN actor text, ADD COLUMN reason text;
