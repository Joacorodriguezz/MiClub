# ADR 0002 — Autenticación y envío de mails en Azure

| | |
|---|---|
| **Estado** | **Propuesto** (no vigente hasta que el dueño lo pase a Aceptado) |
| **Fecha** | 2026-12-26 |
| **Reemplaza** | Supabase Auth (identidad, alta, recuperación de contraseña) |
| **Relacionado** | ADR 0001 (nube: todo a Azure; rama `docs/adr-nube`, pendiente de merge), [doc 05](../../05-arquitectura.md), [CLAUDE.md](../../../CLAUDE.md) |
| **Actualización** | 2026-12-26: se agregan "Resultado de la prueba técnica" y "Cuenta propia del socio" (al final). Donde difieren del texto de arriba, mandan esas secciones |
| **Base de código relevada** | `origin/feat/ui-redesign` (vigente) y `origin/development`, al 2026-12-26 |

## Contexto

El ADR 0001 descarta Supabase, Render y Vercel y deja la identidad para este ADR.
Plazo: la muestra universitaria de febrero de 2027. La demo corre en una suscripción
Azure for Students, cuyo tenant puede ser el de la universidad, **sin permisos de
administrador**. Los datos de la demo son inventados.

Flujo pedido: cada persona entra con **mail y contraseña** y el **owner del club le
asigna permisos** (tesorero, cobradores). Hoy ese flujo está a medias: el owner solo
puede sumar a alguien que **ya se registró solo** (`POST /members`), y el rol es
`OWNER | ADMIN`, sin permisos finos. Por la regla del dueño, `ADMIN` no se mapea a "tesorero".

## 1. Qué depende de Supabase hoy

Archivo y línea sobre `origin/feat/ui-redesign`. Donde `development` difiere, se dice.

### Frontend

| Archivo | Líneas | Dependencia |
|---|---|---|
| `frontend/package.json` | 15 | `@supabase/supabase-js` (en `development`: línea 17) |
| `frontend/src/features/auth/supabase.ts` | 1–35 | Cliente, `readSupabaseConfig`, `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` |
| `frontend/src/features/auth/AuthContext.tsx` | 1, 6, 11, 21–35, 45–54 | `SupabaseClient`, `onAuthStateChange`, evento `PASSWORD_RECOVERY` (29), token con `auth.getSession()` (50) que va como `Bearer` a la API |
| `frontend/src/pages/LoginPage.tsx` | 11, 41–63 | `signInWithPassword` (48), `signUp` con `emailRedirectTo` (55–58), `resetPasswordForEmail` (62), `updateUser({password})` en recuperación (44) |
| `frontend/src/layouts/OrganizationLayout/OrganizationLayout.tsx` | 97–98 | `supabase.auth.signOut()` |
| `frontend/src/vite-env.d.ts`, `frontend/.env.example` | 5–6 / 4–7 | Variables `VITE_SUPABASE_*` |
| `development` solo: `frontend/src/pages/LoginPage.tsx` | 2, 26–117, 224–256 | Mismo uso, sin `AuthContext` |
| `development` solo: `frontend/src/features/finance/AccountStatement.tsx` | 2, 10 | Recibe un `SupabaseClient` por prop |
| `development` solo: `frontend/src/shared/api/client.ts` | 29 | Comentario del token de Supabase |

### Backend

| Archivo | Líneas | Dependencia |
|---|---|---|
| `backend/src/modules/auth/accessToken.ts` | 1, 7–52, 38–45, 91 | JWKS remoto en `${SUPABASE_URL}/auth/v1/.well-known/jwks.json`, issuer `…/auth/v1`, audiencia y `role` = `authenticated`, `sub` UUID |
| `backend/src/modules/auth/requireTenant.ts` | 63 | `verifyAccessToken` en cada request con club |
| `backend/src/modules/auth/requireUser.ts` | 23–24 | `verifyIdentity` (exige claim `email`) |
| `backend/src/modules/auth/router.ts` | 8 | Comentario/parámetro `keys` (JWKS) |
| `backend/src/server.ts` | 60–76 | `SUPABASE_URL` obligatorio para habilitar auth (en `development`: línea 52) |
| `backend/src/modules/organizations/organizations.routes.ts` | 33, 45, 101–120 | `app_ensure_user` con `sub` y email del JWT; `POST /members` exige cuenta previa |
| `backend/prisma/schema.prisma` | 65–67 | `User.authUserId` = `auth.users.id` de Supabase (en `development`: 50) |
| Tests | ver abajo | Firman JWT "como Supabase" con `jose` |

Tests que fijan el contrato Supabase (issuer `…/auth/v1`, audiencia `authenticated`, `role`):
`backend/src/testing/helpers.ts:4–50`, `modules/auth/accessToken.test.ts` (1–77),
`modules/auth/session.test.ts` (2–72), `modules/auth/session.integration.test.ts` (3–54),
`modules/finance/ledger.integration.test.ts` (3–69).

### Base de datos (migraciones)

| Archivo | Líneas | Qué |
|---|---|---|
| `backend/prisma/migrations/20261104140000_auth_membership_lookup/migration.sql` | 30–40 | `REVOKE` a roles `anon`, `authenticated`, `service_role` (protegido con `IF EXISTS`: **inofensivo en Azure**) |
| `backend/prisma/migrations/20261224000000_mvp/migration.sql` | 424, 659–672 | Mismo patrón; advisor de Supabase |
| `backend/prisma/migrations/20261225000000_club_color/migration.sql` | 22 | Mismo patrón |
| `backend/prisma/migrations/20261226000000_auth_user_memberships/migration.sql` | 1, 29–36 | Solo `development`; comentario y mismo patrón |
| `…/20261224000000_mvp/migration.sql` | 561–566 | Ya contempla que fuera de Supabase el dueño **no** tiene `BYPASSRLS` y agrega políticas explícitas. Se prueba de nuevo en el ADR de base de datos |

**No hay FK a `auth.users`**, ni triggers sobre el esquema `auth`, ni políticas RLS con `auth.uid()`.
La identidad es solo un UUID en `users.auth_user_id`. Eso hace la migración mucho más barata.

### Storage, invitaciones y recuperación

- **Storage:** no se usa. `backend/src/infrastructure/storage/.gitkeep` está vacío y el importador
  recibe el archivo crudo (`imports.routes.ts:40`). Solo se nombra en documentación.
- **Invitaciones:** **no existen**. Solo `POST /members` (`organizations.routes.ts:101–120`),
  que falla con 404 si la persona no se registró antes.
- **Recuperación de contraseña:** 100 % delegada a Supabase (`LoginPage.tsx:44, 62`; evento en `AuthContext.tsx:29`).
  El backend no manda ningún mail (`backend/src/infrastructure/email/` está vacío).
- **Alta:** `signUp` abierto en el frontend (`LoginPage.tsx:55`); el usuario recién se crea en `users`
  al llamar a `GET /me/organizations` (`app_ensure_user`).

### Configuración y documentación

`backend/.env.example:22–27`, `infra/render.yaml:29–30`, `.gitignore:22–25`;
`infra/README.md` (12 menciones), `infra/environments.md` (14), `docs/architecture/01-cloud-checkpoint-01.md` (10),
`docs/05`, `docs/06`, `docs/10`, `docs/11-migracion-cloud.md`, `AI-DECISIONS.md` (35, histórico: no se reescribe),
`README.md`, `ONE-PAGER.md`, `CLAUDE.md` (1), READMEs de módulos.

## 2. Opciones

### A. Microsoft Entra External ID (tenant externo)

- Soporta usuario + contraseña, OTP por mail, recuperación de contraseña y MFA;
  núcleo gratis hasta 50.000 MAU. Fuentes:
  <https://learn.microsoft.com/en-us/entra/external-id/customers/overview-customers-ciam>,
  <https://learn.microsoft.com/en-us/entra/external-id/customers/faq-customers>.
- **Crear el tenant exige** una suscripción y al menos el rol **Tenant Creator** sobre ella, **o** un tenant de
  **prueba de 30 días** sin suscripción:
  <https://learn.microsoft.com/en-us/entra/external-id/customers/how-to-create-external-tenant-portal>.
  Con el requisito de "sin permisos de administrador" **no está confirmado** que una
  suscripción Azure for Students (en tenant universitario) pueda crear o vincular un tenant externo. Una respuesta
  de Microsoft Q&A indica que las suscripciones de estudiante suelen no tener acceso completo a Entra
  (<https://learn.microsoft.com/en-us/answers/a/1641494>; fuente comunitaria, no oficial). Además, el tenant externo se vincula
  a una suscripción de un tenant *workforce* (<https://learn.microsoft.com/en-us/entra/external-id/external-identities-pricing>).
- El trial de 30 días vence antes o durante la muestra si se crea tarde: riesgo directo.
- La recuperación de contraseña por mail la manda Microsoft (no hace falta servicio de mail propio), pero
  requiere rol Security Administrator para configurarla
  (<https://learn.microsoft.com/en-us/entra/external-id/customers/how-to-enable-password-reset-customers>).
- El front pasa a MSAL y a páginas de ingreso alojadas por Microsoft; el modo "BYO UX" está en **preview**
  (<https://learn.microsoft.com/en-us/entra/external-id/customers/faq-customers>).
- **No cubre el flujo pedido**: "el owner de *este club* asigna permisos" es un dato del dominio (por club,
  con RLS). Entra solo aporta identidad; invitaciones por club y permisos hay que construirlos igual, y crear
  cuentas desde el owner requeriría permisos de Graph de administrador del tenant, que no tendremos.
- Cuentas: el id (`sub`) y el emisor (`ciamlogin.com`) cambian el contrato del JWT; **claims exactos no verificados**.

### B. Better Auth sobre nuestro Postgres, dentro de la API Express — **recomendada**

Verificado en la documentación oficial (consultada 2026-12-26):

| Requisito | Resultado | Fuente |
|---|---|---|
| Express | Soportado: `toNodeHandler(auth)` montado en `/api/auth/*splat` (Express 5) o `/api/auth/*` (Express 4) **antes** de `express.json()` | <https://www.better-auth.com/docs/integrations/express> |
| **ESM** | La guía dice textual "CommonJS (cjs) isn't supported". **Nuestro backend es CommonJS** (`package.json: "type": "commonjs"`, `tsconfig: module commonjs`). **Riesgo real**, ver paso 0 | misma |
| Prisma | Adaptador `prismaAdapter(prisma, {provider:"postgresql"})`. La guía usa **Prisma 7** (`prisma@7`, `@prisma/adapter-pg@7`); **Prisma 8 no está soportado**; con Prisma ≤ 6 el adaptador de driver es opcional y la configuración existente sirve. Nosotros estamos en Prisma 6.19, **no en 7**: funciona, no hace falta migrar a 7 ahora. El CLI genera el schema pero **no aplica migraciones**: las hacemos con Prisma | <https://www.better-auth.com/docs/adapters/prisma> |
| JWT/JWKS | Plugin `jwt`: endpoint `/api/auth/jwks`, **EdDSA por defecto**, configurable (ES256, RSA, etc.), rotación opcional, verificable con `jose` (`createRemoteJWKSet`) | <https://www.better-auth.com/docs/plugins/jwt> |
| Sesiones | Cookie `session_token`, 7 días por defecto, `revokeSessions()`, `revokeSessionsOnPasswordReset` (**apagado por defecto**) | <https://www.better-auth.com/docs/concepts/session-management>, <https://www.better-auth.com/docs/authentication/email-password> |
| Token Bearer | Plugin `bearer`: header `set-auth-token`; la doc advierte usarlo con cuidado | <https://www.better-auth.com/docs/plugins/bearer> |
| Rate limit | Incluido; en producción 100 req / 10 s y **3 req / 10 s en `/sign-in/email`**; almacenamiento `memory` (default), `database` o custom atómico; detrás de proxy hay que configurar `ipAddressHeaders` / `trustedProxies` porque `X-Forwarded-For` se falsifica | <https://www.better-auth.com/docs/concepts/rate-limit> |
| Hash | scrypt nativo de Node, mínimo 8 / máximo 128 caracteres; `hash`/`verify` reemplazables | <https://www.better-auth.com/docs/authentication/email-password> |
| Enumeración | Con `requireEmailVerification` o `autoSignIn:false` el alta devuelve la misma 200 exista o no el mail; `requestPasswordReset` solo dispara el mail si existe y la doc pide **no hacer `await` del envío** (timing) | misma |
| Permisos por owner | Plugin `organization`: roles, `createRole` dinámico, `updateMemberRole`, invitaciones con `sendInvitationEmail` | <https://www.better-auth.com/docs/plugins/organization> |
| Alta por admin | Plugin `admin`: `createUser` con contraseña; **no** describe flujo de invitación | <https://www.better-auth.com/docs/plugins/admin> |

**No confirmé** (y quedan para el spike del paso 0): la versión exacta y la licencia vigentes; que
`disableSignUp` exista en la versión instalada (no apareció en las páginas leídas); que se pueda
generar ids UUID nativos; cuántos saltos de proxy tiene el ingress de Container Apps.

Efecto sobre nuestro dominio: **no se usa el plugin `organization`**. Duplicaría `organizations` y
`organization_memberships`, que ya tienen RLS, auditoría y funciones `SECURITY DEFINER`. Better Auth solo hace
identidad (`user`, `session`, `account`, `verification`); invitaciones y permisos van en tablas nuestras.

### C. Autenticación hecha a mano

Con `jose` y un hash (scrypt o argon2) es viable técnicamente, pero hay que construir y mantener: tokens de
reset de un solo uso y hasheados, expiración, revocación de sesiones, límite de intentos por cuenta y por IP,
respuestas sin enumeración y sin diferencia de tiempos, rotación de claves, verificación de mail, y todos sus
tests. Es el camino que más veces sale mal. Se descarta salvo que el spike de B falle.

### Comparación

| Criterio | A. Entra External ID | **B. Better Auth** | C. A mano |
|---|---|---|---|
| Seguridad | Alta (servicio gestionado, MFA, smart lockout) | Buena; depende de configurar bien y de una librería joven | Depende 100 % de nosotros |
| Suscripción Azure for Students sin admin | **No confirmado; riesgo alto** (rol Tenant Creator o trial 30 días) | **Sin requisitos**: corre en nuestra API y nuestro Postgres | Igual que B |
| Costo | 0 hasta 50.000 MAU (cita arriba) + trial/suscripción | 0 de licencia a verificar; mails aparte (sección 3) | 0 |
| Cambio de código | Frontend (MSAL) y backend (JWKS/claims) | Frontend (cliente propio) y backend (validar sesión); **ESM** | Backend y frontend completos |
| Flujo "owner asigna permisos" | Hay que construirlo igual | Hay que construirlo (en nuestras tablas); mails desde nuestra API | Igual |
| Datos de identidad | Fuera de nuestra base | En nuestra base (RLS, backups, portabilidad) | En nuestra base |
| Portabilidad a producción | Atada a Entra | Postgres + Node: corre en cualquier nube | Igual |

## Decisión (propuesta)

**Opción B: Better Auth embebido en la API Express, con sus tablas en nuestro Postgres.**
Condicionada al spike del paso 0 (ESM). Si el spike falla, el plan B es C acotado (scrypt de Node + `jose`)
reusando el diseño de tablas de este ADR; **no** Entra, porque no destraba el requisito de permisos por club
y su viabilidad con Azure for Students no está confirmada.

Decisiones concretas:

1. **Solo identidad en Better Auth.** `user.id` = `users.auth_user_id` (mismo UUID): `app_membership_role`,
   `app_ensure_user` y las políticas RLS siguen igual.
2. **Alta cerrada.** Sin registro público en la demo. Los owners se crean con un comando de operación;
   los demás miembros entran **solo por invitación** del owner. Se bloquea `/api/auth/sign-up/*` con un middleware
   propio antes del handler (no depender de una opción de la librería que no verifiqué).
3. **Invitación.** El owner carga mail + permisos → tabla `membership_invitations` (token hasheado, vence a los
   7 días, un solo uso, club, rol, permisos, quién invitó). La persona abre el link, elige su contraseña y queda
   con cuenta y membresía. Abrir el link prueba control del mail (`emailVerified = true`).
4. **Permisos por club.** Se agrega un catálogo de permisos en código y `organization_memberships.permissions`
   (o tabla hija) editable **solo por el owner**, con auditoría (regla 6). `OWNER` conserva todo; `ADMIN` no se
   interpreta como tesorero. El detalle del catálogo es un PR aparte.
5. **Sesión.** Token opaco de sesión validado en el servidor en cada request (`auth.api.getSession`), no JWT:
   se revoca al instante (reset de contraseña, baja de miembro). Se evita así correr JWKS propio. Transporte:
   - **Demo:** `bearer` desde el SPA (el front y la API están en dominios `azurestaticapps.net` y `azurecontainerapps.io`:
     cookies de terceros, poco confiables). Riesgo: token en `localStorage`, igual que hoy con Supabase.
   - **Producción:** cookie `HttpOnly`/`Secure`/`SameSite` con front y API bajo un mismo dominio propio, o API detrás del
     enlace de Static Web Apps (`/api` proxificado). Ese enlace con Container Apps **requiere el plan Standard** y no
     funciona en entornos de pull request
     (<https://learn.microsoft.com/en-us/azure/static-web-apps/apis-container-apps>); además deja a la app aceptando solo tráfico proxificado
     hasta cambiar su autenticación: **hay que revisar el webhook de Mercado Pago** antes de adoptarlo.
6. **Aislamiento de credenciales.** Better Auth se conecta con un rol propio (`miclub_auth`) que solo ve las tablas
   de identidad; el rol de runtime de tenants no ve contraseñas ni sesiones.
7. **Mails detrás de una interfaz** (sección 3).

### Qué queda igual

RLS por `club_id`, `app_membership_role`, `withTenant`, el ledger y todas las reglas de [CLAUDE.md](../../../CLAUDE.md).
Las tablas de identidad son de plataforma, como `users`, y **no llevan `club_id`**: es una excepción consciente a la regla 3,
sin datos de socios ni de dinero.

## 3. Envío de mails (invitación y recuperación)

Hechos verificados:

- **Azure Communication Services Email** existe y tiene SDK de Node y SMTP
  (<https://learn.microsoft.com/en-us/azure/communication-services/concepts/email/email-overview>).
  Requiere crear un recurso *Email Communication* aparte y un dominio.
- **Límites** (<https://learn.microsoft.com/en-us/azure/communication-services/concepts/service-limits>):
  dominio administrado por Azure (`*.azurecomm.net`): **5 mails/min y 10 mails/hora por suscripción, sin posibilidad de
  aumento**. Dominio propio verificado (SPF/DKIM): 30/min y 100/hora, con aumento posible.
- **Retiro anunciado:** Microsoft retira ACS Email el **30 de septiembre de 2028**; hoy todavía permite crear
  recursos, "sujeto a cambio en cualquier momento", y recomienda no iniciar soluciones nuevas. Alternativas que cita:
  Microsoft 365 High Volume Email, Exchange Online (licencia M365) y terceros (Infobip, Telesign, Blip)
  (<https://learn.microsoft.com/en-us/azure/communication-services/acs-retirement-and-breaking-changes-guide>).
- **Precio:** **no verificado** (la página de precios no respondió). Verificar en la calculadora oficial; el volumen
  de la demo es de decenas de mails.
- No verificado: que la suscripción Azure for Students permita crear el recurso de Email.

**Decisión:** crear `backend/src/infrastructure/email/` con una interfaz `Mailer` y tres transportes
elegidos por `MAIL_TRANSPORT`: `outbox`, `acs`, `smtp`. La demo usa **`outbox`**; ACS queda como transporte opcional para
la demo (su retiro en 2028 no afecta febrero de 2027) y **no es la opción para producción**: ahí se elige un
proveedor SMTP/API con dominio propio, decisión que se toma en el ADR de producción.

### Operar la demo sin mail real (`outbox`)

- El mail no sale: se guarda en `email_outbox` (destinatario, asunto, link, vencimiento) y el log muestra el link.
- **Invitación:** el owner ve el link en pantalla ("Copiar link") y se lo manda por WhatsApp.
- **Recuperación:** un operador corre `npm run auth:reset-link -- <mail>` (vía `az containerapp exec`) y entrega el link;
  en la muestra se puede hacer en vivo.
- Los links siguen siendo de un solo uso y vencen. El token se guarda hasheado; el link claro solo existe en el `outbox`.
- Guarda de producción: si `NODE_ENV=production` y `MAIL_TRANSPORT=outbox`, **la API no arranca** (mismo patrón que
  `validateProductionEnv` en `backend/src/config/cors.ts`). Un `outbox` con links de reset es una puerta de entrada
  a cualquier cuenta: solo existe con datos inventados.

## Plan de implementación (pasos chicos)

Cada paso es un PR a `development`, con Conventional Commits `feat(auth):` / `chore(auth):`. Se hace **después** de que
`feat/ui-redesign` y `development` estén integradas, para no tocar el mismo código dos veces.

0. **Spike de compatibilidad (medio día, no se mergea).** Levantar Better Auth en el backend CommonJS: probar
   `await import('better-auth')` (ojo: con `module: commonjs` TypeScript puede convertir `import()` en `require`),
   `require(esm)` en la versión de Node del `Dockerfile`, y como último recurso pasar el backend a ESM.
   Verificar también `disableSignUp`, ids UUID y la versión/licencia. **Criterio:** si en un día no corre, se activa el plan B (opción C).
1. **Interfaz `Mailer`.** `backend/src/infrastructure/email/{mailer.ts,outbox.ts,acs.ts,smtp.ts}`, migración `email_outbox`,
   guarda de producción en `backend/src/config/cors.ts` y `server.ts`. Tests unitarios.
2. **Tablas de identidad y rol.** Migración nueva: `auth_user`, `auth_session`, `auth_account`, `auth_verification`,
   `auth_rate_limit` (con `@@map` en `backend/prisma/schema.prisma`), rol `miclub_auth` con permisos mínimos, `REVOKE` al rol
   de runtime. Los `REVOKE` a `anon/authenticated/service_role` de migraciones viejas **no se tocan** (son condicionales).
3. **Better Auth en la API.** `backend/src/modules/auth/betterAuth.ts` (config: email+contraseña, mínimo 10, `revokeSessionsOnPasswordReset: true`,
   rate limit `storage: database`, `ipAddressHeaders`/`trustedProxies` según el ingress, sesión 12 h con renovación,
   `bearer`), montaje en `backend/src/app.ts` **antes** de `express.json()` (hoy en `app.ts:90–93`) y del `rateLimit` de `/api/v1`,
   CORS con `credentials` y los orígenes del front, bloqueo de `/sign-up/*`.
4. **Validación de sesión en el backend.** Reemplazar `accessToken.ts` (JWKS) por `session.ts` con `getSession`; adaptar
   `requireTenant.ts:63`, `requireUser.ts:23` y `server.ts:60–76` (variables `AUTH_BASE_URL`, `AUTH_SECRET`, sin `SUPABASE_URL`).
   Mantener la salida `{authUserId, email}` para no tocar `app_membership_role` ni el resto. Reescribir `testing/helpers.ts` para
   crear sesiones reales en vez de firmar JWT, y los 5 tests listados arriba.
5. **Frontend: cliente de auth.** Reemplazar `frontend/src/features/auth/supabase.ts` y `AuthContext.tsx` por el cliente de
   Better Auth (`signIn.email`, `signOut`, token en cada llamada de `useApi`), `LoginPage.tsx` (sin "Crear cuenta"),
   `OrganizationLayout.tsx:98`, `vite-env.d.ts`, `.env.example`; quitar `@supabase/supabase-js` de `package.json`.
6. **Recuperación de contraseña.** Pantallas "Olvidé mi contraseña" y "Elegir contraseña nueva" (reemplazan el evento `PASSWORD_RECOVERY`),
   `sendResetPassword` por `Mailer` **sin `await`**, respuesta idéntica exista o no la cuenta.
7. **Invitaciones.** Migración `membership_invitations`; rutas `POST/GET/DELETE /members/invitations` (solo OWNER, auditadas),
   `GET/POST /invitations/:token/accept`; reemplaza el uso de `POST /members` y `app_add_member`. UI en `SettingsPage.tsx` y página de aceptación.
8. **Permisos por club.** Catálogo y asignación por el owner (PR aparte, con su propio mini-ADR si crece). Se respeta que `ADMIN` ≠ tesorero.
9. **Comando de operación.** `auth:create-owner` y `auth:reset-link` (para la demo con `outbox`).
10. **Infra y documentación.** Variables en el entorno de Container Apps (`AUTH_SECRET` en secreto), `infra/` sin Supabase, actualizar
    `infra/README.md`, `infra/environments.md`, checkpoint 01, doc 05/06 y `AI-DECISIONS.md` (nueva entrada; las 35 anteriores quedan como histórico).
11. **Corte.** Verificar login, reset e invitación en Azure y recién entonces apagar Supabase (mismo criterio que el ADR 0001).

## Migración de usuarios de prueba

Los datos de la demo son inventados y los usuarios de prueba se crearon por el `signUp` abierto del front; no hay un
script de seed de cuentas (`backend/src/testing/seed-demo.ts` no toca auth). Por eso:

- **No se migran hashes** (Supabase usa bcrypt, Better Auth usa scrypt) y **no se migran contraseñas**.
- Un script `seed:demo` extendido crea, por cada persona de prueba, la cuenta con `auth.api` y una contraseña de demo en variable de entorno,
  con el mismo UUID que ya figura en `users.auth_user_id` si se quiere conservar membresías; si no, se recrean owner + miembros por invitación.
- Los usuarios de prueba **no** se copian a producción (consistente con el ADR 0001: la demo es descartable).
- Para producción no hay usuarios que migrar. Si en el futuro hubiera, se mantiene el UUID y se pide reset de contraseña a todos.

## Tests de seguridad requeridos

Se agregan al paso que corresponda y corren en CI (`vitest`, más integración contra Postgres real).

| Área | Casos |
|---|---|
| **Rate limit** | `/sign-in/email` devuelve 429 al superar el límite por IP **y por cuenta**; `request-password-reset` e invitación limitados; contadores en base (dos réplicas comparten el límite); una IP falsificada en `X-Forwarded-For` no evade el límite; `/api/v1` conserva su límite global |
| **Sesiones** | Token inexistente, vencido o de otro usuario → 401; revocada tras reset → 401 en el próximo request; `signOut` invalida en servidor; baja de membresía corta el acceso al club; usuario con sesión válida sin membresía → 403 (el aislamiento por club de `requireTenant` sigue verde) |
| **Reset** | Token de un solo uso; vence; segundo uso falla; token de un usuario no sirve para otro; todas las sesiones se revocan; el token no aparece en logs ni en `Sentry` (revisar `requestLog.ts` y `observability/sentry.ts`) |
| **Enumeración** | Alta cerrada (un `POST /sign-up/email` directo devuelve 4xx idéntico para mail nuevo y existente); `request-password-reset` y login responden **igual cuerpo y mismo código** para cuenta existente e inexistente; diferencia de tiempos medida entre ambos casos por debajo de un umbral; aceptar invitación con token inválido/vencido/usado da un mensaje genérico |
| **Invitaciones** | Solo OWNER crea y revoca; el mail del que acepta coincide con el invitado; permisos no pueden superar los del owner; reinvitar a un miembro activo no lo degrada (comportamiento actual de `app_add_member`) |
| **Configuración** | La API no arranca en producción con `MAIL_TRANSPORT=outbox`, sin `AUTH_SECRET` o con secretos por defecto; CORS rechaza orígenes no listados; ningún mail ni hash sale en respuestas |
| **Contraseñas** | Mínimo 10, máximo 128, rechazo de contraseñas triviales conocidas (lista corta); hash scrypt con parámetros por defecto o superiores |

## Riesgos y supuestos

| # | Riesgo | Estado | Cómo se verifica |
|---|---|---|---|
| R1 | Backend CommonJS vs. paquete ESM-only | **Cerrado**: `require(esm)` en Node ≥ 22.12 funciona sin cambios | Spike (ver "Resultado de la prueba técnica") |
| R2 | Librería joven y de mantenimiento externo: vulnerabilidades o cambios incompatibles | Aceptado para demo; revisar para producción | Fijar versión, revisar avisos de seguridad antes de cada release |
| R3 | Entra External ID podría servir para producción, pero no se confirmó con Azure for Students | **No verificado** | Intentar crear el tenant con la suscripción real; resultado se anota acá |
| R4 | ACS Email se retira el 2028-09-30 | Confirmado (fuente oficial arriba) | La interfaz `Mailer` permite cambiar de proveedor sin tocar el flujo |
| R5 | Token en `localStorage` en la demo (bearer) | Aceptado solo con datos inventados | Cookies `HttpOnly` antes de producción; CSP estricta en el front |
| R6 | Enlace SWA → Container Apps (Standard) interfiere con webhooks de Mercado Pago | **No verificado** | Probar `POST /api/v1/webhooks/*` a través del proxy antes de adoptarlo |
| R7 | Cantidad de proxies delante de la API (Container Apps) para rate limit por IP | **No verificado** | Test de integración con `X-Forwarded-For` falsificado en el ambiente real |
| R8 | Precio de ACS Email y disponibilidad en Azure for Students | **No verificado** | Calculadora oficial y alta del recurso |

## Preguntas para el dueño

1. ¿Aprobás la opción B (Better Auth, alta por invitación) o preferís intentar Entra External ID? Si es Entra, ¿hay alguien con rol *Tenant Creator* en el tenant de la universidad?
2. ¿Los owners de clubes de la muestra los creamos nosotros (comando de operación) o querés registro abierto con verificación de mail?
3. ¿Aceptás operar la demo con `outbox` (links copiados a mano) en vez de mail real?
4. ¿Hay presupuesto para el plan Standard de Static Web Apps, para tener cookies del mismo origen?
5. ¿Qué lista de permisos necesita un tesorero y un cobrador? (define el paso 8)

## Resultado de la prueba técnica (spike, 2026-12-26)

Rama `spike/better-auth` (sin PR), sobre `origin/development`, con **better-auth 1.7.32** (MIT, ESM-only), Node 24.2.0 y 22.12.0, Postgres 16.16 propio. Código, salida real y cómo repetirlo: `SPIKE-BETTER-AUTH.md` y `backend/scripts/spike-results.txt` en esa rama.

**Veredicto: la opción B sirve, con los cambios de esta sección.** El paso 0 queda **cumplido** y el riesgo R1 **cerrado**.

### Lo que el ADR suponía mal, corregido

| El ADR decía | Lo comprobado | Cambio al plan |
|---|---|---|
| "Nosotros estamos en Prisma 6.19, no en 7" (opción B, fila Prisma) | `development` usa **Prisma 7.10.1** con `@prisma/adapter-pg` (`prismaClient.ts`). | Corregido. Ambas formas funcionan (ver siguiente fila). |
| Tablas `auth_user`… con `@@map` en `schema.prisma` (paso 2) | Better Auth funciona con `prismaAdapter` (Prisma 7 + adapter-pg `{schema:'auth'}`), pero exige `multiSchema` y `@@schema("auth")`. Con conexión **`pg` directa** (`search_path=auth`) las tablas **no entran** en `schema.prisma`: `prisma migrate diff --from-migrations --to-schema --exit-code` da *No difference detected* con el esquema `auth` aplicado, y el rol de runtime recibe `permission denied for schema auth`. | **Conexión `pg` directa, esquema `auth`, migración SQL escrita a mano** (generada con `getMigrations(...).compileMigrations()`). Son **6 tablas**, no 5: `user`, `session`, `account`, `verification`, `jwks`, `rateLimit`, con columnas camelCase y FK `on delete cascade`. Sin `schema.prisma`, sin `@@map`. |
| "Backend CommonJS vs. paquete ESM-only: riesgo real, bloqueante" (R1) | **No bloquea.** `tsc` con `module: commonjs` deja `require("better-auth")` y Node ≥ 22.12 hace `require(esm)`. Funciona con `tsc` + `node dist/server.js`, con `npm run dev` (ts-node-dev) y con Node 22.12.0. En 22.12 imprime un `ExperimentalWarning` (se va en versiones posteriores). Costo: ~0,5 s de arranque, +20 paquetes de producción (todos MIT), 6,9 MB. | **No** hace falta `import()` dinámico, `module: nodenext` ni pasar a ESM. Mantener `engines.node >= 22.12` y verificar la versión del `Dockerfile` (no lo había en `development`). |
| "`disableSignUp` no verificado; bloquear `/sign-up/*` con middleware propio" (decisión 2) | `emailAndPassword.disableSignUp: true` **existe**: `POST /sign-up/email` → 400 `EMAIL_PASSWORD_SIGN_UP_DISABLED`, también al llamar `auth.api.signUpEmail` desde el servidor. Crear usuarios desde el servidor sí se puede: `auth.api.createUser` (plugin `admin`) **sin sesión ni headers**, y `internalAdapter.createUser` + `linkAccount`. | Usar la opción de la librería, sin middleware propio. Los comandos `auth:create-owner` y el seed usan `createUser`. Mantener un test de que el alta pública responde 400. |
| UUID "no verificado" (decisión 1) | `advanced.database.generateId: 'uuid'` crea columnas `uuid` nativas; el `sub` del JWT es el UUID del usuario. | `user.id` = `users.auth_user_id` sin cambios, como se proponía. |
| "Token opaco, no JWT: se evita correr JWKS propio" (decisión 5) | El plugin `jwt` (ES256, `jwksPath`, `issuer`, `audience`, `definePayload`) deja que **`accessToken.ts` valide los tokens sin tocar una línea**: con `basePath:'/auth/v1'`, `jwksPath:'/.well-known/jwks.json'`, `issuer=${AUTH_BASE_URL}/auth/v1`, `audience:'authenticated'` y `role:'authenticated'` en el payload. Probado: válido → aceptado; **vencido, firmado con otra clave (mismo y otro `kid`), audiencia incorrecta, emisor incorrecto, HS256 con el secret y `alg:none` → 401**. `/session` y `/session/organizaciones` responden 200 con la membresía real, también desde otra réplica. | Se puede **reusar `accessToken.ts`, `requireTenant` y los tests** cambiando solo configuración (la variable `SUPABASE_URL` pasa a llamarse `AUTH_ISSUER_URL`). Ver "Revocación" abajo antes de decidir. |
| "Contadores en base; una IP falsificada en `X-Forwarded-For` no evade el límite" (tests de seguridad) | Con `rateLimit.storage:'database'` el contador **se comparte entre réplicas** (A,B,A,B,A → 401,401,401,**429**,**429**). Pero por defecto la librería confía en `x-forwarded-for`: **8 intentos con una IP falsificada distinta cada vez → ningún 429**. Con `advanced.ipAddress.ipAddressHeaders: ['x-real-ip']` (cabecera que pone solo el proxy) sí se aplica. Además la clave es **IP + ruta**: no existe límite por cuenta. | Paso 3: configurar `ipAddressHeaders` con la cabecera del ingress (R7 sigue abierto: hay que verificarla en Container Apps) y **agregar un límite propio por cuenta** (por mail) en `/sign-in/email` y `/request-password-reset`. El test "IP falsificada" del ADR es obligatorio. |
| "El token de reset no aparece en logs" (tests de seguridad) | **Aparece**: `requestLogger` registra `req.path` y el link es `/auth/v1/reset-password/<token>`. También queda en la clave de `auth."rateLimit"`. | Paso nuevo: redactar `/auth/v1/reset-password/*` en `requestLog.ts` y en Sentry; usar `rateLimit` con ruta sin token (o limpiar esa tabla). |
| "Se revoca al instante (reset de contraseña, baja de miembro)" | Con JWT **no**. Tras `sign-out`, `revoke-sessions` y reset de contraseña, la sesión se borra en base (el token de sesión y `/token` dejan de servir), **pero un JWT ya emitido sigue dando 200 en `/session` hasta su `exp` (15 min)**. La baja de un miembro sí corta de inmediato porque `requireTenant` consulta la membresía en cada request. | Ver "Revocación". |

### Revocación (decisión que queda para el dueño)

- **A (recomendada para la demo):** JWT de **5 minutos** + `accessToken.ts` sin cambios + membresía consultada en cada request. Ventana de revocación ≤ 5 min; cero código nuevo. El front renueva con `/token` usando el token de sesión.
- **B (producción):** validar la sesión contra la base en cada request (`auth.api.getSession`), con `sid` en el JWT o sin JWT. Revocación inmediata a costa de una consulta por request y de reescribir `accessToken.ts` y 5 tests.

### Otras comprobaciones

- **Reset de contraseña con transporte que solo guarda el link** (`auth.email_outbox`): link de un solo uso (2.º uso → `INVALID_TOKEN`), contraseña < 10 caracteres rechazada, sesiones anteriores revocadas con `revokeSessionsOnPasswordReset: true`, clave vieja 401 y nueva 200. `request-password-reset` devuelve el mismo 200 y cuerpo exista o no el mail. La diferencia de **tiempos** no se midió con rigor (muestras de 1–2 requests: no concluyente).
- **Almacenamiento:** la contraseña se guarda con scrypt (`salt:hash`); el token de sesión se guarda **en claro** en `auth.session` (el cliente recibe `token.firma`). Aceptable en la demo; si se filtra la base, las sesiones vivas se pueden usar.
- **Rol aislado:** el rol `miclub_auth` (solo esquema `auth`) funcionó; `miclub_runtime` no ve `auth`. Las FK `on delete cascade` de `auth` chocan con la regla 6 ("nada se borra"): los usuarios se desactivan (`banned`), no se borran; el rol de identidad necesita `DELETE` solo sobre `session`, `verification` y `rateLimit`.
- **Licencia y avisos:** MIT; versión fijada exacta (`1.7.32`); telemetría apagada por defecto (declararlo igual: `telemetry.enabled:false`). `npm audit`: **8 avisos antes y 8 después, ninguno nuevo ni de better-auth** (prisma/`@prisma/config`, `mysql2`, `effect`, `@sentry/*`, `glob`, `minimatch`, ya presentes en `development`).
- **Base local sin Docker (se probó antes del cambio de decisión):** `embedded-postgres@16.16.0-beta.19` funciona en Windows: Postgres 16.16 real, datos persistentes (sobrevivió a un kill forzado y recuperó), migraciones aplicadas y el rol `miclub_runtime` sin `BYPASSRLS` con los 51 tests de integración de RLS en verde. Se descartó porque el dueño decidió Docker.
- **Local con Docker Compose + seed:** el login completo corrió sin ningún servicio externo (Postgres + API; mails al `outbox`). Las cuentas locales se crean con `auth.api.createUser` desde el seed, usando el mismo UUID en `users.auth_user_id`. El `docker-compose.yml` en sí **no se probó**.
- **No probado:** Container Apps y el número real de proxies, mails reales, cookies `HttpOnly` entre dominios, frontend, rotación de claves JWKS, rendimiento bajo carga, plugin `organization` (descartado por diseño), reescritura de los 5 archivos de test que firman JWT "como Supabase".

## Cuenta propia del socio (decisión del dueño, 2026-12-26)

Hasta acá el ADR cubría solo a quienes administran el club. **El socio también entra con su propia cuenta** (mail y contraseña). El link de pago sigue existiendo como atajo, pero deja de ser la única entrada del socio.

### Modelo

- **Una identidad, varios roles.** Una persona tiene **una** cuenta en `auth.user` (mail único). Esa cuenta puede ser a la vez **administrativa** (`organization_memberships`, con permisos) y **socio** (vínculos a personas del padrón), en uno o varios clubes. No se crean dos cuentas por persona.
- **Vínculo usuario ↔ persona.** Tabla nueva `person_user_links(id, organization_id, person_id, user_id → users.id, relation TITULAR|FAMILIAR|TUTOR, invitation_id, created_by, created_at, revoked_at, revoked_by)`. Clave foránea compuesta `(organization_id, person_id)` (patrón del repo), único `(person_id, user_id)` entre vínculos vigentes, baja lógica y auditoría (regla 6). Un padre con dos hijos: un usuario con vínculos a su propia persona o a las tres; alguien socio de dos clubes: dos vínculos del mismo `user_id` en clubes distintos.
- **Qué ve el socio.** Las **cuentas corrientes** (`accounts`) de las personas a las que está vinculado, y las personas de esas cuentas: es lo que el glosario llama grupo familiar. Estado, cargos, pagos, comprobantes y, para pagar, el link de su cuenta. **Solo lectura** sobre el ledger; lo único que puede iniciar es una intención de pago de su cuenta (por una función, no por escritura directa). Los datos personales de los demás miembros del grupo (DNI, fecha de nacimiento) se exponen por una vista que los omite salvo al titular: lista exacta pendiente del owner.
- **Menores y personas sin mail:** no tienen login propio en el MVP; los ve el adulto vinculado.
- **El alcance se elige por request, nunca se suma.** `X-Organization-Id` más rutas separadas: `/api/v1/...` (administración, `requireTenant`, exige membresía) y `/api/v1/me/...` (socio, exige vínculo). Un mismo usuario que es dueño en el club A y socio en el B usa cada ruta con el club que corresponde; en un mismo club, entrar como socio no concede nada de administración. Los vínculos **no** van en el JWT (cambian): se resuelven en la base en cada request, así que revocar un vínculo corta el acceso de inmediato aunque el JWT siga vigente.

### Aislamiento en la base (RLS por club **y** por cuenta)

El filtro por `club_id` no alcanza: dentro de un club, un socio no debe ver la cuenta del vecino. Se agregan tres capas, todas en Postgres:

1. **Rol separado `miclub_member`** (`NOBYPASSRLS`, solo `SELECT`, sin privilegios de escritura), distinto de `miclub_app`. Un descuido en una ruta de socio no puede escribir en el ledger porque el rol no tiene el privilegio.
2. **Dos variables por transacción**: `app.organization_id` (ya existe) y `app.user_id` (`users.id`), fijadas con `set_config(..., true)` desde `withMember(orgId, userId, fn)`, que hace `SET LOCAL ROLE miclub_member`.
3. **Políticas `FOR SELECT TO miclub_member`** sobre `accounts`, `people`, `charges`, `payments`, `payment_allocations`, `charge_adjustments`, `payment_reversals`: `organization_id = app_current_organization_id() AND account_id IN (SELECT app_member_account_ids())`. `app_member_account_ids()` es `SECURITY DEFINER`, `STABLE`, con `search_path` fijo, y devuelve las cuentas de las personas con vínculo vigente del usuario **en el club actual**. `person_user_links`: el socio solo ve las filas con su `user_id`; `person_invitations` no es legible por el socio. `FORCE ROW LEVEL SECURITY` en todas. **Sin `app.user_id` o sin `app.organization_id` no devuelve filas** (falla cerrado).

**Prototipo ejecutado** (`backend/scripts/proto-member-rls.cjs`, en la rama del spike, esquema `proto` en una transacción con `ROLLBACK`): padre con dos hijos en la misma cuenta ve 1 cuenta / 3 personas / 1 cargo y nada de las demás; el mismo usuario en un club donde no tiene vínculo ve 0; socio de dos clubes ve en cada uno solo lo suyo; sin `app.user_id` o sin `app.organization_id`, 0 filas; usuario sin vínculos, 0; `INSERT` en vínculos y `UPDATE` en cargos → `permission denied`; `person_invitations` ilegible para el socio; el mismo usuario como administrativo en el club A ve las 2 cuentas del club y como socio 1, sin ver el club B. Hallazgo del prototipo: **las funciones `SECURITY DEFINER` son ejecutables por `PUBLIC` por defecto**; hay que hacer `REVOKE EXECUTE ... FROM PUBLIC` (sin eso, el rol de socio podía llamar `accept_invitation`).

### Cómo se crea el vínculo: solo por invitación del club

- **Nunca** se vincula por saber un DNI o un mail. No existe ningún endpoint que reciba un DNI o un mail y devuelva una persona o cree un vínculo.
- Un administrativo con el permiso `socios.invitar` crea una invitación **para una persona concreta del padrón** y un mail destino: `person_invitations(id, organization_id, person_id, invited_email, token_hash, expires_at, used_at, created_by)`. Token de 256 bits aleatorios, guardado como `sha256`, vence a los 7 días, **un solo uso**.
- Para aceptar, la persona abre el link, inicia sesión o define su contraseña (abrir el link prueba control del mail) y la API llama a `accept_member_invitation(token, user_id, email_verificado)`. La función es `SECURITY DEFINER` y **solo la puede ejecutar el rol de la API de identidad**; crea el vínculo únicamente si el token existe, no se usó, no venció y el **mail verificado de la cuenta coincide con `invited_email`**. Los argumentos salen de la sesión en el servidor, nunca del cliente.
- Probado en el prototipo: token equivocado → rechazado; token válido con otro mail verificado → rechazado; mail coincidente (sin importar mayúsculas) → vínculo creado; segundo uso → rechazado; vencido → rechazado; el rol de socio llamando a la función → `permission denied`.
- Alta de usuario nuevo desde la invitación: la invitación puede crear la cuenta (la misma pantalla de "elegir contraseña"), porque el registro público sigue cerrado. En local las cuentas las crea el seed.
- **Pendiente del owner:** si el socio usa otro mail que el del padrón, el club vuelve a invitar al mail correcto. Un "link entregado en mano" sin mail coincidente se podría permitir solo con una marca explícita del administrativo, de un solo uso y auditada; no se implementa sin su aprobación.
- Crear, aceptar y revocar un vínculo escriben en `audit_logs` (quién, cuándo, qué). Revocar lo hace el administrativo con el permiso; efecto inmediato.

### Tests de seguridad del socio (se suman a la tabla anterior)

| Área | Casos |
|---|---|
| **Aislamiento** | Cada caso del prototipo repetido por la API y por SQL directo con `miclub_member`: cuenta ajena del mismo club → 404 (no 403: no se revela que existe); id de persona/cargo/pago ajeno por URL, por query (`?accountId=`) y por body → 404; `X-Organization-Id` de un club sin vínculo → mismo error que un id inexistente; sin `app.user_id` / `app.organization_id` → 0 filas |
| **Alcance mixto** | Token de socio en `/api/v1/...` de administración → 403; usuario administrativo en A y socio en B: no ve administración en B ni datos de socio de A; vínculo revocado → 404 en el próximo request aunque el JWT siga vigente; baja de la membresía administrativa no afecta su vista de socio, y viceversa |
| **Invitaciones** | Solo con el permiso `socios.invitar`; token inválido, vencido, usado o con mail distinto → respuesta genérica idéntica; límite de intentos por IP y por token; el token no aparece en logs, Sentry ni claves de rate limit; no se puede invitar a una persona de otro club; reinvitar no duplica vínculos; el administrativo no puede crear vínculo sin invitación |
| **Escritura** | El rol de socio no tiene `INSERT/UPDATE/DELETE` en ninguna tabla de dinero ni en vínculos; la intención de pago solo se crea sobre una cuenta propia; el ledger sigue inmutable (regla 1) |
| **Enumeración** | Ninguna respuesta distingue "la persona existe" de "no existe"; no hay búsqueda por DNI para el rol de socio; los datos de otros miembros del grupo omiten DNI y fecha de nacimiento salvo al titular |
| **Privacidad** | Un socio no ve a otros socios del club ni sus morosidades; la vista del grupo familiar no incluye cuentas con la misma dirección o mail |
| **Auditoría** | Cada alta, aceptación y revocación de vínculo deja una fila en `audit_logs` con actor y fecha |

### Cambios al plan de implementación

- Paso 3: `ipAddressHeaders`, límite por cuenta, `disableSignUp`, `telemetry.enabled:false`, JWT con `expirationTime` corto y los parámetros del bloque de resultado.
- Paso 2: migración SQL del esquema `auth` y del rol `miclub_auth` (ya hay una versión en el spike).
- Paso 4: más simple, porque `accessToken.ts` se conserva (decisión de revocación A) o se reemplaza (B).
- Paso 7 se parte: **7a** invitaciones de administrativos, **7b** `person_user_links` + `person_invitations` + `accept_member_invitation`, **7c** rol `miclub_member`, `withMember` y políticas, **7d** rutas `/me/*` y pantallas del socio. 7b y 7c llevan los tests de arriba antes de exponer nada.
- Paso 9: el seed local crea usuarios administrativos **y socios** (con vínculos) con `auth.api.createUser`.
- Paso nuevo: redacción del token de reset en `requestLog.ts` y Sentry.
- Pregunta 6 para el dueño: lista exacta de datos del grupo familiar que ve el socio, y si se permite el link entregado en mano.

## Implementación (rama `feat/auth-propia`, 2026-12-26)

Lo implementado difiere del texto de arriba en esto (el estado del ADR no cambia: sigue **Propuesto** hasta que el dueño lo acepte):

- **Ruta:** la identidad se monta en `/api/auth/*` (no en un `/auth/v1` parecido al de Supabase). Emisor `AUTH_BASE_URL/api/auth`, audiencia `miclub-api`.
- **Sesión viva por pedido** (más estricto que la opción A): el JWT lleva `sid` y la API comprueba en la base que esa sesión exista y no haya vencido. Cerrar sesión o cambiar la contraseña corta el acceso al instante.
- **Tokens en el fragmento:** los links de invitación y de recuperación llevan el token en `#…`; el navegador no lo manda en ningún pedido. Se envía por POST (body).
- **Claves:** la API valida con las claves locales de la propia identidad (`getJwks()`), sin pedirlas por HTTP a su URL pública.
- **Cuenta del socio:** rol `miclub_member` de solo lectura (`withMember`), políticas por club y vínculo, columnas sensibles (DNI, fecha de nacimiento, teléfono y mail de la cuenta) sin permiso de lectura. Solo `app_member_account_ids()` es ejecutable por ese rol.
- **Mail:** solo existe el transporte `outbox` (solo desarrollo). Producción queda bloqueada hasta que haya un transporte real.
