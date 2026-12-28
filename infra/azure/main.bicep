// MiClub: base del entorno de DEMO en Azure (TPI, Ingeniería de Software en la Nube).
//
// La corre EL DUEÑO con scripts/preparar.sh, una vez. Crea lo que no cambia con cada publicación:
// red, registro, bóveda, identidades con sus permisos y la base. La aplicación va en apps.bicep,
// que es lo único que despliega GitHub Actions (así el pipeline no necesita poder dar permisos).
//
// Dos pasadas, ambas en preparar.sh:
//   1. withData=false  red, registro, bóveda, identidades.
//   2. withData=true   PostgreSQL y permiso de lectura por secreto (los secretos ya tienen que existir).

import { adminSecretNames, aiSecretName, apiSecretNames, jobsSecretNames, resourceNames } from 'modules/names.bicep'

targetScope = 'resourceGroup'

@description('Región. Las suscripciones de estudiante restringen regiones: usar una que el portal permita para PostgreSQL.')
param location string = resourceGroup().location

@minLength(2)
@maxLength(8)
param namePrefix string = 'miclub'

param environmentName string = 'demo'

@description('Object ID de la persona que carga los secretos (az ad signed-in-user show).')
param ownerPrincipalId string

@description('Repositorio de GitHub autorizado a publicar, como dueño/repo.')
param githubRepository string = 'Joacorodriguezz/MiClub'

@description('Environment de GitHub con aprobación obligatoria. Solo ese puede publicar.')
param githubEnvironment string = 'azure-demo'

@description('Segunda pasada: crea PostgreSQL y da lectura de cada secreto a quien lo usa.')
param withData bool = false

@description('Si se enciende la IA (DeepSeek), la API y los trabajos leen además su clave.')
param useAi bool = false

@secure()
@description('Contraseña del admin de PostgreSQL. Solo en la segunda pasada; preparar.sh la toma de Key Vault.')
param postgresAdminPassword string = ''

param postgresAdminLogin string = 'miclubadmin'

var suffix = take(uniqueString(resourceGroup().id), 6)
var names = resourceNames(namePrefix, environmentName, suffix)
var tags = {
  proyecto: 'miclub'
  ambiente: environmentName
  proposito: 'demo-tpi'
}

// Identificadores PÚBLICOS de roles integrados de Azure, iguales en todas las suscripciones del mundo.
// No son secretos ni dan acceso por sí solos (GitGuardian los marca como "alta entropía": falso positivo).
// https://learn.microsoft.com/azure/role-based-access-control/built-in-roles
var builtInRole = {
  acrPull: '7f951dda-4ed3-4680-a7ca-43fe172d538d' // AcrPull
  vaultRead: '4633458b-17de-408a-b874-0445c86b69e6' // Key Vault Secrets User
  vaultWrite: 'b86a8fe4-44ce-4948-aee5-eccb2c155cd7' // Key Vault Secrets Officer
  contributor: 'b24988ac-6180-42a0-ab88-20f7382dd24c' // Contributor
}

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: names.logs
  location: location
  tags: tags
  properties: {
    sku: {
      name: 'PerGB2018'
    }
    retentionInDays: 30
    workspaceCapping: {
      dailyQuotaGb: json('0.1') // unos 3 GB por mes, dentro de los 5 GB sin cargo
    }
  }
}

// La base es privada: solo se llega desde la VNet. Ojo con el costo (README): un entorno de
// Container Apps en VNet propia cobra un balanceador y dos IP públicas mientras EXISTE.
resource vnet 'Microsoft.Network/virtualNetworks@2024-01-01' = {
  name: names.vnet
  location: location
  tags: tags
  properties: {
    addressSpace: {
      addressPrefixes: [ '10.20.0.0/16' ]
    }
    subnets: [
      {
        name: 'snet-aca'
        properties: {
          addressPrefix: '10.20.0.0/26'
          delegations: [
            {
              name: 'aca'
              properties: {
                serviceName: 'Microsoft.App/environments'
              }
            }
          ]
        }
      }
      {
        name: 'snet-pg'
        properties: {
          addressPrefix: '10.20.1.0/27'
          delegations: [
            {
              name: 'pg'
              properties: {
                serviceName: 'Microsoft.DBforPostgreSQL/flexibleServers'
              }
            }
          ]
        }
      }
    ]
  }
}

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: names.registry
  location: location
  tags: tags
  sku: {
    name: 'Basic'
  }
  properties: {
    adminUserEnabled: false // se baja por identidad, sin usuario ni clave
  }
}

resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: names.vault
  location: location
  tags: tags
  properties: {
    tenantId: subscription().tenantId
    sku: {
      family: 'A'
      name: 'standard'
    }
    enableRbacAuthorization: true
    // Ninguna plantilla puede leer secretos de la bóveda (getSecret queda deshabilitado).
    enabledForTemplateDeployment: false
    enableSoftDelete: true
    softDeleteRetentionInDays: 7
    // Sin purge protection a propósito: la demo es descartable y tiene que poder borrarse entera.
  }
}

// ---------------------------------------------------------------- identidades

resource idApi 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: names.identityApi
  location: location
  tags: tags
}

resource idJobs 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: names.identityJobs
  location: location
  tags: tags
}

resource idAdmin 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: names.identityAdmin
  location: location
  tags: tags
}

// Con la que entra GitHub Actions (OIDC): sin claves guardadas en ningún lado.
resource idDeploy 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: names.identityDeploy
  location: location
  tags: tags

  resource github 'federatedIdentityCredentials' = {
    name: 'github-environment'
    properties: {
      issuer: 'https://token.actions.githubusercontent.com'
      subject: 'repo:${githubRepository}:environment:${githubEnvironment}'
      audiences: [ 'api://AzureADTokenExchange' ]
    }
  }
}

// Contributor sobre ESTE grupo: publica imágenes y la aplicación, pero no puede dar permisos ni
// leer secretos directamente. Igual puede publicar código que corra con las identidades de arriba:
// por eso cada publicación exige la aprobación de una persona.
resource deployContributor 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(resourceGroup().id, names.identityDeploy, builtInRole.contributor)
  properties: {
    principalId: idDeploy.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', builtInRole.contributor)
  }
}

var pullers = [ names.identityApi, names.identityJobs, names.identityAdmin ]

resource acrPull 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for (identity, i) in pullers: {
  name: guid(registry.id, identity, builtInRole.acrPull)
  scope: registry
  properties: {
    principalId: [ idApi.properties.principalId, idJobs.properties.principalId, idAdmin.properties.principalId ][i]
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', builtInRole.acrPull)
  }
}]

// Única asignación sobre la bóveda entera: la persona dueña, para cargar y rotar secretos.
resource ownerVaultWrite 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(vault.id, ownerPrincipalId, builtInRole.vaultWrite)
  scope: vault
  properties: {
    principalId: ownerPrincipalId
    principalType: 'User'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', builtInRole.vaultWrite)
  }
}

// ---------------------------------------------------------------- lectura, secreto por secreto

var aiSecrets = useAi ? [ aiSecretName ] : []
var apiReads = concat(apiSecretNames, aiSecrets)
var jobsReads = concat(jobsSecretNames, aiSecrets)

module apiGrants 'modules/secret-access.bicep' = if (withData) {
  name: 'secretos-api'
  params: {
    vaultName: vault.name
    secretNames: apiReads
    principalId: idApi.properties.principalId
    roleDefinitionGuid: builtInRole.vaultRead
  }
}

module jobsGrants 'modules/secret-access.bicep' = if (withData) {
  name: 'secretos-trabajos'
  params: {
    vaultName: vault.name
    secretNames: jobsReads
    principalId: idJobs.properties.principalId
    roleDefinitionGuid: builtInRole.vaultRead
  }
}

module adminGrants 'modules/secret-access.bicep' = if (withData) {
  name: 'secretos-admin'
  params: {
    vaultName: vault.name
    secretNames: adminSecretNames
    principalId: idAdmin.properties.principalId
    roleDefinitionGuid: builtInRole.vaultRead
  }
}

// ---------------------------------------------------------------- base de datos

module postgres 'modules/postgres.bicep' = if (withData) {
  name: 'postgres'
  params: {
    location: location
    tags: tags
    serverName: names.postgres
    adminLogin: postgresAdminLogin
    adminPassword: postgresAdminPassword
    delegatedSubnetId: '${vnet.id}/subnets/snet-pg'
    vnetId: vnet.id
    privateDnsZoneName: '${namePrefix}-${suffix}.private.postgres.database.azure.com'
  }
}

output keyVaultName string = vault.name
output postgresServerName string = names.postgres
output deployClientId string = idDeploy.properties.clientId
