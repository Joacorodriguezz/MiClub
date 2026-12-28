# Azure: entorno de demo

**Estado: escrito y ensayado en local. Nunca se desplegó**: no se inició sesión en Azure ni se creó ningún recurso.

Para la muestra de febrero de 2027: datos inventados en [modo demo](../README.md#modo-demo-nube-con-datos-inventados),
una sola copia, dirección gratuita de Azure, tope de **US$ 60** y encendido solo para probar y la semana de la muestra.

## Guía para el dueño

No hace falta instalar nada: los comandos van en **Azure Cloud Shell** (botón `>_` del portal, elegir *Bash*).

### Antes (una sola vez)

1. Activá [Azure for Students](https://azure.microsoft.com/free/students/) con el mail de la facultad y anotá en el
   portal **cuánto crédito** tenés y **cuándo vence**.
2. En GitHub: *Settings → Environments → New environment* `azure-demo` → **Required reviewers**: agregate. Sin eso
   el workflow se niega a publicar. En *Deployment branches* dejá `development` y `main`.
3. Integrá este PR a `development` (el workflow manual solo aparece cuando está en la rama por defecto).

### Ensayo corto (un par de horas, unas semanas antes)

1. En Cloud Shell:
   ```bash
   git clone https://github.com/Joacorodriguezz/MiClub && cd MiClub
   MICLUB_ALERT_EMAIL=<tu mail> bash infra/azure/scripts/preparar.sh
   ```
   Tarda unos 15 minutos y pide que escribas `SI`. Si la región rechaza PostgreSQL, repetí con
   `MICLUB_LOCATION=<otra>` y `MICLUB_RG=<otro nombre>`.
2. Copiá las variables que imprime al final en el environment `azure-demo`.
3. En GitHub: *Actions → Desplegar demo en Azure → Run workflow*, escribí `PUBLICAR` y después aprobá
   (*Review deployments*).
4. La dirección aparece en el resumen del workflow. Entrá con `dueno.alerces@demo.miclub.test` y la contraseña que
   se lee con el comando que imprimió `preparar.sh`. Probá: ingresar, ver deudores, importar un Excel, pagar desde
   la cuenta del socio.
5. Al terminar: `bash infra/azure/scripts/operar.sh borrar` (deja el gasto en cero).

### La semana de la muestra

1. **Ocho días antes**: repetí el ensayo sin el paso 5. Poné `MICLUB_USAR_IA=true MICLUB_DEEPSEEK_API_KEY=...` si
   querés mostrar la IA.
2. Dejalo **encendido** toda la semana. No uses `apagar`: cambiaría la dirección que ya repartiste.
3. Mirá el gasto en *Cost Management* cada dos o tres días.
4. **Al otro día de la muestra**: `bash infra/azure/scripts/operar.sh borrar`.

## Encender, apagar y borrar

`bash infra/azure/scripts/operar.sh <acción>`

| Acción | Qué hace | La dirección | Para volver |
|---|---|---|---|
| `estado` | Muestra qué hay | | |
| `pausar` | Detiene la app y la base | se conserva | `reanudar` |
| `apagar` | Además borra el entorno (balanceador e IPs) y los trabajos | **cambia** | correr el workflow |
| `borrar` | Borra el grupo, purga la bóveda y el presupuesto | se pierde | `preparar.sh` y workflow |

La base detenida **se vuelve a encender sola a los 7 días**
([doc](https://learn.microsoft.com/azure/postgresql/configure-maintain/how-to-stop-server)).

## Costo

> **Una alerta de presupuesto NO corta el gasto.** Azure solo manda un mail, con horas de atraso
> ([doc](https://learn.microsoft.com/azure/cost-management-billing/costs/tutorial-acm-create-budgets)). Si llega una,
> hay que correr a mano `operar.sh apagar` o `operar.sh borrar`.

`preparar.sh` crea un presupuesto de US$ 60 sobre toda la suscripción, con avisos al 25, 50, 75 y 100 % gastado y
otro cuando el pronóstico supera el 100 %. Va sobre la suscripción porque el balanceador y las IP quedan en un grupo
aparte (`ME_...`) que un presupuesto del grupo no vería.

Precios de lista en dólares, región `eastus2`, sin impuestos, **consultados el 2026-12-28** en la
[Azure Retail Prices API](https://prices.azure.com/api/retail/prices) (oficial). Un mes son 730 horas.

| Recurso | Precio de lista | Encendido (mes) | Pausado (mes) | Apagado (mes) |
|---|---|---:|---:|---:|
| Balanceador estándar (lo crea el entorno en VNet propia) | 0,025/h | 18,25 | 18,25 | 0 |
| Dos IP públicas estándar (ídem) | 0,005/h cada una | 7,30 | 7,30 | 0 |
| PostgreSQL B1ms, cómputo | 0,017/h | 12,41 | 0 | 0 |
| PostgreSQL, 32 GB de disco | 0,115/GB/mes | 3,68 | 3,68 | 3,68 |
| Container Registry Basic | 0,1666/día | 5,00 | 5,00 | 5,00 |
| Zona DNS privada | 0,50/mes | 0,50 | 0,50 | 0,50 |
| Container Apps, 0,5 vCPU y 1 GiB siempre encendidos | vCPU 0,000024/s activa y 0,000003/s ociosa; GiB 0,000003/s | 10 a 34 | 0 | 0 |
| Trabajos, Log Analytics (tope 0,1 GB/día), Key Vault, tráfico | dentro de lo gratuito o centavos | ~0 | ~0 | ~0 |
| **Total por mes** | | **57 a 81** | **35** | **9** |
| **Total por día** | | **1,55 a 2,85** | **1,15** | **0,30** |

Las primeras 100 horas por mes de Container Apps caen en el cupo gratuito (180.000 vCPU-s y 360.000 GiB-s,
[doc](https://learn.microsoft.com/azure/container-apps/billing)). El cargo de balanceador e IP está documentado en
[redes propias](https://learn.microsoft.com/azure/container-apps/custom-virtual-networks#managed-resources). El
medidor "Environment Management" (0,10/h) es de Dedicated, private endpoints y mantenimiento planificado, que acá no
se usan.

**Plan hasta la muestra:** ensayo de 2 días y borrar (~US$ 3) más 8 días encendido (~US$ 13 a 18) = **US$ 16 a 21**.
Lo que rompe el tope es olvidarlo: encendido un mes entero son US$ 57 a 81, y pausado, US$ 35.

## Cómo está armado

```
Internet ── HTTPS ── ingress de Container Apps
                        └─ una réplica:  nginx (web, :80)  ──/api──  API (:3000, sin acceso desde afuera)
Trabajos: caj-*-db (manual: admin → migraciones → roles → demo) · caj-*-jobs (cada 15 min)
VNet ── PostgreSQL 16 Flexible Server B1ms, sin dirección pública
Key Vault · Container Registry · Log Analytics
```

| Archivo | Qué es | Quién lo corre |
|---|---|---|
| `main.bicep` + `modules/` | Red, registro, bóveda, identidades, permisos y base | El dueño (`preparar.sh`) |
| `budget.bicep` | Presupuesto y alertas | El dueño (`preparar.sh`) |
| `apps.bicep` | Entorno, web + API y trabajos | GitHub Actions, con aprobación |
| `db/` | Imagen con `psql`, `admin.sql` y `backend/scripts/db-roles.sql` | El trabajo de base de datos |
| `scripts/ensayo-local.sh` | La misma secuencia en Docker | Cualquiera, y `infra-ci.yml` |

### Identidades: quién lee qué

El permiso es **por secreto**, no por bóveda, y el código de los contenedores no puede usar la identidad
(`identitySettings: None`; la plataforma la usa para bajar la imagen y resolver los secretos).

| Secreto | API | Trabajos | Base de datos |
|---|:-:|:-:|:-:|
| `pg-admin-password`, `pg-owner-password`, `owner-database-url` | | | ✔ |
| `pg-runtime-password`, `pg-auth-password`, `demo-password` | | | ✔ |
| `runtime-database-url`, `auth-database-url`, `app-encryption-key` | ✔ | ✔ | ✔ |
| `better-auth-secret` | ✔ | | ✔ |
| `deepseek-api-key` (solo con IA) | ✔ | ✔ | |

La identidad de publicación (`*-deploy`, OIDC desde el environment `azure-demo`) es *Contributor* del grupo: no
puede dar permisos ni leer la bóveda, pero **sí puede publicar código que corra con las identidades de arriba**. Esa
es la razón de la aprobación humana. La persona dueña tiene *Key Vault Secrets Officer* para cargar los secretos.

Verificar después de `preparar.sh` (no debe aparecer ninguna identidad `id-miclub-*` con alcance igual a la bóveda):

```bash
az role assignment list --all --query "[?contains(scope,'Microsoft.KeyVault')].{quien:principalName,rol:roleDefinitionName,alcance:scope}" -o table
```

### Roles de la base

`miclubadmin` (de Azure, no superusuario) solo crea `miclub_owner` y la base. `miclub_owner` (sin `SUPERUSER` ni
`BYPASSRLS`) es dueño de las tablas y corre las migraciones y `db-roles.sql`, que crea `miclub_runtime` (miembro de
`miclub_app` y `miclub_member`) y `miclub_auth`. La API solo recibe los dos últimos.

Conexiones: B1ms admite 35 de usuario
([doc](https://learn.microsoft.com/azure/postgresql/configure-maintain/concepts-limits)). La API usa 6 + 2 + 3; con
dos réplicas durante un reemplazo (22), los trabajos (3) y el trabajo de base de datos (6) son 31.

### Una sola dirección

nginx y la API van en la misma réplica y la web llama a `/api`. Sirve la dirección gratuita
`ca-miclub-demo.<entorno>.azurecontainerapps.io`, la CSP y los encabezados son los de
[`frontend/nginx.conf`](../../frontend/nginx.conf) (no hay una segunda copia que mantener) y no suma ningún recurso.
Static Web Apps necesitaría el plan Standard, pago, para enlazar la API
([planes](https://learn.microsoft.com/azure/static-web-apps/plans)). `TRUST_PROXY=2` (ingress y nginx).

### Copias

PostgreSQL guarda copias automáticas 7 días, con restauración a un momento dado; cumple el "hasta un día de
pérdida". `borrar` las elimina: los datos son inventados y se vuelven a cargar.

### GitGuardian

Las dos detecciones "Generic High Entropy Secret" (líneas 153 y 154 de `main.bicep` en el commit `fd4c056`) son los
identificadores **públicos** de los roles integrados *Key Vault Secrets User* y *Key Vault Secrets Officer*
([lista oficial](https://learn.microsoft.com/azure/role-based-access-control/built-in-roles)). No hay nada que
rotar: marcarlas como falso positivo en el panel (siguen en el historial).

## Qué se validó y qué no

**Validado:** `bicep lint` y `build` (0.50.24) sin advertencias; `shellcheck`; y `ensayo-local.sh`: contra
PostgreSQL 16 con un admin no superusuario y 35 conexiones, admin → migraciones → roles → demo dos veces, API +
nginx en la misma red, encabezados y CSP, ingreso con cookie `HttpOnly` y `Secure`, y `dist/jobs.js`.

**Sin verificar hasta publicar:** regiones y cuotas de la suscripción de estudiante; que esa oferta admita
presupuestos; permisos por secreto e `identitySettings` en Azure; la red privada y la zona DNS; TLS contra Azure; el
`public` de un Azure real; la cadena `X-Forwarded-For` (si `TRUST_PROXY` estuviera mal, el límite de intentos
contaría mal la IP); el ingreso OIDC; `stop`/`start` de la app; y los tiempos.
