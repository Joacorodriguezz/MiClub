# Spike: Better Auth en la API Express (descartable, no mergear)

Rama `spike/better-auth` sobre `origin/development`. Contexto: ADR 0002 (PR #31), paso 0.
Versión probada: **better-auth 1.7.32** (fijada exacta), MIT, ESM-only. Node 24.2.0 y 22.12.0. Postgres 16.16.

## Veredicto: sirve con cambios menores
- Carga con `tsc` + `node dist` y con `npm run dev` **sin cambiar `module`, sin import dinámico y sin pasar a ESM**: TypeScript deja `require("better-auth")` y Node (>=22.12) hace `require(esm)`. En 22.12 imprime un `ExperimentalWarning` (desaparece en versiones posteriores).
- `accessToken.ts` valida los tokens **sin modificar una línea**, solo con configuración (ver abajo).

## Qué hay en la rama
- `backend/src/modules/auth/betterAuth.ts` (config), `identity.ts` (armado + transporte que solo guarda el link), montaje en `app.ts` antes de `express.json()`, `server.ts`.
- `backend/prisma/migrations/20261226130000_auth_better_auth_identity/`: esquema `auth` con las tablas generadas por `getMigrations`.
- `backend/scripts/spike-checks.cjs` (+ salida real en `spike-results.txt`): pruebas HTTP/JWT/rate limit contra 3 instancias de la API.
- `backend/scripts/proto-member-rls.cjs`: prototipo del aislamiento del socio (RLS por club y por cuenta vinculada).

Reproducir: Postgres 16 con las migraciones, roles `miclub_runtime` y `miclub_auth` (LOGIN, sin BYPASSRLS), variables de `.env.example`, `npm run build` y `node scripts/spike-checks.cjs`.

## Resultados (ver `spike-results.txt`)
1. **Carga**: ok en tsc+node dist, `npm run dev` (ts-node-dev) y Node 22.12.0. Costo: ~0,5 s extra de arranque (`require` de better-auth); +20 paquetes de producción (todos MIT), 6,9 MB.
2. **Prisma**: sirven las dos. Con `prismaAdapter` + Prisma 7 + `@prisma/adapter-pg` (`{schema:'auth'}`) funciona (createUser, signIn, JWT), pero exige `multiSchema` y `@@schema` para los modelos de auth: o todo `schema.prisma` pasa a multiSchema, o se mantiene un segundo schema/cliente. **Recomendado: conexión `pg` directa** con `search_path=auth`: las tablas no están en `schema.prisma` y `prisma migrate diff --from-migrations --to-schema --exit-code` da **"No difference detected" (exit 0)** con el esquema `auth` aplicado. El rol de runtime recibe `permission denied for schema auth`. Los 51 tests de integración (RLS) y los 73 unitarios siguen verdes.
3. **UUID**: `advanced.database.generateId: 'uuid'` → columnas `uuid` nativas; `sub` del JWT = `user.id` (UUID) = `users.auth_user_id`.
4. **JWT/JWKS**: con `basePath:'/auth/v1'`, `jwksPath:'/.well-known/jwks.json'`, ES256, `issuer=${base}/auth/v1`, `audience:'authenticated'` y `definePayload → role:'authenticated'`, `accessToken.ts` acepta el válido y rechaza (401): vencido, otra clave (mismo kid y otro kid), audiencia incorrecta, emisor incorrecto, HS256 con el secret, `alg:none`. `/session` y `/session/organizaciones` responden 200 con membresía real, también en otra réplica. Solo queda el nombre de la variable (`SUPABASE_URL`) por renombrar.
5. **Alta cerrada**: `emailAndPassword.disableSignUp: true` existe en 1.7.32: `POST /sign-up/email` → 400 `EMAIL_PASSWORD_SIGN_UP_DISABLED`, también `auth.api.signUpEmail` desde el servidor. Crear desde el servidor: `auth.api.createUser` (plugin `admin`) funciona **sin sesión ni headers** (solo código del servidor) y `internalAdapter.createUser + linkAccount` también.
6. **Sesiones**: login ok; `sign-out` borra la sesión en base y el token deja de servir; `revoke-sessions` revoca todas; reset con transporte que solo guarda el link (`auth.email_outbox`): token de un solo uso, 2.º uso → `INVALID_TOKEN`, contraseña < 10 rechazada, sesiones anteriores revocadas (`revokeSessionsOnPasswordReset`), clave vieja 401 / nueva 200. `request-password-reset` responde igual (200, mismo cuerpo) exista o no el mail.
   - **Un JWT ya emitido NO se revoca**: tras `sign-out`, tras `revoke-sessions` y tras el reset, el JWT sigue dando 200 en `/session` hasta su `exp` (15 min). Hay que bajar `expirationTime` o validar la sesión en cada request.
   - **Rate limit**: con `storage:'database'` el contador se comparte entre réplicas (A,B,A,B,A → 401,401,401,**429**,**429**). Pero la clave es **IP + ruta, no cuenta**, y por defecto confía en `x-forwarded-for`: 8 intentos con XFF distintos → ningún 429. Con `ipAddressHeaders:['x-real-ip']` (cabecera que pone el proxy) el límite se aplica. No hay límite por cuenta incorporado.
   - **El token de reset aparece en nuestros logs**: `requestLogger` registra `req.path` y el link es `/auth/v1/reset-password/<token>`. Hay que redactar esa ruta. También queda en la clave de `auth."rateLimit"`.
   - El token de sesión se guarda en claro en `auth.session`; la contraseña con scrypt (`salt:hash`).
7. **Licencia/versión/audit**: MIT (20 paquetes nuevos, todos MIT); telemetría apagada por defecto; versión fijada `1.7.32`. `npm audit`: **8 avisos antes y 8 después, ninguno nuevo ni de better-auth** (prisma/@prisma/config, mysql2, effect, @sentry/*, glob, minimatch, ya presentes en `development`).

## Correcciones a lo que el ADR suponía
Ver la sección "Resultado de la prueba técnica" en `docs/architecture/adr/0002-autenticacion.md` (rama `docs/adr-auth`).

## No probado
Docker/Container Apps real, número de proxies delante de la API, mails reales, el plugin `organization`, cookies `HttpOnly` entre dominios, frontend, rotación de claves JWKS, carga/rendimiento, migración de los 5 archivos de test que firman JWT "como Supabase".
