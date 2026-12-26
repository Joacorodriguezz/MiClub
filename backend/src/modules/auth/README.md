# Módulo: auth

Identidad propia de MiClub, dentro de la API (Better Auth 1.7.32, fijada). Ver el
[ADR 0002](../../../../docs/architecture/adr/0002-autenticacion.md).

- **Sesión = cookie `HttpOnly` + `SameSite=Lax` (`Secure` salvo en `development`/`test`)**; sin plugin `bearer`, sin `set-auth-token` y sin el token de
  sesión en el body. El navegador la manda sola a `/api/auth/*` (mismo origen: la web reenvía `/api` a la API) y con ella pide el JWT de
  5 minutos, que vive solo en memoria. **CSRF:** `shared/http/origin-guard.ts` rechaza (403) todo pedido que cambia estado con un
  `Origin` que no sea el del frontend (`FRONTEND_URL` y `CORS_ORIGIN`), y sin `Origin` un `Sec-Fetch-Site: cross-site`. La API de negocio
  además exige el JWT en `Authorization`, que una página ajena no puede poner.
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
- Límites de intentos en la base (`auth.attempt_counter`, compartidos por todas las réplicas). **Nadie puede dejar afuera a
  otra persona usando su mail**, y la respuesta es la misma exista o no la cuenta:
  - Cuentan **solo las fallas** de credenciales: cada intento se cuenta antes (atómico) y un ingreso correcto lo devuelve.
  - Tope que **bloquea** (429): por **cuenta + IP** (10 fallas / 10 min). Quien prueba claves con el mail de otro se bloquea
    a sí mismo; la dueña del mail, desde su IP, entra igual. Más un tope por IP (40 fallas / 10 min, todas las cuentas)
    contra quien prueba una clave en muchas cuentas.
  - Tope **por cuenta** (todas las IP, 100 fallas / hora): **no bloquea, demora**. Pasado el tope, cada intento espera su
    turno (3 s entre uno y otro, hasta 15 s) y se resuelve igual. Quien ya está bloqueado por el tope estricto no suma a este.
  - Recuperación de contraseña: 5 pedidos / hora por cuenta + IP (bloquea a esa IP) y un tope por cuenta de 20 mails / hora;
    pasado ese tope sale a lo sumo **un mail por minuto**, no cero, así que quien inundó el buzón no deja sin recuperación a la dueña.
  - **Cuánto cuesta atacar.** Con N IP el atacante hace a lo sumo 60·N intentos por hora contra una cuenta (10 cada 10 min por IP).
    Para 10⁶ claves (la lista de las más comunes) son 16 700 horas-IP: 1 000 IP ≈ 17 h, 100 IP ≈ 7 días, 1 IP ≈ 1,9 años.
    Para 10⁹ (una clave de ~30 bits) son 1,7·10⁷ horas-IP: con 1 000 IP, casi 2 años. Cada intento además cuesta
    ~75 ms de scrypt en el servidor, y pasadas 100 fallas por hora cada uno espera 3–15 s con la conexión abierta: sostener
    60 000 intentos por hora exige unas 250 conexiones simultáneas, a la vista en los logs. Es inviable contra una clave fuera
    de la lista de comunes (la política las rechaza y exige 10 caracteres); **no** lo es contra una clave común: ahí manda la política.
  - Los números salen de `DEFAULT_LIMITS` en `identity.ts`; el turno del tope por cuenta vive en la memoria de cada réplica
    (con R réplicas el ritmo se multiplica por R), los contadores no.
- Las queries del request pasan por `req.withTenant` (cliente de `RUNTIME_DATABASE_URL`, rol sin `SUPERUSER` ni `BYPASSRLS`).
- `GET /session` devuelve `{ organizationId, role }`. No devuelve email.
