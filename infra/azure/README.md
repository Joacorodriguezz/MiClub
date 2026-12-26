# Azure — entorno de demo (BORRADOR, no desplegado)

Estado: **Bicep escrito y validado con lint y build sin errores ni warnings** (`az bicep lint` y
`az bicep build`, versión que trae la imagen `mcr.microsoft.com/azure-cli`, 2026-12-26).
**Nunca se desplegó**: no se inició sesión en Azure ni se creó ningún recurso. El dueño decidió
desarrollar en local y dejar Azure para cuando el código esté consolidado.

## Qué hay

| Archivo | Qué es |
|---|---|
| `main.bicep` | Template a nivel grupo de recursos |
| `modules/postgres.bicep` | PostgreSQL Flexible Server con acceso privado + zona DNS privada |
| `staticwebapp.config.json` | Fallback SPA y headers para Static Web Apps (copiar a `dist/` al publicar). `frontend/vercel.json` solo tiene el rewrite SPA; los headers son un agregado |
| `bicepconfig.json` | Reglas de lint |

Recursos: VNet (2 subredes), Log Analytics (retención 30 d, tope 0,1 GB/día), Container Registry
Basic (pull por identidad administrada), Key Vault (RBAC), identidad administrada, entorno de
Container Apps (Consumption, en la VNet), Static Web Apps Free, PostgreSQL Flexible Server
Burstable B1ms (sin endpoint público, TLS obligatorio, backups 7 días), job manual de migraciones,
API con probes `/health` (startup/liveness) y `/ready` (readiness), job programado
(`node dist/jobs.js`) y presupuesto con alertas por mail.

## Decisiones

- **Balanceo:** el ingress administrado de Container Apps reparte entre réplicas; no hace falta
  Application Gateway ni Front Door ([ingress](https://learn.microsoft.com/en-us/azure/container-apps/ingress-overview),
  [affinity](https://learn.microsoft.com/en-us/azure/container-apps/sticky-sessions)). `minReplicas`/`maxReplicas`
  son parámetros: con `minReplicas=2` hay dos réplicas fijas para la muestra.
- **Red de la base:** acceso privado (VNet + zona DNS privada). Descartado "acceso público + regla
  0.0.0.0" porque admite a cualquier cliente de Azure
  ([doc](https://learn.microsoft.com/en-us/azure/postgresql/network/concepts-networking-private)).
- **Roles:** el admin de Azure no es superusuario. El job de migraciones usa el admin solo para crear
  `miclub_migrator` (CREATEROLE, dueño de las tablas), corre `prisma migrate deploy` con él y crea
  `miclub_runtime` (LOGIN, NOBYPASSRLS, miembro de `miclub_app`). La API solo recibe el rol de runtime.
  La migración `20261224000000_mvp` de `feat/mvp-cierre` ya prevé Azure (políticas para el dueño).
  En Azure el schema `public` es de `azure_pg_admin`, no de `pg_database_owner`
  ([doc](https://learn.microsoft.com/en-us/azure/postgresql/security/security-access-control)): hay que
  darle `GRANT ALL ON SCHEMA public` al migrador. **Sin verificar** en un servidor real.
- **Imagen:** ACR Basic (~US$ 5/mes) en vez de GHCR: pull sin secretos. GHCR público sería gratis.
- **Auth:** sin proveedor asumido. `authEnv` (variables) y `appSecrets` (nombres de secretos en Key Vault)
  son parámetros. Hoy el backend exige `SUPABASE_URL`; sin un reemplazo de Auth la API no arranca en producción.
- **Worker:** `feat/mvp-cierre` corre el worker dentro de la API (`startWorker`). Con escala a cero se
  detiene, por eso existe el job programado.

## Costo mensual estimado (precios de lista, [Retail Prices API](https://prices.azure.com/api/retail/prices), 2026-12-26)

Región `eastus2` (en `brazilsouth` PostgreSQL cuesta ~2x). Sin impuestos. Contra US$ 100 por 12 meses:

| Item | US$/mes |
|---|---|
| PostgreSQL B1ms (0,017/h) + 32 GB (0,115/GB) | ~16 |
| Container Registry Basic (0,1666/día) | ~5 |
| Container Apps, `min=0` y poco tráfico (dentro de 180.000 vCPU-s, 360.000 GiB-s y 2 M requests gratis, [billing](https://learn.microsoft.com/en-us/azure/container-apps/billing)) | ~0 |
| Container Apps, `min=1` ocioso (0,25 vCPU/0,5 GiB, tarifa idle) | ~3–4 |
| IP pública + balanceador administrados del entorno en VNet propia | **sin verificar** |
| Zona DNS privada | **sin verificar** (~0,5) |
| Log Analytics (tope 0,1 GB/día, 5 GB gratis/mes), Key Vault, Static Web Apps Free | ~0 |
| **Total** | **~22–26 + lo sin verificar** |

Encendido todo el tiempo alcanza para unos 3–4 meses de crédito, no 12. Para llegar a la muestra:
crear el entorno pocas semanas antes, `az postgres flexible-server stop` fuera de las pruebas (se
reinicia solo a los 7 días, [doc](https://learn.microsoft.com/en-us/azure/postgresql/configure-maintain/how-to-stop-server);
no se verificó cuánto se factura detenido) y borrar todo después. Verificar monto y vigencia de los
créditos en el portal antes de activar.

## Falta (no se hizo)

1. Workflow de GitHub Actions `workflow_dispatch` con OIDC (fases `base`, `datos`, `desplegar`): construir
   y subir las imágenes, desplegar el Bicep en dos pasos, correr el job de migraciones y esperar su
   resultado antes de publicar la API, publicar el frontend en Static Web Apps y hacer smoke test.
2. Imagen del job de migraciones (Dockerfile con el CLI de Prisma, `psql` y el script de roles). La
   imagen de la API (`backend/Dockerfile`, solo en `feat/mvp-cierre`) hace `npm prune --omit=dev` y no sirve.
3. Carga de contraseñas en Key Vault (`pg-admin-password`, `pg-migrator-password`, `pg-runtime-password`,
   `runtime-database-url`) antes de las fases `datos` y `desplegar`.
4. Pasos de operación para el dueño con solo celular: `az login --use-device-code` (se aprueba desde el
   celular; el agente corre el resto por CLI), identidad federada para OIDC (preferir identidad administrada
   asignada por el usuario: no requiere permisos de Entra), registro de proveedores, creación del grupo en
   una región permitida y borrado total (`az group delete` + `az keyvault purge`).
5. Lista de borrado en el corte: `infra/render.yaml`, `frontend/vercel.json`, job `deploy-api` de
   `backend-ci.yml`, publicación en Vercel de `frontend-ci.yml`, secretos `MIGRATION_DATABASE_URL`,
   `RENDER_DEPLOY_HOOK_URL`, `VERCEL_*`, y las secciones 1–3 de `infra/README.md` y `infra/environments.md`.
6. Demostrar el balanceo: con `minReplicas=2`, hacer varias requests y contar por réplica en Log Analytics
   (`ContainerAppConsoleLogs_CL | summarize count() by ContainerGroupName_s`).

## Sin verificar

Regiones permitidas por la suscripción de estudiante (sobre todo PostgreSQL); regiones de Static Web Apps;
`getSecret()` de Key Vault desde el template con RBAC; `ALTER DATABASE ... OWNER` y permisos de rol con el
admin de Azure; certificado TLS de Azure PostgreSQL con `sslmode=require` en `pg`; que GitHub permita
disparar el workflow desde una rama que no es la predeterminada (`main`); costo de IP/balanceador/DNS.
