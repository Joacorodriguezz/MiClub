# Módulo: auth

Identidad propia de MiClub, dentro de la API (Better Auth 1.7.32, fijada). Ver el
[ADR 0002](../../../../docs/architecture/adr/0002-autenticacion.md).

- `identity.ts` monta Better Auth en `/api/auth/*`: ingreso con email y contraseña, JWT de 5 minutos
  (ES256, JWKS propio), recuperación de contraseña. **El registro abierto está cerrado** (`disableSignUp`):
  una cuenta nace de una invitación del club o del seed. Las rutas `/admin` de la librería no se exponen.
- Las tablas de identidad viven en el esquema `auth` (migración `auth_identity`), con conexión propia del rol
  `miclub_auth`, que solo ve ese esquema. No están en `schema.prisma`.
- `accessToken.ts` valida firma (solo ES256, contra las claves locales), emisor, audiencia `miclub-api`, vencimiento
  y `sub` UUID. `alg: none` y HS256 se rechazan.
- `authenticate.ts` además comprueba que la **sesión siga viva** (`sid` del token): cerrar sesión o cambiar la
  contraseña corta el JWT al instante, sin esperar sus 5 minutos.
- `requireTenant`/`tenantGuard`: el club llega en `X-Organization-Id`; hace falta ser miembro activo. `requireUser`
  identifica sin exigir club. `requireMember` (rutas `/me/...`) exige un vínculo vigente con una persona del padrón.
- `clientIp.ts`: la IP para los límites sale de `req.ip` según `TRUST_PROXY`; un `X-Forwarded-For` falsificado no cambia el conteo.
- Límites de intentos en la base (`auth.hit_attempt`): por IP y por cuenta, exista o no el mail.
- Las queries del request pasan por `req.withTenant` (cliente de `RUNTIME_DATABASE_URL`, rol sin `SUPERUSER` ni `BYPASSRLS`).
- `GET /session` devuelve `{ organizationId, role }`. No devuelve email.
