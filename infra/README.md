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
| [`.github/workflows/frontend-ci.yml`](../.github/workflows/frontend-ci.yml) | Lint, tests y build del frontend. No publica |
| [`environments.md`](environments.md) | Registro de ambientes |

## Desarrollo local

Ver [README](../README.md#correrlo-en-local): Node 22 y un PostgreSQL 16 local. Las variables
están en [`backend/.env.example`](../backend/.env.example) y [`frontend/.env.example`](../frontend/.env.example).

- Los orígenes CORS salen **solo de configuración** (`CORS_ORIGIN`, y opcionalmente
  `CORS_ORIGIN_PATTERN`). No hay ninguno escrito en el código.
- El frontend es una SPA: el host estático que se elija tiene que devolver `index.html` para
  cualquier ruta (lo hacía `vercel.json`).

## Mercado Pago, IA y trabajos

Variables de la API, todas en [`backend/.env.example`](../backend/.env.example). Si falta alguna
de las primeras, el cobro online queda apagado y el resto anda.

1. `APP_ENCRYPTION_KEY`: 32 bytes en base64. Cifra los tokens de MP y firma los links de pago.
   Si se pierde o se cambia, los clubes tienen que reconectar y los links enviados dejan de funcionar.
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

## Fuera de alcance

- Aprovisionar Azure: lo define el ADR 0001 y va en otros PR.
- Alertas y métricas técnicas centralizadas.
