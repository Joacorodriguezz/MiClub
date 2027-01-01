// Los valores llegan por variables de entorno (las arma scripts/preparar.sh). Acá no hay datos ni secretos.
using 'main.bicep'

param location = readEnvironmentVariable('MICLUB_LOCATION', 'eastus2')
param ownerPrincipalId = readEnvironmentVariable('MICLUB_OWNER_OBJECT_ID')
param withData = readEnvironmentVariable('MICLUB_WITH_DATA', 'false') == 'true'
param useAi = readEnvironmentVariable('MICLUB_USAR_IA', 'false') == 'true'
param rotateKey = readEnvironmentVariable('MICLUB_ROTAR_CLAVE', 'false') == 'true'
param postgresAdminPassword = readEnvironmentVariable('MICLUB_PG_ADMIN_PASSWORD', '')
