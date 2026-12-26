// MiClub — entorno de DEMO en Azure (TPI, Ingeniería de Software en la Nube).
//
// Alcance: grupo de recursos. El grupo lo crea la persona/agente (README, paso 5); así el
// principal de GitHub Actions solo necesita permisos sobre ese grupo, no sobre la suscripción.
//
// Todo corre en Azure. Sin Application Gateway ni Front Door: el ingress administrado de
// Container Apps ya reparte el tráfico entre réplicas (README, "Balanceo").
//
// Se despliega en tres fases (cada una es el mismo template con más banderas; el modo
// incremental no borra lo de la fase anterior):
//   base      VNet, Log Analytics, Registry, Key Vault, identidad, entorno, Static Web Apps, presupuesto
//   datos     + PostgreSQL privado (necesita las contraseñas ya cargadas en Key Vault)
//   desplegar + job de migraciones (migrateImage), y luego API + job programado (apiImage)

targetScope = 'resourceGroup'

// ---------------------------------------------------------------- parámetros: generales

@description('Región de los recursos regionales. Por defecto, la del grupo de recursos. Las suscripciones de estudiante restringen regiones y PostgreSQL suele ser de lo más restringido: usar una que el portal ofrezca al crear el grupo.')
param location string = resourceGroup().location

@description('Región de Static Web Apps. Solo admite un conjunto fijo de regiones (sin verificar la lista vigente: ver README).')
param swaLocation string = 'eastus2'

@minLength(2)
@maxLength(8)
@description('Prefijo de nombres. Minúsculas y números.')
param namePrefix string = 'miclub'

@description('Nombre del ambiente. Va en los nombres y en las etiquetas.')
param environmentName string = 'demo'

@description('Object IDs que pueden cargar secretos en Key Vault (la identidad del pipeline y, opcional, una persona). Se obtienen con az ad signed-in-user show / az identity show.')
param secretsOfficerPrincipalIds array = []

// ---------------------------------------------------------------- parámetros: fases

@description('Fase datos: crea el PostgreSQL. Requiere pg-admin-password en Key Vault.')
param deployDatabase bool = false

@description('Fase desplegar, paso 1: imagen del job de migraciones (ACR/miclub-migrate:TAG). Vacío = no se crea el job.')
param migrateImage string = ''

@description('Fase desplegar, paso 2: imagen de la API (ACR/miclub-api:TAG). Vacío = no se crea la API ni el job programado. Requiere runtime-database-url en Key Vault.')
param apiImage string = ''

// ---------------------------------------------------------------- parámetros: API

@minValue(0)
@maxValue(10)
@description('Réplicas mínimas. 0 = escala a cero (cold start, sin costo en reposo). 1 = siempre encendida. 2 o más = para mostrar el balanceo del ingress.')
param minReplicas int = 0

@minValue(1)
@maxValue(10)
@description('Réplicas máximas. El ingress reparte entre las que haya.')
param maxReplicas int = 2

@minValue(1)
@description('Requests concurrentes por réplica a partir de los cuales el escalado agrega otra.')
param concurrentRequests int = 30

@allowed([ '0.25', '0.5', '0.75', '1.0' ])
@description('vCPU por réplica (Consumption exige combinaciones válidas con la memoria).')
param cpu string = '0.25'

@allowed([ '0.5Gi', '1Gi', '1.5Gi', '2Gi' ])
@description('Memoria por réplica.')
param memory string = '0.5Gi'

@description('Variables de entorno NO secretas de autenticación, como objeto {NOMBRE: valor}. No se asume proveedor: hoy el backend lee SUPABASE_URL; cuando se reemplace Auth, cambian estas claves y nada más.')
param authEnv object = {}

@description('Secretos adicionales de la API (p. ej. de Auth), como [{ env: "NOMBRE_ENV", secret: "nombre-en-key-vault" }]. Los valores viven en Key Vault; acá solo los nombres.')
param appSecrets array = []

@description('Variables de entorno adicionales NO secretas, como objeto {NOMBRE: valor} (SENTRY_DSN va como secreto en appSecrets).')
param extraEnv object = {}

@description('Regex opcional de orígenes CORS adicionales. Vacío = solo el origen de Static Web Apps.')
param corsOriginPattern string = ''

@description('Job programado que vacía la cola de trabajos (node dist/jobs.js). Cubre webhooks y reconciliación cuando la API está escalada a cero. Crear solo si el backend tiene dist/jobs.js.')
param deployScheduledJob bool = true

@description('Cron (UTC) del job programado.')
param jobsCron string = '*/15 * * * *'

// ---------------------------------------------------------------- parámetros: base de datos

@description('Nombre de la base.')
param databaseName string = 'miclub'

@description('Admin de PostgreSQL. Solo crea los roles; ni la API ni las migraciones lo usan.')
param postgresAdminLogin string = 'miclubadmin'

@description('Dueño de la base y de las tablas; corre prisma migrate deploy. Tiene CREATEROLE, sin SUPERUSER.')
param migratorLogin string = 'miclub_migrator'

@description('Rol LOGIN de la API: sin SUPERUSER ni BYPASSRLS, miembro de miclub_app.')
param runtimeLogin string = 'miclub_runtime'

@description('SKU de PostgreSQL. Standard_B1ms es el más barato.')
param postgresSku string = 'Standard_B1ms'

@minValue(32)
param postgresStorageGb int = 32

// ---------------------------------------------------------------- parámetros: operación

@minValue(7)
@maxValue(730)
@description('Retención de Log Analytics en días. 30 está incluido en el precio de ingesta; bajar de 31 no ahorra.')
param logRetentionDays int = 30

@description('Tope diario de ingesta de Log Analytics, en GB (decimal como texto). 0.1 GB/día ≈ 3 GB/mes, dentro de los 5 GB gratis.')
param logDailyCapGb string = '0.1'

@minValue(1)
@description('Presupuesto mensual del grupo de recursos, en la moneda de facturación.')
param budgetAmount int = 25

@description('Mails que reciben las alertas de presupuesto. Vacío = no se crea el presupuesto.')
param budgetContactEmails array = []

@description('Inicio del presupuesto: primer día del mes actual. No cambiar a mano.')
param budgetStartDate string = utcNow('yyyy-MM-01')

// ---------------------------------------------------------------- variables

var suffix = take(uniqueString(resourceGroup().id), 6)
var tags = {
  proyecto: 'miclub'
  ambiente: environmentName
  proposito: 'demo-tpi'
}

var logName = 'log-${namePrefix}-${environmentName}'
var acrName = 'acr${namePrefix}${suffix}' // global, solo alfanumérico
var kvName = 'kv-${namePrefix}-${suffix}' // global, 3–24
var idName = 'id-${namePrefix}-${environmentName}-api'
var vnetName = 'vnet-${namePrefix}-${environmentName}'
var envName = 'cae-${namePrefix}-${environmentName}'
var appName = 'ca-${namePrefix}-${environmentName}-api'
var migrateJobName = 'caj-${namePrefix}-${environmentName}-migrate'
var cronJobName = 'caj-${namePrefix}-${environmentName}-jobs'
var swaName = 'swa-${namePrefix}-${environmentName}-${suffix}'
var pgServerName = 'psql-${namePrefix}-${environmentName}-${suffix}'
var pgDnsZoneName = '${namePrefix}-${suffix}.private.postgres.database.azure.com'

// Roles integrados de Azure RBAC.
var roleAcrPull = '7f951dda-4ed3-4680-a7ca-43fe172d538d'
var roleKvSecretsUser = '4633458b-17de-408a-b874-0445c86b69e6'
var roleKvSecretsOfficer = 'b86a8fe4-44ce-4948-aee5-eccb2c155cd7'

// Nombres de los secretos en Key Vault (el README explica quién los crea).
var secretPgAdminPassword = 'pg-admin-password'
var secretPgMigratorPassword = 'pg-migrator-password'
var secretPgRuntimePassword = 'pg-runtime-password'
var secretRuntimeDatabaseUrl = 'runtime-database-url'

var deployApp = !empty(apiImage)

// ---------------------------------------------------------------- observabilidad

resource logs 'Microsoft.OperationalInsights/workspaces@2023-09-01' = {
  name: logName
  location: location
  tags: tags
  properties: {
    sku: {
      name: 'PerGB2018'
    }
    retentionInDays: logRetentionDays
    workspaceCapping: {
      dailyQuotaGb: json(logDailyCapGb)
    }
  }
}

// ---------------------------------------------------------------- red

// Una VNet con dos subredes. La VNet y las subredes no cuestan; lo que se cobra son los
// recursos administrados del entorno de Container Apps (IP pública de salida y balanceador:
// ver README, "Costos").
resource vnet 'Microsoft.Network/virtualNetworks@2024-01-01' = {
  name: vnetName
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

var acaSubnetId = '${vnet.id}/subnets/snet-aca'
var pgSubnetId = '${vnet.id}/subnets/snet-pg'

// ---------------------------------------------------------------- identidad, registro, secretos

resource apiIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: idName
  location: location
  tags: tags
}

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' = {
  name: acrName
  location: location
  tags: tags
  sku: {
    name: 'Basic'
  }
  properties: {
    adminUserEnabled: false // el pull es por identidad, no por usuario/clave
  }
}

resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: kvName
  location: location
  tags: tags
  properties: {
    tenantId: subscription().tenantId
    sku: {
      family: 'A'
      name: 'standard'
    }
    enableRbacAuthorization: true
    // Permite que este template lea pg-admin-password con getSecret() sin que el valor
    // pase por parámetros, logs ni el repo.
    enabledForTemplateDeployment: true
    enableSoftDelete: true
    softDeleteRetentionInDays: 7
    // Sin purge protection a propósito: la demo es descartable y hay que poder
    // purgar el vault al borrar todo (README, "Borrar todo").
  }
}

resource acrPull 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(registry.id, apiIdentity.id, roleAcrPull)
  scope: registry
  properties: {
    principalId: apiIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleAcrPull)
  }
}

resource kvSecretsUser 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  name: guid(vault.id, apiIdentity.id, roleKvSecretsUser)
  scope: vault
  properties: {
    principalId: apiIdentity.properties.principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleKvSecretsUser)
  }
}

resource kvSecretsOfficer 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for principalId in secretsOfficerPrincipalIds: {
  name: guid(vault.id, principalId, roleKvSecretsOfficer)
  scope: vault
  properties: {
    principalId: principalId
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleKvSecretsOfficer)
  }
}]

// ---------------------------------------------------------------- frontend

resource web 'Microsoft.Web/staticSites@2023-12-01' = {
  name: swaName
  location: swaLocation
  tags: tags
  sku: {
    name: 'Free'
    tier: 'Free'
  }
  properties: {}
}

// ---------------------------------------------------------------- base de datos (fase datos)

resource vaultRef 'Microsoft.KeyVault/vaults@2023-07-01' existing = {
  name: kvName
}

module postgres 'modules/postgres.bicep' = if (deployDatabase) {
  name: 'postgres'
  params: {
    location: location
    tags: tags
    serverName: pgServerName
    databaseName: databaseName
    adminLogin: postgresAdminLogin
    adminPassword: vaultRef.getSecret(secretPgAdminPassword)
    delegatedSubnetId: pgSubnetId
    vnetId: vnet.id
    privateDnsZoneName: pgDnsZoneName
    skuName: postgresSku
    storageGb: postgresStorageGb
  }
  dependsOn: [
    vault
    kvSecretsOfficer
  ]
}

// ---------------------------------------------------------------- entorno de Container Apps

resource appEnv 'Microsoft.App/managedEnvironments@2024-03-01' = {
  name: envName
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
    vnetConfiguration: {
      infrastructureSubnetId: acaSubnetId
      internal: false // el ingress de la API es público; la base no
    }
    workloadProfiles: [
      {
        name: 'Consumption'
        workloadProfileType: 'Consumption'
      }
    ]
  }
}

var identityBlock = {
  type: 'UserAssigned'
  userAssignedIdentities: {
    '${apiIdentity.id}': {}
  }
}

var registries = [
  {
    server: registry.properties.loginServer
    identity: apiIdentity.id
  }
]

var kvBase = 'https://${kvName}${environment().suffixes.keyvaultDns}/secrets/'

// ---------------------------------------------------------------- job de migraciones (fase desplegar, paso 1)

// Manual: lo dispara el pipeline y espera el resultado ANTES de publicar la nueva revisión.
// Corre en la VNet, así que llega a la base privada sin abrir ningún puerto.
resource migrateJob 'Microsoft.App/jobs@2024-03-01' = if (deployDatabase && !empty(migrateImage)) {
  name: migrateJobName
  location: location
  tags: tags
  identity: identityBlock
  properties: {
    environmentId: appEnv.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Manual'
      replicaTimeout: 900
      replicaRetryLimit: 0
      manualTriggerConfig: {
        parallelism: 1
        replicaCompletionCount: 1
      }
      registries: registries
      secrets: [
        {
          name: 'pg-admin-password'
          keyVaultUrl: '${kvBase}${secretPgAdminPassword}'
          identity: apiIdentity.id
        }
        {
          name: 'pg-migrator-password'
          keyVaultUrl: '${kvBase}${secretPgMigratorPassword}'
          identity: apiIdentity.id
        }
        {
          name: 'pg-runtime-password'
          keyVaultUrl: '${kvBase}${secretPgRuntimePassword}'
          identity: apiIdentity.id
        }
      ]
    }
    template: {
      containers: [
        {
          name: 'migrate'
          image: migrateImage
          resources: {
            cpu: json('0.5')
            memory: '1Gi'
          }
          env: [
            { name: 'PGHOST', value: postgres!.outputs.fqdn }
            { name: 'PGDATABASE', value: databaseName }
            { name: 'ADMIN_USER', value: postgresAdminLogin }
            { name: 'MIGRATOR_USER', value: migratorLogin }
            { name: 'RUNTIME_USER', value: runtimeLogin }
            { name: 'ADMIN_PASSWORD', secretRef: 'pg-admin-password' }
            { name: 'MIGRATOR_PASSWORD', secretRef: 'pg-migrator-password' }
            { name: 'RUNTIME_PASSWORD', secretRef: 'pg-runtime-password' }
          ]
        }
      ]
    }
  }
  dependsOn: [
    acrPull
    kvSecretsUser
  ]
}

// ---------------------------------------------------------------- API (fase desplegar, paso 2)

var corsOrigin = 'https://${web.properties.defaultHostname}'

var authEnvList = [for item in items(authEnv): { name: item.key, value: string(item.value) }]
var extraEnvList = [for item in items(extraEnv): { name: item.key, value: string(item.value) }]
var appSecretEnvList = [for s in appSecrets: { name: s.env, secretRef: s.secret }]
var appSecretKvList = [for s in appSecrets: {
  name: s.secret
  keyVaultUrl: '${kvBase}${s.secret}'
  identity: apiIdentity.id
}]

var plainEnv = concat(
  [
    { name: 'NODE_ENV', value: 'production' }
    { name: 'PORT', value: '3000' }
    { name: 'CORS_ORIGIN', value: corsOrigin }
  ],
  empty(corsOriginPattern) ? [] : [ { name: 'CORS_ORIGIN_PATTERN', value: corsOriginPattern } ],
  authEnvList,
  extraEnvList
)

// DATABASE_URL (solo el SELECT 1 de /ready) y RUNTIME_DATABASE_URL usan el rol de runtime:
// la API nunca recibe credenciales del admin ni del dueño.
var secretEnv = concat(
  [
    { name: 'DATABASE_URL', secretRef: secretRuntimeDatabaseUrl }
    { name: 'RUNTIME_DATABASE_URL', secretRef: secretRuntimeDatabaseUrl }
  ],
  appSecretEnvList
)

var appKvSecrets = concat(
  [
    {
      name: secretRuntimeDatabaseUrl
      keyVaultUrl: '${kvBase}${secretRuntimeDatabaseUrl}'
      identity: apiIdentity.id
    }
  ],
  appSecretKvList
)

resource api 'Microsoft.App/containerApps@2024-03-01' = if (deployApp) {
  name: appName
  location: location
  tags: tags
  identity: identityBlock
  properties: {
    managedEnvironmentId: appEnv.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      // El ingress administrado termina TLS y reparte las requests entre réplicas.
      // No hay Load Balancer, IP pública ni Application Gateway que crear.
      ingress: {
        external: true
        targetPort: 3000
        transport: 'auto'
        allowInsecure: false
      }
      registries: registries
      // Referencias a Key Vault: Container Apps lee el valor con la identidad
      // administrada. Si el secreto no existe, la creación de la app falla.
      secrets: appKvSecrets
    }
    template: {
      containers: [
        {
          name: 'api'
          image: apiImage
          resources: {
            cpu: json(cpu)
            memory: memory
          }
          env: concat(plainEnv, secretEnv)
          probes: [
            {
              type: 'Startup'
              httpGet: {
                path: '/health'
                port: 3000
              }
              periodSeconds: 3
              failureThreshold: 40
              timeoutSeconds: 2
            }
            {
              // Proceso vivo. No depende de la base: una caída de la base no reinicia la API.
              type: 'Liveness'
              httpGet: {
                path: '/health'
                port: 3000
              }
              periodSeconds: 30
              failureThreshold: 3
              timeoutSeconds: 3
            }
            {
              // /ready prueba el rol de runtime contra la base (mismo criterio que render.yaml).
              type: 'Readiness'
              httpGet: {
                path: '/ready'
                port: 3000
              }
              periodSeconds: 10
              failureThreshold: 3
              timeoutSeconds: 5
            }
          ]
        }
      ]
      scale: {
        minReplicas: minReplicas
        maxReplicas: maxReplicas
        rules: [
          {
            name: 'http'
            http: {
              metadata: {
                concurrentRequests: string(concurrentRequests)
              }
            }
          }
        ]
      }
    }
  }
  dependsOn: [
    acrPull
    kvSecretsUser
  ]
}

// Job programado: `node dist/jobs.js` encola las reconciliaciones y vacía la cola.
// Convive con el worker que corre dentro de la API (app_claim_job usa SKIP LOCKED, así que
// varios procesos no se pisan) y cubre el caso en que la API está escalada a cero.
resource cronJob 'Microsoft.App/jobs@2024-03-01' = if (deployApp && deployScheduledJob) {
  name: cronJobName
  location: location
  tags: tags
  identity: identityBlock
  properties: {
    environmentId: appEnv.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Schedule'
      replicaTimeout: 600
      replicaRetryLimit: 0
      scheduleTriggerConfig: {
        cronExpression: jobsCron
        parallelism: 1
        replicaCompletionCount: 1
      }
      registries: registries
      secrets: appKvSecrets
    }
    template: {
      containers: [
        {
          name: 'jobs'
          image: apiImage
          command: [ 'node', 'dist/jobs.js' ]
          resources: {
            cpu: json('0.25')
            memory: '0.5Gi'
          }
          env: concat(plainEnv, secretEnv)
        }
      ]
    }
  }
  dependsOn: [
    acrPull
    kvSecretsUser
  ]
}

// ---------------------------------------------------------------- presupuesto

resource budget 'Microsoft.Consumption/budgets@2023-11-01' = if (!empty(budgetContactEmails)) {
  name: 'budget-${namePrefix}-${environmentName}'
  properties: {
    category: 'Cost'
    amount: budgetAmount
    timeGrain: 'Monthly'
    timePeriod: {
      startDate: budgetStartDate
    }
    notifications: {
      actual50: {
        enabled: true
        operator: 'GreaterThan'
        threshold: 50
        thresholdType: 'Actual'
        contactEmails: budgetContactEmails
      }
      actual80: {
        enabled: true
        operator: 'GreaterThan'
        threshold: 80
        thresholdType: 'Actual'
        contactEmails: budgetContactEmails
      }
      forecast100: {
        enabled: true
        operator: 'GreaterThan'
        threshold: 100
        thresholdType: 'Forecasted'
        contactEmails: budgetContactEmails
      }
    }
  }
}

// ---------------------------------------------------------------- salidas (sin secretos)

output acrName string = registry.name
output acrLoginServer string = registry.properties.loginServer
output keyVaultName string = vault.name
output staticWebAppName string = web.name
output staticWebAppUrl string = 'https://${web.properties.defaultHostname}'
output containerAppName string = appName
output migrateJobName string = migrateJobName
output postgresServerName string = pgServerName
output postgresFqdn string = deployDatabase ? postgres!.outputs.fqdn : ''
output apiUrl string = deployApp ? 'https://${api!.properties.configuration.ingress.fqdn}' : ''
