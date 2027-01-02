#!/usr/bin/env bash
# Prepara Azure UNA vez (se puede repetir sin romper nada). La corre el dueño, en Azure Cloud Shell
# (Bash) o en su máquina con `az login` hecho:
#
#   MICLUB_ALERT_EMAIL=<tu mail> bash infra/azure/scripts/preparar.sh
#
# Opcionales: MICLUB_RG (rg-miclub-demo), MICLUB_LOCATION (eastus2),
#             MICLUB_USAR_IA=true (la clave de DeepSeek se pide sin mostrarla; nunca como argumento),
#             MICLUB_ROTAR_CLAVE=true (solo al cambiar la clave de cifrado: ver README).
# No imprime ni guarda secretos fuera de Key Vault.
set -euo pipefail
cd "$(dirname "$0")/.."

: "${MICLUB_ALERT_EMAIL:?Falta MICLUB_ALERT_EMAIL (el mail que recibe las alertas de gasto)}"
export MICLUB_ALERT_EMAIL
export MICLUB_LOCATION="${MICLUB_LOCATION:-eastus2}"
export MICLUB_USAR_IA="${MICLUB_USAR_IA:-false}"
export MICLUB_ROTAR_CLAVE="${MICLUB_ROTAR_CLAVE:-false}"
RG="${MICLUB_RG:-rg-miclub-demo}"

SUB="$(az account show --query id -o tsv)" || { echo "Corré primero: az login" >&2; exit 1; }
MICLUB_OWNER_OBJECT_ID="$(az ad signed-in-user show --query id -o tsv)"
export MICLUB_OWNER_OBJECT_ID

echo "Suscripción: $(az account show --query name -o tsv)  ·  grupo: $RG  ·  región: $MICLUB_LOCATION"
read -r -p "Esto CREA recursos que cuestan dinero. Escribí SI para seguir: " ok
[ "$ok" = "SI" ] || { echo "Cancelado."; exit 1; }

echo "== Registrando proveedores (la primera vez tarda unos minutos)"
for p in Microsoft.App Microsoft.ContainerRegistry Microsoft.DBforPostgreSQL Microsoft.KeyVault \
         Microsoft.ManagedIdentity Microsoft.OperationalInsights Microsoft.Consumption; do
  az provider register --namespace "$p" --wait -o none
done
# Etiqueta proyecto=miclub: operar.sh solo borra grupos que la tengan. Un grupo ajeno no se toca.
if [ "$(az group exists -n "$RG")" = "true" ]; then
  [ "$(az group show -n "$RG" --query tags.proyecto -o tsv)" = "miclub" ] \
    || { echo "El grupo $RG ya existe y no tiene la etiqueta proyecto=miclub: usá otro (MICLUB_RG)." >&2; exit 1; }
else
  az group create -n "$RG" -l "$MICLUB_LOCATION" --tags proyecto=miclub -o none
fi

# El presupuesto va primero: que las alertas existan antes que el gasto.
budget_url="https://management.azure.com/subscriptions/$SUB/providers/Microsoft.Consumption/budgets/budget-miclub-demo?api-version=2023-11-01"
if az rest --method get --url "$budget_url" -o none 2>/dev/null; then
  echo "== El presupuesto ya existe"
else
  echo "== Presupuesto y alertas"
  if ! az deployment sub create -n miclub-presupuesto -l "$MICLUB_LOCATION" -p budget.bicepparam -o none; then
    [ "${MICLUB_SIN_PRESUPUESTO:-}" = "si" ] || {
      echo "No se pudo crear el presupuesto. Crealo a mano en el portal (README) y repetí con MICLUB_SIN_PRESUPUESTO=si" >&2
      exit 1
    }
    echo "AVISO: seguís SIN alertas automáticas de gasto." >&2
  fi
fi

# Con la base detenida (operar.sh), volver a desplegarla falla.
server="$(az resource list -g "$RG" --resource-type Microsoft.DBforPostgreSQL/flexibleServers --query '[0].name' -o tsv)"
if [ -n "$server" ] && [ "$(az postgres flexible-server show -g "$RG" -n "$server" --query state -o tsv)" = "Stopped" ]; then
  az postgres flexible-server start -g "$RG" -n "$server" -o none
fi

echo "== Registro, bóveda, entorno e identidades"
MICLUB_WITH_DATA=false az deployment group create -g "$RG" -n miclub-base -p main.bicepparam -o none
output() { az deployment group show -g "$RG" -n "$1" --query "properties.outputs.$2.value" -o tsv; }
VAULT="$(output miclub-base keyVaultName)"
PG_HOST="$(output miclub-base postgresServerName).postgres.database.azure.com"

echo "== Secretos en $VAULT (los que ya existen no se tocan)"
# El permiso recién asignado puede tardar unos minutos en valer.
for i in $(seq 1 30); do
  existing="$(az keyvault secret list --vault-name "$VAULT" --query '[].name' -o tsv 2>/dev/null)" && break
  [ "$i" = 30 ] && { echo "Todavía no hay permiso sobre la bóveda. Repetí en unos minutos." >&2; exit 1; }
  sleep 20
done

has() { grep -qx "$1" <<<"$existing"; }
put() { # nombre valor
  has "$1" && return 0
  printf %s "$2" | az keyvault secret set --vault-name "$VAULT" -n "$1" --file /dev/stdin --encoding utf-8 -o none
}
get() { az keyvault secret show --vault-name "$VAULT" -n "$1" --query value -o tsv; }
# Mayúscula, minúscula, número y símbolo (lo exige Azure), y sin caracteres que rompan una URL.
password() { printf 'Mc-%s' "$(openssl rand -hex "${1:-24}")"; }

put pg-admin-password "$(password)"
put pg-owner-password "$(password)"
put pg-runtime-password "$(password)"
put pg-auth-password "$(password)"
put better-auth-secret "$(openssl rand -base64 48 | tr -d '\n')"
put app-encryption-key "$(openssl rand -base64 32 | tr -d '\n')"
put demo-password "$(password 8)"
# Las tres verifican el certificado del servidor (el CLI de Prisma con sslaccept=strict).
put owner-database-url "postgresql://miclub_owner:$(get pg-owner-password)@$PG_HOST:5432/miclub?sslmode=require&sslaccept=strict"
put runtime-database-url "postgresql://miclub_runtime:$(get pg-runtime-password)@$PG_HOST:5432/miclub?sslmode=verify-full"
put auth-database-url "postgresql://miclub_auth:$(get pg-auth-password)@$PG_HOST:5432/miclub?sslmode=verify-full"
if [ "$MICLUB_USAR_IA" = "true" ] && ! has deepseek-api-key; then
  # Se pide por teclado: así no queda en el historial ni en la lista de procesos.
  read -r -s -p "Clave de DeepSeek (no se muestra): " deepseek_key; echo
  [ -n "$deepseek_key" ] || { echo "Sin clave no se puede encender la IA." >&2; exit 1; }
  put deepseek-api-key "$deepseek_key"
  unset deepseek_key
fi
if [ "$MICLUB_ROTAR_CLAVE" = "true" ] && ! has app-encryption-key-previous; then
  echo "Falta app-encryption-key-previous en la bóveda: seguí «Cambiar la clave de cifrado» del README." >&2; exit 1
fi

echo "== PostgreSQL y permisos por secreto (unos 10 minutos)"
MICLUB_WITH_DATA=true MICLUB_PG_ADMIN_PASSWORD="$(get pg-admin-password)" \
  az deployment group create -g "$RG" -n miclub-datos -p main.bicepparam -o none

cat <<FIN

Listo. En GitHub: Settings > Environments > azure-demo
  1. Required reviewers: agregate. Deployment branches: solo development.
     (Las dos cosas son obligatorias: sin ellas el workflow se niega a publicar.)
  2. Environment variables (no son secretos):
       AZURE_CLIENT_ID        = $(output miclub-datos deployClientId)
       AZURE_TENANT_ID        = $(az account show --query tenantId -o tsv)
       AZURE_SUBSCRIPTION_ID  = $SUB
       AZURE_RESOURCE_GROUP   = $RG
       MICLUB_USAR_IA         = $MICLUB_USAR_IA
       MICLUB_ROTAR_CLAVE     = $MICLUB_ROTAR_CLAVE

La contraseña de las cuentas de demo (no la pegues en ningún chat):
  az keyvault secret show --vault-name $VAULT -n demo-password --query value -o tsv

La base ya está ENCENDIDA y cuesta por hora. Si no vas a publicar ahora:
  bash infra/azure/scripts/operar.sh pausar
FIN
