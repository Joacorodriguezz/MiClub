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
- **Tope por IP lleno, quien ya es conocido igual ingresa** (`signInOverCap`): el dispositivo de confianza de la cuenta,
  o la cuenta que ya ingresó desde esa IP, tiene 10 intentos propios por minuto; el segundo paso, con un desafío vigente,
  también. Las claves malas que entran por ahí cuentan aparte (10 cada 10 min por cuenta e IP), para no dejar en los
  contadores de siempre una huella que solo tendrían las cuentas que existen. Los desconocidos reciben 429 sin crear contadores. Pasado el tope, una clave mala responde el mismo 429 que
  una cuenta inexistente y ningún rechazo de ingreso vuelve antes de 1 s, para no delatar cuentas.
- **Tope general** (`requestLimit.ts`): ventana **fija** de un minuto en Postgres (`auth.hit_attempt`, atómica entre
  réplicas). El de Better Auth está apagado: su contador volvía a cero recién tras 60 s sin pedidos, y un club con varias
  personas detrás de la misma conexión terminaba bloqueado.
  - Leer (`/get-session`) o renovar (`/token`) una **sesión válida**: 120 por minuto **por sesión**, sin cupo compartido
    con el resto de la red. Sin sesión válida (token inventado, cerrado o vencido) cuenta por IP.
  - Lo demás, por IP y operación (un conjunto fijo; las rutas desconocidas comparten `otra`): 120 por minuto en general y en el ingreso; recuperar contraseña 5; restablecerla 10; segundo
    factor 30; cambiar contraseña 3 cada 10 s. Los topes por cuenta de abajo van aparte.
  - Pasado el tope: `429` con `Retry-After` y `code: RATE_LIMITED`; la sesión sigue abierta. Con ventana fija, en el
    cambio de minuto puede pasar hasta el doble del tope.
- **Sin conexión libre** (ráfaga: pool de identidad agotado, demora o límite del rol): `503` con `Retry-After` y
  `code: SERVICE_BUSY`, nunca `500` ni `401` (`poolExhaustion.ts`). La cola de turnos del ingreso espera sin tener
  ninguna conexión tomada. El pool no se agranda: en Azure el rol de identidad tiene 9 conexiones en total.
- Límites de intentos en la base (`auth.attempt_counter`, `auth.account_turn` y `auth.trusted_login`, compartidos por todas las réplicas).
  **Nadie puede dejar afuera a otra persona usando su mail**, y la respuesta es la misma exista o no la cuenta:
  - Cuentan **solo las fallas** de credenciales: cada intento se cuenta antes (atómico) y un ingreso correcto lo devuelve.
  - Tope que **bloquea** (429): por **cuenta + IP** (10 fallas / 10 min). Quien prueba claves con el mail de otro se bloquea
    a sí mismo; la dueña del mail, desde su IP, entra igual.
  - Tope **por IP** (100 fallas / 10 min, todas las cuentas; `AUTH_SIGNIN_PER_IP_MAX`) contra quien prueba una clave en muchas
    cuentas. Detrás de un NAT (el wifi de la facultad) lo comparte mucha gente, así que: **(1)** no cuenta las equivocaciones de
    quien ya ingresó bien desde esa IP o ese dispositivo (`auth.trusted_login`: hash del mail, de la IP y de una cookie
    `miclub_device`, anotados solo tras un ingreso correcto); **(2)** pasado el tope, una cuenta *sin fallas propias* no
    recibe 429: entra por una cola de un intento cada 10 s (hasta 20 s de espera); una cuenta que ya falló, sí recibe 429.
  - Tope **por cuenta** (todas las IP, 100 fallas / hora): **no bloquea, hace cola**. Pasado el tope, cada intento reserva un
    turno en la base (`auth.take_turn`, atómico entre réplicas): uno cada 3 s, hasta 15 s de espera. Con la cola llena **no se
    espera**: quien no ingresó bien antes desde esa IP o dispositivo recibe 429 enseguida (y se le devuelve el intento a los
    contadores estrictos), así 1 000 pedidos en paralelo no esperan todos 15 s y salen juntos: entra un intento por turno y
    el resto cae. Quien sí ingresó bien antes desde su IP o su dispositivo **no hace cola**. Cada réplica espera a lo sumo
    500 pedidos a la vez (`signInMaxPending`): sin conexiones ni memoria sin límite.
  - Recuperación de contraseña: 5 pedidos / hora por cuenta + IP (bloquea a esa IP) y un tope por cuenta de 20 mails / hora;
    pasado ese tope sale a lo sumo **un mail por minuto**, no cero, así que quien inundó el buzón no deja sin recuperación a la dueña.
  - **Cuánto cuesta atacar.**
    - *Una cuenta, desde muchas IP.* Hasta las 100 fallas por hora no hay otro freno que 10 cada 10 min por IP (60·N por hora con N IP);
      pasadas, la cola deja pasar **un intento cada 3 s sin importar cuántas IP**: ≤ 1 200 por hora más las 100 iniciales.
      Para 10⁶ claves (la lista de las más comunes): ≈ 770 horas (32 días) con 1 000 IP o con 1 millón, porque ya no escala con las IP.
      Para 10⁹ (una clave de ~30 bits): ≈ 8·10⁵ horas (unos 88 años). Cada intento cuesta ~75 ms de scrypt al servidor.
      Es inviable contra una clave fuera de la lista de comunes (la política las rechaza y exige 10 caracteres); **no** lo es contra
      una clave común en una cuenta que nadie mira: ahí manda la política y el aviso de ingresos.
    - *Una clave, muchas cuentas, desde una IP* (rociado). Antes: 40 fallas / 10 min = 240 por hora por IP. Ahora: 600 por hora
      (100 fallas / 10 min) más 360 por hora por la cola de cuentas sin fallas = **960 por hora**, unas 4 veces más. Probar una
      clave en 10⁴ cuentas pasa de 42 horas a 10,4 horas con una IP. Con una botnet no cambia (cada IP gasta su tope igual).
      Es lo que cuesta que el wifi de la facultad no bloquee a quien entra; con `AUTH_SIGNIN_PER_IP_MAX` se ajusta (bajarlo a 40
      deja ≈ 600 por hora). Una IP que ya ingresó bien a una cuenta tiene 10 fallas / 10 min más contra *esa* cuenta, no contra otras.
    - *Qué se puede ver desde afuera.* Con la cola llena, quien ingresó bien antes entra y el resto recibe 429: alguien que
      comparta IP con la dueña podría notar la diferencia y deducir que la cuenta existe. Es el costo de no dejarla afuera.
    - *Qué no cubre.* La dueña desde un dispositivo y una IP nuevos, **mientras** alguien llena la cola de su cuenta, recibe 429
      hasta que baje el ataque; la recuperación de contraseña sigue abierta.
  - Los números salen de `DEFAULT_LIMITS` en `identity.ts`. Una limpieza periódica borra los turnos y los contadores vencidos.
- Las queries del request pasan por `req.withTenant` (cliente de `RUNTIME_DATABASE_URL`, rol sin `SUPERUSER` ni `BYPASSRLS`).
- `GET /session` devuelve `{ organizationId, role }`. No devuelve email.

## Segundo factor (TOTP)

**Opcional para cualquier cuenta, también para los OWNER** (no hay forma de exigirlo). Plugin `twoFactor`
de Better Auth: código de 6 dígitos cada 30 s y 10 códigos de recuperación de un solo uso. Sin códigos por
mail ni SMS. El secreto y los códigos se guardan **cifrados** (`auth."twoFactor"`).

**Apagado por defecto** (`AUTH_TWO_FACTOR_ENABLED=true` lo enciende; el compose local lo trae encendido). Apagado, `enable` y la primera confirmación responden `403 TWO_FACTOR_NOT_AVAILABLE`; quien ya lo
tiene activo sigue con el segundo paso y puede desactivarlo.

### Endpoints

Todos bajo `/api/auth`, mismo origen, con las cookies del navegador; los `POST` llevan JSON. Las respuestas
nunca traen el token de sesión.

| Pedido | Cuerpo | Respuesta |
|---|---|---|
| `GET /get-session` | | `user.twoFactorEnabled` dice si está activo; `twoFactorAvailable`, si se puede activar en este entorno |
| `POST /two-factor/enable` (con sesión) | `{ password }` | `{ totpURI, backupCodes }`. Mostrar el QR de `totpURI` y los códigos **una vez**. Todavía no queda activo |
| `POST /two-factor/verify-totp` (con sesión, para activar) | `{ code }` | `200`: activo. Cambia la cookie de sesión (pedir otro JWT en `/token`) y **cierra las demás sesiones** |
| `POST /sign-in/email` con 2FA activo | `{ email, password }` | `{ twoFactorRedirect: true, twoFactorMethods: ["totp"] }`, **sin sesión**; deja una cookie de desafío (10 min) |
| `POST /two-factor/verify-totp` (sin sesión) | `{ code, trustDevice? }` | `200` y cookie de sesión. `trustDevice: true` no vuelve a pedir el código en ese navegador por 30 días |
| `POST /two-factor/verify-backup-code` | `{ code, trustDevice? }` | Igual; el código queda gastado |
| `POST /two-factor/generate-backup-codes` (con sesión) | `{ password }` | `{ backupCodes }` nuevos; los anteriores dejan de servir |
| `POST /two-factor/disable` (con sesión) | `{ password }` | `200`: borra el secreto y cierra las demás sesiones |

Errores del segundo paso: `401` código incorrecto (`INVALID_CODE`, `INVALID_BACKUP_CODE`) o desafío
vencido (`INVALID_TWO_FACTOR_COOKIE`: volver a pedir la contraseña); `400`
`TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE` (5 códigos malos: volver a ingresar); `429` cuenta frenada
(`ACCOUNT_TEMPORARILY_LOCKED`, con `Retry-After`) o más de 30 pedidos por minuto desde la IP.

`/two-factor/get-totp-uri` **no se expone** (404): devolvía el secreto a quien tuviera la sesión y la contraseña.

### Perdí el acceso

`GET /api/v1/public/support` (público, sin sesión) responde `{ "contact": string | null, "message": string }`. `contact` sale de
`SUPPORT_CONTACT`; sin configurar es `null` y `message` es «Pedile ayuda al administrador de tu club.».

### Topes de intentos

- **Código de la app al ingresar** (`verify-totp` sin sesión): cada 5 fallas seguidas la cuenta espera 1, 5, 15 y después
  60 minutos (`secondFactorLock.ts`, `auth.second_factor_guard`): unas 120 pruebas por día como máximo. Un acierto, o 24 h
  sin fallas, vuelve a cero. Se cuenta **antes** de verificar y de forma atómica, por la cuenta de la cookie firmada del
  desafío. El bloqueo de la librería está apagado.
- **Código de recuperación al ingresar:** 10 fallas cada 15 minutos por **cuenta + IP**, aparte: quien tiene la contraseña
  y frena el código de la app no le quita a la dueña su código de recuperación ni sus dispositivos de confianza.
- **Código con la sesión abierta** (confirmar la activación): 10 fallas cada 15 minutos **por sesión y aparte** del
  ingreso. Quien roba una sesión no puede dejar a la persona sin ingresar.
- **Contraseña con la sesión abierta** (`enable`, `disable`, `generate-backup-codes`): 10 fallas cada 15 minutos,
  contador aparte.
- **Cada código TOTP sirve una sola vez** por cuenta: se reserva antes de verificarlo. Después de activar, el primer
  ingreso usa el código siguiente.

### Reglas

- La contraseña sola no crea sesión, no da JWT y no anota la IP ni el dispositivo como conocidos (`auth.trusted_login`).
- Cambiar o recuperar la contraseña, activar y desactivar olvidan los dispositivos de confianza.
- Recuperar la contraseña **no** saltea el segundo paso. Quien pierde el teléfono y los códigos le pide al equipo de
  MiClub el reinicio (ver abajo).
- Activar (solo con `verify-totp`; `verify-backup-code` antes de activar responde `400` y no gasta el código),
  desactivar, regenerar códigos y usar un código de recuperación quedan en `auth.security_event` (quién, cuándo,
  qué; sin secretos; el rol de identidad solo puede leer y agregar).
- **Avisos por mail** (`securityNotice.ts`, con el transporte configurado; hoy `outbox`, no sale ningún mail): al activar,
  desactivar, regenerar códigos y reiniciar, con qué hacer si no fue la persona. Activar, desactivar y regenerar avisan
  **hasta 3 veces cada uno, por cuenta y en 24 horas**: repetir uno no tapa otro, y el tercero dice que es el último. Al llegar al tope de códigos malos queda
  `two_factor.locked` en la auditoría y sale **a lo sumo un mail por día**.

### Reiniciar el segundo factor (equipo de MiClub)

Para quien perdió el teléfono **y** los códigos de recuperación. No hay endpoint web: solo consola, con las variables
`AUTH_DATABASE_URL` y `BETTER_AUTH_SECRET` del entorno.

**Antes, confirmar la identidad.** El comando no puede saber quién lo pide: un mail o un mensaje no alcanzan, porque
quien robó la contraseña puede escribirlos. Hace falta, como mínimo:

1. Que el pedido llegue por un canal que ya se conocía de antes: el OWNER del club confirma por teléfono o en persona
   que es esa persona (si quien perdió el teléfono es el OWNER, se confirma contra el contacto con el que se dio de
   alta el club).
2. Hablar con la persona por un número o un medio **registrado antes del pedido**, nunca el que trae el pedido.
3. Ante cualquier duda, no reiniciar.

Anotar en el motivo cómo se confirmó.

```
npm run auth:reset-2fa -- --email persona@club.com --motivo "Perdió el teléfono; confirmado por teléfono con el OWNER" --quien "Nombre Apellido"
```

En un contenedor: `node dist/modules/auth/resetTwoFactorCli.js` con los mismos argumentos. Muestra a quién afecta y pide
escribir de nuevo su mail para confirmar. Borra el secreto y los códigos, cierra **todas** sus sesiones, olvida sus
dispositivos de confianza y links de recuperación pendientes y anota en `auth.security_event`
(`two_factor.reset_by_support`, con `actor` y `reason`). No imprime secretos. La persona después ingresa con su
contraseña; si la contraseña también pudo quedar expuesta, que la cambie antes de reactivar.

### Sesiones

`/get-session`, `/list-sessions` y `/update-session` no devuelven el token de sesión: va solo en la cookie
`HttpOnly`. Por eso `POST /revoke-session` (pide el token) **no se puede usar desde el navegador**; hoy nada lo usa.
Para cerrar sesiones: `/sign-out`, `/revoke-other-sessions` o `/revoke-sessions`.

## Rotar `BETTER_AUTH_SECRET`

El secreto cifra la clave privada de firma de los JWT (`auth.jwks`) y firma la cookie de sesión. Si se cambia sin más, la API no puede
descifrar la clave guardada y **no emite ningún token**. Better Auth admite varias versiones del secreto; la receta, probada en
`secret-rotation.integration.test.ts` (contra Postgres real, con secretos al azar):

1. **Generar** el nuevo: `openssl rand -hex 32` (mínimo 32 caracteres; la API se niega a arrancar en producción con menos).
2. **Desplegar con las dos versiones**, el nuevo primero. `BETTER_AUTH_SECRET` queda con el VIEJO: es con el que se descifra lo guardado sin versión.
   ```
   BETTER_AUTH_SECRET=<VIEJO>
   BETTER_AUTH_SECRETS="2:<NUEVO>,1:<VIEJO>"
   ```
   Desde acá, lo que se cifra y se firma sale con la versión 2. **Las sesiones abiertas se cierran** (la cookie estaba firmada con el viejo): cada persona vuelve
   a ingresar una vez. Una réplica que todavía corre con el viejo solo sigue verificando los JWT nuevos: se puede desplegar de a una.
3. **Reemplazar la clave guardada:** `DELETE FROM auth.jwks;` (con el rol dueño). La próxima emisión genera una clave nueva ya cifrada como `$ba$2$…`. Los JWT en
   vuelo (5 minutos) dejan de verificar; el navegador pide uno nuevo con su cookie sin que nadie lo note.
   Comprobación: `SELECT left("privateKey", 8) FROM auth.jwks;` debe mostrar `"$ba$2$`.
4. **Volver a cifrar el segundo factor:** `npm run auth:reencrypt` (con las mismas variables del paso 2). Pasa los
   secretos TOTP y los códigos de recuperación a la versión nueva. Sin este paso, al retirar el viejo quienes tienen
   2FA **no pueden ingresar**. Repite hasta que no quede ninguna; si quedan, termina con error e informa cuántas:
   no seguir con el paso 5.
5. **Retirar el viejo**, recién ahora:
   ```
   BETTER_AUTH_SECRET=<NUEVO>
   BETTER_AUTH_SECRETS="2:<NUEVO>"
   ```
   Retirarlo **antes** del paso 3 rompe la emisión de tokens (lo prueba el test): ahí se vuelve al paso 2 y se sigue.
6. Guardar el nuevo en el gestor de secretos de la nube (en Azure, el secreto de la Container App / Key Vault) y borrar el viejo de ahí y del historial de la terminal.

Además de la clave de firma y las cookies, solo el segundo factor está cifrado con este secreto: las claves de cada club para Mercado Pago usan `APP_ENCRYPTION_KEY`, que se rota aparte.
