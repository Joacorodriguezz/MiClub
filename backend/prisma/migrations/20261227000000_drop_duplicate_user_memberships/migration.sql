-- `app_user_memberships` duplicaba a `app_my_organizations` (misma consulta, sin el
-- color del club). La API usa una sola: `GET /me/organizations` → `app_my_organizations`.
-- No se edita la migración que la creó: se elimina acá.
DROP FUNCTION IF EXISTS "app_user_memberships"(uuid);
