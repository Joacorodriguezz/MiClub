# Infraestructura — MiClub

**Hoy el desarrollo es local.** El destino en la nube es **Azure**
([ADR 0001](../docs/architecture/adr/0001-nube-demo-y-produccion.md)). **No se usan
Vercel, Render ni Supabase** como plataforma: se descartaron y el repo ya no tiene su
configuración (`render.yaml`, `vercel.json`, `verify-setup.sh`, jobs de deploy).

La propuesta del checkpoint 01 (Vercel + Render + Supabase) queda como registro histórico en
[docs/architecture/01-cloud-checkpoint-01.md](../docs/architecture/01-cloud-checkpoint-01.md),
**reemplazada por el ADR 0001**.

> El login es propio (Better Auth dentro de la API, ADR 0002) y el entorno local corre entero con
> [`docker-compose.yml`](../docker-compose.yml): sin ningún servicio externo.

## Qué hay en el repo

| Pieza | Para qué |
|---|---|
| [`docker-compose.yml`](../docker-compose.yml) | Entorno local completo: Postgres 16 (UTC, volumen), migraciones, roles, seed de demostración, API y frontend. Solo desarrollo |
| [`backend/Dockerfile`](../backend/Dockerfile) | Imagen de la API y de los trabajos (`node dist/jobs.js`). Corre en cualquier plataforma de contenedores; el destino es Azure Container Apps |
| [`.github/workflows/backend-ci.yml`](../.github/workflows/backend-ci.yml) | Lint, typecheck, build, tests, migraciones en base efímera, drift, aislamiento y build de la imagen. **No migra ni despliega ningún ambiente** |
| [`azure/`](azure/README.md) | Bicep, scripts para pausar/reanudar/borrar y guía de la demo |
| [`.github/workflows/infra-ci.yml`](../.github/workflows/infra-ci.yml) | Lint y build del Bicep, shellcheck y ensayo local del despliegue. No inicia sesión en Azure |
| [`.github/workflows/deploy-azure.yml`](../.github/workflows/deploy-azure.yml) | Publicación **manual** con aprobación y OIDC |
| [`.github/workflows/frontend-ci.yml`](../.github/workflows/frontend-ci.yml) | Lint, tests y build del frontend. No publica |
| [`.github/workflows/e2e.yml`](../.github/workflows/e2e.yml) | Playwright contra el compose; capturas y trazas si falla |
| [`.github/workflows/audit.yml`](../.github/workflows/audit.yml) | `npm audit` de producción, con excepciones que vencen |
| [`environments.md`](environments.md) | Registro de ambientes |

## Modo demo (nube con datos inventados)

Es la única forma de arrancar fuera de `development`/`test` sin un servicio de mails. Pide **las tres**
variables (`backend/src/config/demoMode.ts`):

```
NODE_ENV=staging  MAIL_TRANSPORT=outbox  PAYMENTS_PROVIDER=fake
```

- Sigue valiendo lo de producción: cookies `Secure` (hace falta HTTPS), `BETTER_AUTH_SECRET` fuerte y propio,
  `CORS_ORIGIN` obligatorio.
- `NODE_ENV=production` **se niega a arrancar** con `outbox` o con cobro simulado, con test.
- La base tiene que ser **solo para la demo**. No cargar datos reales. La carga, la API y los trabajos **se
  niegan** si la base tiene clubes que no son los del seed. La primera carga deja una marca en la base
  (`auth.verification`, `miclub:demo-database`); desde ahí, los clubes creados durante la demo no molestan.
- En modo demo, cada carga vuelve las cuentas de demo (solo esas) a `DEMO_PASSWORD` y cierra sus sesiones: si
  un visitante cambia una contraseña, alcanza con correrla de nuevo (en el compose, `docker compose run --rm seed`).
- La contraseña de las cuentas sale de `DEMO_PASSWORD`, que solo necesita el paso de carga
  (`node dist/seed/demo.js`), después de las migraciones y los roles.
- Además: `DATABASE_URL`, `RUNTIME_DATABASE_URL`, `AUTH_DATABASE_URL`, `AUTH_BASE_URL`, `FRONTEND_URL`,
  `APP_ENCRYPTION_KEY`, `TRUST_PROXY` (ver abajo) y la base en UTC.

## Reconciliación programada

La API ya la corre con su worker (una por club conectado y por hora). El compose suma el servicio `jobs`
(`node dist/scheduler.js`): cada `JOBS_INTERVAL_SECONDS` (900 por defecto) encola y vacía la cola, sin
superponer corridas, y al recibir `SIGTERM` termina el trabajo en curso. `npm run jobs` sigue corriendo una
sola vez. Sirve si la API no está siempre encendida o si se quieren separar los trabajos.

## Desarrollo local

Ver [README](../README.md#correrlo-en-local): alcanza con Docker. Las variables
están en [`backend/.env.example`](../backend/.env.example) y [`frontend/.env.example`](../frontend/.env.example).

- Los orígenes CORS salen **solo de configuración** (`CORS_ORIGIN`, y opcionalmente
  `CORS_ORIGIN_PATTERN`). No hay ninguno escrito en el código.
- El frontend es una SPA: el host estático que se elija tiene que devolver `index.html` para
  cualquier ruta (lo hacía `vercel.json`).

## Mercado Pago, IA y trabajos

Variables de la API, todas en [`backend/.env.example`](../backend/.env.example). Si falta alguna
de las primeras, el cobro online queda apagado y el resto anda.

1. `APP_ENCRYPTION_KEY`: 32 bytes en base64. Cifra los tokens de MP y firma los links de pago.
   Si se pierde, los clubes tienen que reconectar y los links enviados dejan de funcionar. Para cambiarla sin reconectar:
   [rotación de la clave](../backend/src/modules/payments/README.md#rotar-app_encryption_key).
2. `FRONTEND_URL` y `PUBLIC_API_URL`, sin barra final.
3. En la aplicación de Mercado Pago:
   - Redirect URL: `FRONTEND_URL` + `/mercado-pago/conectar`, con PKCE activado.
   - Webhook de **pagos**: `PUBLIC_API_URL` + `/api/v1/webhooks/mercado-pago`. Su clave
     secreta es `MP_WEBHOOK_SECRET`.
   - `MP_CLIENT_ID` y `MP_CLIENT_SECRET`.
4. `ANTHROPIC_API_KEY`: opcional. Sin ella, el importador usa reglas y las transferencias se
   asignan a mano.

Los trabajos corren dentro del proceso de la API. Para correrlos aparte: `npm run jobs`.

## Sentry

No hay un DSN en el repo. Con la variable vacía el SDK no arranca. `SENTRY_DSN` (API) y
`VITE_SENTRY_DSN` (frontend, se incrusta en el build) van en la configuración de cada ambiente,
no en GitHub Actions. El backend manda el error con el tag `module` y `club_id` si el header es
un UUID; no manda usuario, headers, body ni variables locales.

### Si hay DSN, abrirle la CSP al navegador

La imagen del frontend trae una CSP que solo deja hablar al propio origen (`connect-src 'self'`). Para que el
navegador pueda mandar errores a Sentry, el host del DSN tiene que estar en `connect-src`:

- Construyendo la imagen con `--build-arg VITE_SENTRY_DSN=...`, el contenedor lo deriva solo (`csp-from-dsn.envsh`).
- Si el DSN se incrusta por otro camino, definí `CSP_CONNECT_EXTRA` al arrancar el contenedor
  (`https://oNNN.ingest.sentry.io`, varios separados por espacio). Un valor explícito gana sobre el derivado.

## Encabezados de seguridad y proxy `/api`: qué repetir en Azure

La web y la API comparten **un solo origen**: el navegador llama a `/api/...` y el contenedor web (nginx,
[`frontend/nginx.conf`](../frontend/nginx.conf)) lo reenvía a la API. La sesión es una cookie `HttpOnly` +
`SameSite=Lax` (`Secure` salvo `NODE_ENV=development|test`). Si el hosting de la web cambia (p. ej. Static Web Apps
o Front Door delante), hay que **repetir** lo siguiente donde termine el tráfico del navegador:

| Qué | Valor | Por qué |
|---|---|---|
| Ruta `/api/*` → API | mismo dominio que la web | La cookie no viaja a otro origen. No hace falta CORS |
| `Content-Security-Policy` | `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self' <host de Sentry>; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'` | Sin `unsafe-inline` ni `unsafe-eval`. El pago de Mercado Pago es una navegación, no necesita permiso |
| `X-Content-Type-Options` | `nosniff` | |
| `Referrer-Policy` | `no-referrer` | |
| `X-Frame-Options` | `DENY` | Compatibilidad con navegadores sin `frame-ancestors` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=()` | |
| `Strict-Transport-Security` | `max-age=31536000` | Lo pone la API; en el borde con TLS (Front Door / Container Apps) también |
| Sin cache en el HTML, cache largo en `/assets/` | `no-store` / `public, max-age=31536000, immutable` | |
| `TRUST_PROXY` en la API | cantidad de proxies entre el cliente y la API (nginx = 1; **con el ingress de Container Apps delante, 2**) | De ahí sale la IP real del límite de intentos. Un número de menos cuenta a todos como una sola IP; uno de más deja que el cliente falsifique `X-Forwarded-For` |
| `AUTH_BASE_URL`, `FRONTEND_URL` | el origen público de la web (`https://...`) | Emisor de los JWT, origen de la cookie y origen de confianza contra CSRF |
| `NODE_ENV` | `production` explícito | Sin él, la API lo trata como producción igual, pero un valor mal escrito rompe el arranque a propósito |

Con la plantilla propia del repo (la imagen), solo hace falta `API_UPSTREAM_URL` (la URL de la API, p. ej. `https://api.<env>.azurecontainerapps.io`).

## Azure

La infraestructura como código, los costos y la guía paso a paso están en [`azure/README.md`](azure/README.md).
Publicar es siempre manual y con aprobación ([`deploy-azure.yml`](../.github/workflows/deploy-azure.yml)). En Azure la
web es la **misma imagen de nginx** que en local, junto a la API en la misma réplica: no hay que repetir los
encabezados a mano.

## Fuera de alcance

- Alertas y métricas técnicas centralizadas.
