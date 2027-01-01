// MiClub: base del entorno de DEMO en Azure (TPI, Ingeniería de Software en la Nube).
//
// La corre EL DUEÑO con scripts/preparar.sh, una vez. Crea lo que no cambia con cada publicación:
// logs, registro, bóveda, entorno de Container Apps, identidades con sus permisos y la base. La
// aplicación va en apps.bicep, que es lo único que despliega GitHub Actions (así el pipeline no
// necesita poder dar permisos ni escribir en la base, la bóveda o las identidades).
//
// Dos pasadas, ambas en preparar.sh:
//   1. withData=false  logs, registro, bóveda, entorno, identidades.
//   2. withData=true   PostgreSQL y permiso de lectura por secreto (los secretos ya tienen que existir).

import { adminSecretNames, aiSecretName, apiSecretNames, jobsSecretNames, previousKeySecretName, resourceNames } from 'modules/names.bicep'

targetScope = 'resourceGroup'

@description('Región. Las suscripciones de estudiante restringen regiones: usar una que el portal permita para PostgreSQL.')
param location string = resourceGroup().location

@minLength(2)
@maxLength(8)
param namePrefix string = 'miclub'

param environmentName string = 'demo'

@description('Object ID de la persona que carga los secretos (az ad signed-in-user show).')
param ownerPrincipalId string

// El repositorio usa el sujeto OIDC INMUTABLE (con los ids numéricos de dueño y repo): con el
// formato `repo:dueño/repo` azure/login falla. Se comprueba con:
//   gh api repos/<dueño>/<repo>/actions/oidc/customization/sub   (campo sub_claim_prefix)
@description('Prefijo del sujeto OIDC del repositorio autorizado a publicar (sub_claim_prefix).')
param githubSubjectPrefix string = 'repo:Joacorodriguezz@114432167/MiClub@1346090168'

@description('Environment de GitHub con aprobación obligatoria. Solo ese puede publicar.')
param githubEnvironment string = 'azure-demo'

@description('Segunda pasada: crea PostgreSQL y da lectura de cada secreto a quien lo usa.')
param withData bool = false

@description('Si se enciende la IA (DeepSeek), la API y los trabajos leen además su clave.')
param useAi bool = false

@description('Mientras se cambia app-encryption-key: la API y los trabajos leen además la anterior (README, «Cambiar la clave de cifrado»).')
param rotateKey bool = false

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
  identityOperator: 'f1a07417-d97a-45cb-824c-7a7467783830' // Managed Identity Operator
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

// Entorno SIN red propia: no hay balanceador ni IP públicas que pagar, y la dirección gratuita se
// conserva mientras el entorno exista. Lo crea la dueña: así GitHub no necesita las claves de los logs.
resource appEnv 'Microsoft.App/managedEnvironments@2025-01-01' = {
  name: names.containerEnv
  location: location
  tags: tags
  properties: {
    appLogsConfiguration: {
      destination: 'log-analytics'
      logAnalyticsConfiguration: {
        customerId: logs.properties.customerId
        sharedKey: logs.listKeys().primarySharedKey
      }
    }
    workloadProfiles: [
      {
        name: 'Consumption'
        workloadProfileType: 'Consumption'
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
      subject: '${githubSubjectPrefix}:environment:${githubEnvironment}'
      audiences: [ 'api://AzureADTokenExchange' ]
    }
  }
}

// ---------------------------------------------------------------- qué puede hacer GitHub Actions
//
// Rol a medida, no Contributor: subir imágenes, desplegar la app y los trabajos, iniciarlos y leer
// lo necesario. NO escribe credenciales federadas, PostgreSQL, Key Vault, identidades ni permisos,
// y no puede pedir los secretos (listSecrets) ni abrir una consola (exec) en un contenedor.
// Lo que SÍ puede, y no se puede evitar: quien publica código decide qué corre con las identidades
// de la API, de los trabajos y del trabajo de base de datos (las migraciones usan la clave del dueño
// de las tablas). El control es la aprobación de una persona y las ramas protegidas.
resource publisherRole 'Microsoft.Authorization/roleDefinitions@2022-04-01' = {
  name: guid(resourceGroup().id, 'publicador')
  properties: {
    roleName: 'MiClub publicador ${suffix}'
    description: 'Publicar la demo de MiClub: imagenes, app y trabajos. Sin Postgres, Key Vault ni permisos.'
    type: 'CustomRole'
    assignableScopes: [ resourceGroup().id ]
    permissions: [
      {
        actions: [
          'Microsoft.Resources/subscriptions/resourceGroups/read'
          'Microsoft.Resources/subscriptions/resourceGroups/resources/read'
          'Microsoft.Resources/deployments/read'
          'Microsoft.Resources/deployments/write'
          'Microsoft.Resources/deployments/validate/action'
          'Microsoft.Resources/deployments/operations/read'
          'Microsoft.Resources/deployments/operationstatuses/read'
          'Microsoft.App/managedEnvironments/read'
          'Microsoft.App/managedEnvironments/join/action'
          'Microsoft.App/containerApps/read'
          'Microsoft.App/containerApps/*/read'
          'Microsoft.App/containerApps/write'
          'Microsoft.App/containerApps/start/action'
          'Microsoft.App/jobs/read'
          'Microsoft.App/jobs/*/read'
          'Microsoft.App/jobs/write'
          'Microsoft.App/jobs/start/action'
          'Microsoft.ContainerRegistry/registries/read'
          'Microsoft.ContainerRegistry/registries/pull/read'
          'Microsoft.ContainerRegistry/registries/push/write'
          'Microsoft.DBforPostgreSQL/flexibleServers/read'
          'Microsoft.ManagedIdentity/userAssignedIdentities/read'
        ]
      }
    ]
  }
}

resource deployPublisher 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(resourceGroup().id, names.identityDeploy, 'publicador')
  properties: {
    principalId: idDeploy.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: publisherRole.id
  }
}

// Usar (asignar a la app o a un trabajo) solo estas tres identidades, una por una; nunca id-deploy.
resource deployUsesApi 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(idApi.id, names.identityDeploy, builtInRole.identityOperator)
  scope: idApi
  properties: {
    principalId: idDeploy.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', builtInRole.identityOperator)
  }
}
resource deployUsesJobs 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(idJobs.id, names.identityDeploy, builtInRole.identityOperator)
  scope: idJobs
  properties: {
    principalId: idDeploy.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', builtInRole.identityOperator)
  }
}
resource deployUsesAdmin 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(idAdmin.id, names.identityDeploy, builtInRole.identityOperator)
  scope: idAdmin
  properties: {
    principalId: idDeploy.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', builtInRole.identityOperator)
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
var previousKeySecrets = rotateKey ? [ previousKeySecretName ] : []
var apiReads = concat(apiSecretNames, aiSecrets, previousKeySecrets)
var jobsReads = concat(jobsSecretNames, aiSecrets, previousKeySecrets)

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
  }
}

output keyVaultName string = vault.name
output postgresServerName string = names.postgres
output deployClientId string = idDeploy.properties.clientId
