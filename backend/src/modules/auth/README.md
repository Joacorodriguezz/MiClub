# Módulo: auth

Autenticación de administradores con el access token de Supabase Auth.

- `requireTenant` valida firma (ES256/RS256 contra el JWKS de `SUPABASE_URL`), emisor, audiencia, vencimiento y `role = authenticated`. No acepta HS256.
- El club llega en `X-Organization-Id`. Hace falta ser miembro activo. El header solo no alcanza.
- Las queries del request pasan por `req.withTenant`, que llama a `withTenant` con el cliente de `RUNTIME_DATABASE_URL`.
- Ese cliente tiene que ser un rol sin `SUPERUSER` ni `BYPASSRLS`. Si no lo es, `GET /session` responde 503.
- `GET /session` devuelve `{ organizationId, role }`. No devuelve email.

`requireUser` valida la misma identidad sin exigir club: alta de club y lista de clubes propios.

Ingreso, registro, recuperación y refresh los maneja el frontend con Supabase.
