-- Cierra la escalada de privilegios: un ADMIN podía cambiarse el rol a OWNER.
--
-- `init_tenancy` dio `UPDATE ("role", ...)` sobre `organization_memberships` al
-- rol de runtime. La política RLS deja pasar el UPDATE de la fila propia (misma
-- organización), así que un ADMIN podía ascenderse. Ninguna ruta de la API cambia
-- roles, así que se quita el privilegio. No se edita la migración anterior: se
-- revoca acá.
--
-- Si más adelante hace falta cambiar roles, va por una función SECURITY DEFINER
-- que chequee que quien llama es OWNER, no por un GRANT directo.
--
-- Queda con UPDATE ("updated_at", "deleted_at"). Esas columnas siguen abiertas
-- y son un pendiente aparte (ver el PR).

REVOKE UPDATE ("role") ON "organization_memberships" FROM "miclub_app";
