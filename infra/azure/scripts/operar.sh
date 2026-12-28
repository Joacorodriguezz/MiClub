#!/usr/bin/env bash
# Encender, apagar y borrar la demo. Uso:  bash infra/azure/scripts/operar.sh <acción>
#
#   estado    qué hay y qué está corriendo
#   pausar    detiene la app y la base; la dirección web se conserva (sigue costando ~US$ 1,15 por día)
#   reanudar  vuelve de una pausa
#   apagar    además borra el entorno (balanceador e IPs): ~US$ 0,30 por día. La dirección CAMBIA
#             y para volver se corre el workflow "Desplegar demo en Azure"
#   borrar    elimina TODO, datos incluidos: US$ 0
set -euo pipefail

RG="${MICLUB_RG:-rg-miclub-demo}"
APP=ca-miclub-demo
CRON=caj-miclub-demo-jobs
DB_JOB=caj-miclub-demo-db
ENVIRONMENT=cae-miclub-demo
SUB="$(az account show --query id -o tsv)"
az config set extension.use_dynamic_install=yes_without_prompt -o none 2>/dev/null
APP_URL="https://management.azure.com/subscriptions/$SUB/resourceGroups/$RG/providers/Microsoft.App/containerApps/$APP"

first() { az resource list -g "$RG" --resource-type "$1" --query '[0].name' -o tsv; }
exists() { [ -n "$(az resource list -g "$RG" --resource-type "$1" --query "[?name=='$2'].name" -o tsv)" ]; }
db() { first Microsoft.DBforPostgreSQL/flexibleServers; }
db_state() { az postgres flexible-server show -g "$RG" -n "$1" --query state -o tsv; }
db_stop() {
  local server; server="$(db)"; [ -n "$server" ] || return 0
  [ "$(db_state "$server")" = "Stopped" ] || az postgres flexible-server stop -g "$RG" -n "$server" -o none
  echo "Base detenida. Azure la vuelve a encender sola a los 7 días: volvé a apagarla o borrá todo."
}
app_action() { # start | stop
  exists Microsoft.App/containerApps "$APP" || return 0
  az rest --method post --url "$APP_URL/$1?api-version=2025-01-01" -o none
}
delete_job() {
  if exists Microsoft.App/jobs "$1"; then az containerapp job delete -g "$RG" -n "$1" --yes -o none; fi
}

case "${1:-}" in
  estado)
    az resource list -g "$RG" --query '[].{nombre:name,tipo:type}' -o table
    server="$(db)"; [ -z "$server" ] || echo "Base: $(db_state "$server")"
    if exists Microsoft.App/containerApps "$APP"; then
      az rest --method get --url "$APP_URL?api-version=2025-01-01" \
        --query '{estado:properties.runningStatus,direccion:properties.configuration.ingress.fqdn}' -o table
    fi
    ;;
  pausar)
    app_action stop
    delete_job "$CRON" # lo vuelve a crear la próxima publicación; la API ya concilia sola
    db_stop
    ;;
  reanudar)
    server="$(db)"
    [ "$(db_state "$server")" = "Ready" ] || az postgres flexible-server start -g "$RG" -n "$server" -o none
    app_action start
    exists Microsoft.App/containerApps "$APP" || echo "No hay app publicada: corré el workflow \"Desplegar demo en Azure\"."
    ;;
  apagar)
    if exists Microsoft.App/containerApps "$APP"; then az containerapp delete -g "$RG" -n "$APP" --yes -o none; fi
    delete_job "$CRON"
    delete_job "$DB_JOB"
    if exists Microsoft.App/managedEnvironments "$ENVIRONMENT"; then
      az containerapp env delete -g "$RG" -n "$ENVIRONMENT" --yes -o none
    fi
    db_stop
    ;;
  borrar)
    vault="$(first Microsoft.KeyVault/vaults)"
    read -r -p "Se borra TODO ($RG), datos incluidos. Escribí el nombre del grupo para confirmar: " ok
    [ "$ok" = "$RG" ] || { echo "Cancelado."; exit 1; }
    az group delete -n "$RG" --yes
    [ -z "$vault" ] || az keyvault purge -n "$vault" -o none
    az rest --method delete --url "https://management.azure.com/subscriptions/$SUB/providers/Microsoft.Consumption/budgets/budget-miclub-demo?api-version=2023-11-01" -o none || true
    echo "Borrado. Comprobá en el portal que no quede ningún grupo que empiece con ME_."
    ;;
  *)
    sed -n '2,11p' "$0"
    exit 1
    ;;
esac
