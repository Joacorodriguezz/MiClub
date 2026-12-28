#!/usr/bin/env bash
# Encender, pausar y borrar la demo. Uso:  bash infra/azure/scripts/operar.sh <acción>
#
#   estado    qué hay, qué está corriendo y qué reglas de red tiene la base
#   pausar    detiene la app y la base; la dirección web se conserva (~US$ 0,30 por día)
#   reanudar  vuelve de una pausa
#   borrar    elimina TODO, datos incluidos: US$ 0. Pide escribir el nombre del grupo
#
# Si preparaste con otro grupo: MICLUB_RG=<grupo> bash infra/azure/scripts/operar.sh <acción>
set -euo pipefail

RG="${MICLUB_RG:-rg-miclub-demo}"
APP=ca-miclub-demo
CRON=caj-miclub-demo-jobs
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
  echo "Base detenida. Azure la vuelve a encender sola a los 7 días: volvé a detenerla o borrá todo."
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
    server="$(db)"
    if [ -n "$server" ]; then
      echo "Base: $(db_state "$server")"
      echo "Reglas de red de la base (tiene que haber UNA, 0.0.0.0):"
      az postgres flexible-server firewall-rule list -g "$RG" -n "$server" -o table
    fi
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
    [ -n "$server" ] || { echo "No hay ninguna base en $RG: corré primero infra/azure/scripts/preparar.sh (con MICLUB_RG si usaste otro grupo)." >&2; exit 1; }
    [ "$(db_state "$server")" = "Ready" ] || az postgres flexible-server start -g "$RG" -n "$server" -o none
    app_action start
    exists Microsoft.App/containerApps "$APP" || echo "No hay app publicada: corré el workflow \"Desplegar demo en Azure\"."
    ;;
  borrar)
    budget_url="https://management.azure.com/subscriptions/$SUB/providers/Microsoft.Consumption/budgets/budget-miclub-demo?api-version=2023-11-01"
    confirm() {
      read -r -p "$1 Escribí el nombre del grupo ($RG) para confirmar: " ok
      [ "$ok" = "$RG" ] || { echo "Cancelado."; exit 1; }
    }
    deleted_vaults() {
      az keyvault list-deleted --resource-type vault -o tsv \
        --query "[?starts_with(name,'kv-miclub-') && contains(properties.vaultId,'/resourceGroups/$RG/')].name"
    }
    purge() { local v; for v in "$@"; do az keyvault purge -n "$v" -o none; echo "Bóveda $v purgada."; done; }
    # Roles a medida que quedaron de un grupo borrado a mano. Son nuestros solo si coinciden el nombre,
    # la descripción y que su ÚNICO alcance sea este grupo.
    orphan_roles() {
      local scope="/subscriptions/$SUB/resourceGroups/$RG"
      az rest --method get \
        --url "https://management.azure.com/subscriptions/$SUB/providers/Microsoft.Authorization/roleDefinitions?api-version=2022-04-01&\$filter=atScopeAndBelow()" \
        --query "value[?properties.type=='CustomRole' && starts_with(properties.roleName,'MiClub publicador ') && starts_with(properties.description,'Publicar la demo de MiClub') && length(properties.assignableScopes)==\`1\` && properties.assignableScopes[0]=='$scope'].name" \
        -o tsv
    }
    delete_orphan_role() { # guid
      local path="providers/Microsoft.Authorization/roleDefinitions/$1?api-version=2022-04-01"
      az rest --method delete --url "https://management.azure.com/subscriptions/$SUB/resourceGroups/$RG/$path" -o none \
        || az rest --method delete --url "https://management.azure.com/subscriptions/$SUB/$path" -o none \
        || { echo "AVISO: borrá a mano el rol \"MiClub publicador\" (Suscripción > Control de acceso > Roles)." >&2; return 0; }
      echo "Rol a medida $1 eliminado."
    }
    if [ "$(az group exists -n "$RG")" = "true" ]; then
      [ "$(az group show -n "$RG" --query tags.proyecto -o tsv)" = "miclub" ] \
        || { echo "El grupo $RG no tiene la etiqueta proyecto=miclub: no es de MiClub, no se borra." >&2; exit 1; }
      echo "Se va a borrar el grupo $RG con todo esto, datos incluidos:"
      az resource list -g "$RG" --query '[].{nombre:name,tipo:type}' -o table
      echo "Además: el rol a medida, el presupuesto budget-miclub-demo y la bóveda borrada (purga)."
      vaults="$(az resource list -g "$RG" --resource-type Microsoft.KeyVault/vaults --query "[?starts_with(name,'kv-miclub-')].name" -o tsv)"
      confirm "No se puede deshacer."
      scope="/subscriptions/$SUB/resourceGroups/$RG"
      role="$(az role definition list --custom-role-only true --scope "$scope" --query "[?starts_with(roleName,'MiClub publicador ')].roleName | [0]" -o tsv)"
      if [ -n "$role" ]; then
        az role assignment delete --role "$role" --scope "$scope" -o none || true
        az role definition delete --name "$role" --scope "$scope" -o none \
          || echo "AVISO: borrá a mano el rol \"$role\" (Suscripción > Control de acceso > Roles)." >&2
      fi
      az group delete -n "$RG" --yes
      # shellcheck disable=SC2086 # son nombres sin espacios, uno por palabra
      purge $vaults
    else
      vaults="$(deleted_vaults)"
      echo "El grupo $RG no existe. Bóvedas borradas sin purgar: ${vaults:-ninguna}."
      roles="$(orphan_roles)"
      echo "Roles a medida de MiClub que quedaron de ese grupo: ${roles:-ninguno}."
      echo "Se purgan las bóvedas y se borran esos roles y el presupuesto budget-miclub-demo."
      confirm "No se puede deshacer."
      # shellcheck disable=SC2086
      purge $vaults
      for role in $roles; do delete_orphan_role "$role"; done
    fi
    if az rest --method get --url "$budget_url" -o none 2>/dev/null; then
      az rest --method delete --url "$budget_url" -o none
    fi
    echo "Borrado."
    ;;
  *)
    sed -n '2,9p' "$0"
    exit 1
    ;;
esac
