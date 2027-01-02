# Azure: entorno de demo

**Estado: escrito y ensayado en local. Nunca se desplegó**: no se inició sesión en Azure ni se creó ningún recurso.

Para la muestra de febrero de 2027: datos inventados en [modo demo](../README.md#modo-demo-nube-con-datos-inventados),
una sola copia, dirección gratuita de Azure, tope de **US$ 60** y encendido solo para probar y la semana de la muestra.

## Guía para el dueño

No hace falta instalar nada: los comandos van en **Azure Cloud Shell**.

### Cloud Shell, la primera vez y cada vez

1. En el [portal](https://portal.azure.com), botón `>_` de la barra de arriba, elegí **Bash**. La primera vez pregunta
   por almacenamiento: alcanza **No storage account required** (sesión temporal, sin costo), elegí tu suscripción y
   *Apply*.
2. Una sesión temporal **pierde los archivos** al cerrarse. En cada sesión nueva, antes de cualquier comando:
   ```bash
   [ -d MiClub ] || git clone https://github.com/Joacorodriguezz/MiClub
   cd MiClub && git pull
   ```
   Todos los comandos de esta guía se corren desde esa carpeta.

### Antes (una sola vez)

1. Activá [Azure for Students](https://azure.microsoft.com/free/students/) con el mail de la facultad y anotá en el
   portal **cuánto crédito** tenés y **cuándo vence**.
2. En GitHub: *Settings → Environments → New environment* `azure-demo`:
   - **Required reviewers**: agregate.
   - **Deployment branches and tags**: *Selected branches*, solo `development`.

   El workflow se niega a publicar si falta la aprobación o si el environment admite otra rama. (La alternativa
   *Protected branches only* también vale, siempre que la rama desde la que se publica esté protegida.)
3. Protegé las ramas desde las que se publica (hoy no lo están). *Settings → Rules → Rulesets → New branch ruleset*,
   *Enforcement* **Active**, *Target branches* `development` y `main`, y marcá:
   - **Restrict deletions** y **Block force pushes**;
   - **Require a pull request before merging** (con otra persona disponible, 1 aprobación);
   - **Require status checks to pass** con los jobs de CI.

   Sin esto, cualquiera con permiso de escritura puede subir a `development` el código que después se publica.
4. Integrá este PR a `development` (el workflow manual solo aparece cuando está en la rama por defecto).
5. Comprobá que el repo sigue usando el sujeto OIDC que espera `main.bicep`
   (`githubSubjectPrefix`); si se renombra o se transfiere el repo, cambia:
   ```bash
   gh api repos/Joacorodriguezz/MiClub/actions/oidc/customization/sub --jq .sub_claim_prefix
   ```

### Ensayo corto (una tarde, unas semanas antes; menos de US$ 1)

1. En Cloud Shell:
   ```bash
   MICLUB_ALERT_EMAIL=<tu mail> bash infra/azure/scripts/preparar.sh
   ```
   Tarda unos 15 minutos y pide que escribas `SI`. Se puede repetir si algo se cortó. Si la región rechaza
   PostgreSQL, repetí con `MICLUB_LOCATION=<otra>` y `MICLUB_RG=<otro nombre>`.
2. Copiá las variables que imprime al final en el environment `azure-demo`.
3. En GitHub: *Actions → Desplegar demo en Azure → Run workflow*, escribí `PUBLICAR` y después aprobá
   (*Review deployments*).
4. La dirección aparece en el resumen del workflow. Entrá con `dueno.alerces@demo.miclub.test`. Probá: la franja
   «DEMO», ingresar, ver deudores, importar un Excel, pagar desde la cuenta del socio.
5. Comprobá que **dos redes no compartan el límite de intentos** (`TRUST_PROXY`): en la PC, en «Olvidé mi
   contraseña», pedí 6 veces seguidas en un minuto con mails inventados hasta que dé error. Enseguida, desde el
   teléfono **con datos móviles** (no el mismo wifi), pedilo una vez: tiene que funcionar. Si también da error, no
   publiques y avisá: la API está viendo a todos con la misma IP.
6. En *Cost Management → Cost analysis*, agrupá por **Meter**: no tiene que aparecer **Environment Management**
   (ver [Costo](#costo)).
7. Ese mismo día: `bash infra/azure/scripts/operar.sh borrar` (deja el gasto en cero). Mirá el gasto de nuevo al
   otro día: Azure lo informa con horas de atraso.

### La semana de la muestra

1. **Ocho días antes**: repetí los pasos 1 a 6. Si `borraste` después del ensayo, **reemplazá `AZURE_CLIENT_ID`** (y
   revisá las otras variables) en el environment: la identidad de publicación es nueva. Para mostrar la IA:
   `MICLUB_USAR_IA=true` delante de `preparar.sh`; la clave de DeepSeek **se pide por teclado** (no la escribas en el
   comando).
2. Dejalo **encendido** toda la semana.
3. Mirá el gasto en *Cost Management* cada dos o tres días.
4. **Al otro día de la muestra**: `bash infra/azure/scripts/operar.sh borrar`.

### Cosas que vas a necesitar

Si preparaste con otro grupo, poné `MICLUB_RG=<grupo>` delante de `preparar.sh` y de `operar.sh`, y usalo en vez de
`rg-miclub-demo` abajo.

**Volver a leer la contraseña de las cuentas de demo** (no la pegues en ningún chat):

```bash
VAULT=$(az keyvault list -g rg-miclub-demo --query '[0].name' -o tsv)
az keyvault secret show --vault-name "$VAULT" -n demo-password --query value -o tsv
```

**Ver por qué falló el trabajo de base de datos** (los logs tardan unos minutos en aparecer):

```bash
az containerapp job execution list -g rg-miclub-demo -n caj-miclub-demo-db -o table
WS=$(az monitor log-analytics workspace list -g rg-miclub-demo --query '[0].customerId' -o tsv)
az monitor log-analytics query -w "$WS" -o table --analytics-query "ContainerAppConsoleLogs_CL | where ContainerGroupName_s startswith 'caj-miclub-demo-db' | order by TimeGenerated desc | take 50 | project TimeGenerated, ContainerName_s, Log_s"
# Si no hay nada ahí (no bajó la imagen o no resolvió un secreto), mirar los del sistema:
az monitor log-analytics query -w "$WS" -o table --analytics-query "ContainerAppSystemLogs_CL | where TimeGenerated > ago(2h) | order by TimeGenerated desc | take 50 | project TimeGenerated, Reason_s, Log_s"
```

Para los de la web y la API: el portal, en `ca-miclub-demo` → *Log stream*.

Si Azure dijera que falta registrar un proveedor (`MissingSubscriptionRegistration`):
`az provider register --namespace <el que nombre> --wait` y repetí `preparar.sh`.

## Encender, apagar y borrar

`bash infra/azure/scripts/operar.sh <acción>`

| Acción | Qué hace | La dirección | Para volver |
|---|---|---|---|
| `estado` | Muestra qué hay y las reglas de red de la base | | |
| `pausar` | Detiene la app y la base | se conserva | `reanudar` |
| `borrar` | Muestra qué se va, pide escribir el nombre del grupo y borra grupo, rol, bóveda y presupuesto | se pierde | `preparar.sh`, cambiar `AZURE_CLIENT_ID` y workflow |

`borrar` solo toca un grupo con la etiqueta `proyecto=miclub`. Si el grupo ya no existe (lo borraste desde el
portal), purga las bóvedas `kv-miclub-*` que quedaron borradas y elimina el rol `MiClub publicador …` de ese grupo.

Para publicar una versión nueva la base tiene que estar encendida (`reanudar`): la identidad de GitHub no puede
encenderla. La base detenida **se vuelve a encender sola a los 7 días**
([doc](https://learn.microsoft.com/azure/postgresql/configure-maintain/how-to-stop-server)).

## Costo

> **Una alerta de presupuesto NO corta el gasto.** Azure solo manda un mail, con horas de atraso
> ([doc](https://learn.microsoft.com/azure/cost-management-billing/costs/tutorial-acm-create-budgets)). Si llega una,
> hay que correr a mano `operar.sh pausar` o `operar.sh borrar`.

`preparar.sh` crea un presupuesto de US$ 60 sobre toda la suscripción, con avisos al 25, 50, 75 y 100 % gastado y
otro cuando el pronóstico supera el 100 %.

Precios de lista en dólares, región `eastus2`, sin impuestos, **consultados el 2026-12-28** en la
[Azure Retail Prices API](https://prices.azure.com/api/retail/prices) (oficial). Son estimaciones: nunca se desplegó.

| Recurso | Precio de lista | Encendido (mes) | Pausado (mes) |
|---|---|---:|---:|
| PostgreSQL B1ms, cómputo | 0,017/h | 12,41 | 0 |
| PostgreSQL, 32 GB de disco | 0,115/GB/mes | 3,68 | 3,68 |
| Container Registry Basic | 0,1666/día | 5,00 | 5,00 |
| Container Apps, 0,5 vCPU y 1 GiB siempre encendidos | vCPU 0,000024/s activa y 0,000003/s ociosa; GiB 0,000003/s | 10 a 34 | 0 |
| Trabajos, Log Analytics (tope 0,1 GB/día), Key Vault, tráfico | dentro de lo gratuito o centavos | ~0 | ~0 |
| **Total por mes** | | **31 a 55** | **9** |

El rango de Container Apps va de ociosa a activa todo el tiempo. El cupo gratuito mensual (180.000 vCPU-s y 360.000
GiB-s, [doc](https://learn.microsoft.com/azure/container-apps/billing)) cubre los primeros 4 días de cada mes.

| Escenario | Estimado |
|---|---:|
| **10 días** encendido | **US$ 9 a 15** |
| **60 días** seguidos encendido | **US$ 62 a 109: supera los US$ 60** |
| **Pausado**, por mes (por día, 0,29) | **US$ 9** |
| Borrado | US$ 0 |

**Plan hasta la muestra:** ensayo de una tarde y borrar (menos de US$ 1) más 8 días encendido (US$ 7 a 11) =
**US$ 8 a 12**. Lo que rompe el tope es dejarlo encendido dos meses. Si en vez de borrar lo dejás pausado desde el
ensayo, suma US$ 9 por mes (y hay que volver a pausar la base cada 7 días).

**Medidor «Environment Management» (0,10/h, unos US$ 73/mes).** Según la
[documentación de cobro](https://learn.microsoft.com/azure/container-apps/billing) es de planes Dedicated, private
endpoints y mantenimiento planificado, que acá no se usan. Como con él no alcanza el tope, **miralo en el ensayo**; si
aparece, `borrar` y avisar.

## Cómo está armado

```
Internet ── HTTPS ── ingress de Container Apps (entorno sin red propia)
                        └─ una réplica:  nginx (web, :80)  ──/api──  API (:3000, sin acceso desde afuera)
Trabajos: caj-*-db (manual: admin → migraciones → roles → demo) · caj-*-jobs (cada 15 min)
PostgreSQL 16 Flexible Server B1ms: dirección pública, TLS obligatorio, firewall «servicios de Azure»
Key Vault · Container Registry · Log Analytics
```

| Archivo | Qué es | Quién lo corre |
|---|---|---|
| `main.bicep` + `modules/` | Logs, registro, bóveda, entorno, identidades, permisos y base | El dueño (`preparar.sh`) |
| `budget.bicep` | Presupuesto y alertas | El dueño (`preparar.sh`) |
| `apps.bicep` | Web + API y trabajos | GitHub Actions, con aprobación |
| `db/` | Imagen con `psql`, `admin.sql`, `db-roles.sql` y `limits.sql` | El trabajo de base de datos |
| `scripts/ensayo-local.sh` | La misma secuencia en Docker | Cualquiera, y `infra-ci.yml` |

### Red de la base: el riesgo

La base tiene dirección pública con **una sola regla de firewall, «servicios de Azure» (`0.0.0.0`)**: ninguna otra IP
de Internet puede conectarse, pero **esa regla admite conexiones desde cualquier recurso de Azure, también de
suscripciones de otros clientes**. Lo que los frena es la contraseña (larga y generada), con TLS obligatorio y
certificado verificado por todos los clientes, y un límite de conexiones por rol.

**Vale solo para la demo con datos inventados. Con clubes reales, la base va en red privada** (lo que implica un
balanceador y dos IP públicas, unos US$ 26 por mes). No agregues reglas desde el portal; `operar.sh estado` las lista.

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
| `app-encryption-key-previous` (solo al cambiar la clave) | ✔ | ✔ | |

La persona dueña tiene *Key Vault Secrets Officer* para cargar los secretos. Verificar después de `preparar.sh` (no
debe aparecer ninguna identidad `id-miclub-*` con alcance igual a la bóveda):

```bash
az role assignment list --all --query "[?contains(scope,'Microsoft.KeyVault')].{quien:principalName,rol:roleDefinitionName,alcance:scope}" -o table
```

### Cambiar la clave de cifrado

Qué cifra y por qué se esperan 90 días: [README de pagos](../../backend/src/modules/payments/README.md#rotar-app_encryption_key).
**El orden importa:** Azure toma solo los valores nuevos de la bóveda (hasta 30 minutos), así que la app tiene que
poder leer la clave anterior *antes* de que exista la nueva.

```bash
VAULT=$(az keyvault list -g rg-miclub-demo --query '[0].name' -o tsv)
# 1. Guardar la clave actual como anterior (no se muestra).
az keyvault secret show --vault-name "$VAULT" -n app-encryption-key --query value -o tsv | tr -d '\r\n' \
  | az keyvault secret set --vault-name "$VAULT" -n app-encryption-key-previous --file /dev/stdin --encoding utf-8 -o none
# 2. Dar permiso para leerla.
MICLUB_ALERT_EMAIL=<tu mail> MICLUB_ROTAR_CLAVE=true bash infra/azure/scripts/preparar.sh
```

3. En el environment `azure-demo`, `MICLUB_ROTAR_CLAVE = true`, y publicar. Con la IA encendida, el paso 2 lleva también
   `MICLUB_USAR_IA=true`.
4. Recién ahora, la clave nueva:

   ```bash
   openssl rand -base64 32 | tr -d '\n' \
     | az keyvault secret set --vault-name "$VAULT" -n app-encryption-key --file /dev/stdin --encoding utf-8 -o none
   ```

5. Pasada una hora, mirar el log de `caj-miclub-demo-jobs`: cada corrida vuelve a cifrar lo que falte. No seguir mientras
   diga «Quedan … cuentas sin pasar».
6. A los 90 días (o enseguida, si la clave se filtró): `MICLUB_ROTAR_CLAVE = false` y publicar. El secreto anterior puede
   quedar en la bóveda; el próximo cambio lo pisa.

### Qué puede hacer GitHub Actions

La identidad de publicación (`*-deploy`, OIDC solo desde el environment `azure-demo`) tiene un **rol a medida**
(`MiClub publicador …`, en `main.bicep`) y *Managed Identity Operator* sobre las tres identidades de ejecución.

- **Puede:** subir imágenes, desplegar la app y los trabajos, iniciarlos y leer el estado.
- **No puede de forma directa:** dar permisos, escribir credenciales federadas, identidades, PostgreSQL ni Key Vault,
  leer la bóveda, pedir los secretos de la app o los trabajos (`listSecrets`) ni abrir una consola en un contenedor.
- **Sí puede de forma indirecta, y no se puede evitar:** quien publica puede **crear un trabajo o una app con
  `id-admin`** (o `id-api`, `id-jobs`), y el código que corra ahí **lee sus secretos, incluida la clave de
  administración de la base**. Puede sacarlos fuera de Azure y **dejar algo corriendo después** de la aprobación. El
  motivo: las migraciones corren con la clave del dueño de las tablas y publicar ese trabajo exige poder asignarle la
  identidad. Por eso lo que de verdad protege es la aprobación de una persona y las ramas protegidas.

#### Antes de aprobar una publicación

- El commit que muestra la ejecución es el de `development` que esperás, entró por PR revisado y tiene el CI verde.
- Mirá qué cambió desde la última publicación, sobre todo `.github/workflows/`, `infra/azure/`, los `Dockerfile`,
  `package.json` y `package-lock.json` (dependencias y scripts de instalación), `backend/prisma/` y `backend/src/seed/`.
- Nada que mande datos o variables de entorno a una dirección externa, ni recursos o trabajos nuevos.
- Si no lanzaste vos la ejecución y no sabés por qué está, rechazala.

Después de publicar, `operar.sh estado` solo debería listar `ca-miclub-demo`, `caj-miclub-demo-db` y
`caj-miclub-demo-jobs` como aplicaciones y trabajos.

**Después de la muestra, `operar.sh borrar`**: elimina la base, la bóveda, las identidades y todo lo que haya quedado
corriendo, así que las claves copiadas dejan de servir. **La de DeepSeek no**: es de otro servicio; revocala también
en su panel.

### Roles de la base

`miclubadmin` (de Azure, no superusuario) solo crea `miclub_owner` y la base. `miclub_owner` (sin `SUPERUSER` ni
`BYPASSRLS`) es dueño de las tablas y corre las migraciones y `db-roles.sql`, que crea `miclub_runtime` (miembro de
`miclub_app` y `miclub_member`) y `miclub_auth`. La API solo recibe los dos últimos.

B1ms admite 35 conexiones de usuario
([doc](https://learn.microsoft.com/azure/postgresql/configure-maintain/concepts-limits)). Límites por rol
(`db/admin.sql` y `db/limits.sql`): `miclub_runtime` 22, `miclub_auth` 9, `miclub_owner` 3.

### Una sola dirección

nginx y la API van en la misma réplica y la web llama a `/api`. Sirve la dirección gratuita
`ca-miclub-demo.<entorno>.azurecontainerapps.io`, la CSP y los encabezados son los de
[`frontend/nginx.conf`](../../frontend/nginx.conf) (no hay una segunda copia que mantener) y no suma ningún recurso.
Static Web Apps necesitaría el plan Standard, pago, para enlazar la API
([planes](https://learn.microsoft.com/azure/static-web-apps/plans)). `TRUST_PROXY=2` (ingress y nginx).

La franja «Demo: datos inventados, no se cobra nada» aparece en todas las pantallas solo si el servidor dice que está
en modo demo (`demo` en `/api/health`).

La variable opcional `SUPPORT_CONTACT` del repositorio en GitHub (`supportContact` en `apps.bicep`) define el contacto de soporte que muestra la app (mail, teléfono o web); no pongas un correo personal.

### Copias

PostgreSQL guarda copias automáticas 7 días, con restauración a un momento dado; cumple el "hasta un día de
pérdida". `borrar` las elimina: los datos son inventados y se vuelven a cargar.

### GitGuardian

Las dos detecciones "Generic High Entropy Secret" (líneas 153 y 154 de `main.bicep` en el commit `fd4c056`) son los
identificadores **públicos** de los roles integrados *Key Vault Secrets User* y *Key Vault Secrets Officer*
([lista oficial](https://learn.microsoft.com/azure/role-based-access-control/built-in-roles)). No hay nada que
rotar: marcarlas como falso positivo en el panel (siguen en el historial).

## Qué se validó y qué no

**Validado en local:** `bicep lint` y `build` (0.50.24) sin advertencias; `shellcheck` y `actionlint`; y
`ensayo-local.sh`: contra PostgreSQL 16 con un admin no superusuario, 35 conexiones y TLS obligatorio con una
autoridad propia, admin → migraciones → roles → demo dos veces; Prisma, `psql` y node-postgres rechazan un
certificado que no pueden verificar; límites por rol; API + nginx, encabezados y CSP, modo demo, ingreso con cookie
`HttpOnly` y `Secure`, límite por IP separado entre dos visitantes, y `dist/jobs.js`. `preparar.sh` dos veces y los
caminos de `operar.sh borrar` se recorrieron con un `az` de mentira.

**Sin verificar hasta publicar:** regiones y cuotas de la suscripción de estudiante; que esa oferta admita
presupuestos y roles a medida; **que el rol a medida alcance** para publicar (si falta una acción, el error la
nombra); permisos por secreto e `identitySettings`; la regla de firewall y el certificado real de Azure; la cadena
`X-Forwarded-For` del ingress real; el ingreso OIDC; `stop`/`start` de la app; los medidores de costo y los tiempos.
