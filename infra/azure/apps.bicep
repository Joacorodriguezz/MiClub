// MiClub: la aplicación. Es lo que despliega GitHub Actions (el entorno ya lo creó main.bicep).
// Requiere que main.bicep ya se haya corrido entero (scripts/preparar.sh).
//
//   caj-*-db    trabajo manual: admin -> migraciones -> roles -> datos de demo (identidad admin)
//   ca-*        UNA copia: nginx (web, único puerto público) + API en la misma réplica
//   caj-*-jobs  reconciliación programada (identidad de trabajos)

import { adminSecretNames, aiSecretName, apiSecretNames, jobsSecretNames, previousKeySecretName, resourceNames } from 'modules/names.bicep'

targetScope = 'resourceGroup'

param location string = resourceGroup().location

@minLength(2)
@maxLength(8)
param namePrefix string = 'miclub'

param environmentName string = 'demo'

@description('Etiqueta de las cuatro imágenes (el SHA del commit).')
param imageTag string

@description('false = solo trabajo de base de datos (paso previo a publicar).')
param publishApp bool = true

@description('IA con DeepSeek. Requiere deepseek-api-key en Key Vault y preparar.sh con MICLUB_USAR_IA=true.')
param useAi bool = false

@description('Mientras se cambia app-encryption-key. Requiere app-encryption-key-previous en Key Vault y preparar.sh con MICLUB_ROTAR_CLAVE=true.')
param rotateKey bool = false

@description('Cargar además el club grande inventado (1.800 socios).')
param seedLargeClub bool = false

@description('Cron (UTC) de la reconciliación programada.')
param jobsCron string = '*/15 * * * *'

@description('Contacto de soporte opcional (mail, teléfono o web).')
@maxLength(200)
param supportContact string = ''

param postgresAdminLogin string = 'miclubadmin'

var suffix = take(uniqueString(resourceGroup().id), 6)
var names = resourceNames(namePrefix, environmentName, suffix)
var tags = {
  proyecto: 'miclub'
  ambiente: environmentName
  proposito: 'demo-tpi'
}

resource registry 'Microsoft.ContainerRegistry/registries@2023-07-01' existing = {
  name: names.registry
}
resource postgres 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' existing = {
  name: names.postgres
}
resource idApi 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: names.identityApi
}
resource idJobs 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: names.identityJobs
}
resource idAdmin 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' existing = {
  name: names.identityAdmin
}
resource appEnv 'Microsoft.App/managedEnvironments@2025-01-01' existing = {
  name: names.containerEnv
}

// Una sola dirección (la gratuita del entorno) para la web y la API: cookies y /api/auth sin CORS.
var publicUrl = 'https://${names.app}.${appEnv.properties.defaultDomain}'
var registryServer = registry.properties.loginServer
var image = {
  api: '${registryServer}/miclub-api:${imageTag}'
  web: '${registryServer}/miclub-web:${imageTag}'
  migrate: '${registryServer}/miclub-migrate:${imageTag}'
  dbAdmin: '${registryServer}/miclub-db-admin:${imageTag}'
}

var aiSecrets = useAi ? [ aiSecretName ] : []
var previousKeySecrets = rotateKey ? [ previousKeySecretName ] : []
var previousKeyEnv = rotateKey ? [ { name: 'APP_ENCRYPTION_KEY_PREVIOUS', secretRef: previousKeySecretName } ] : []
var vaultSecretsUrl = 'https://${names.vault}${environment().suffixes.keyvaultDns}/secrets/'

// Modo demo (backend/src/config/demoMode.ts): datos inventados, pago simulado, mails en la app.
var demoEnv = [
  { name: 'NODE_ENV', value: 'staging' }
  { name: 'MAIL_TRANSPORT', value: 'outbox' }
  { name: 'PAYMENTS_PROVIDER', value: 'fake' }
  { name: 'TZ', value: 'UTC' }
  { name: 'AUTH_BASE_URL', value: publicUrl }
  { name: 'FRONTEND_URL', value: publicUrl }
  { name: 'CORS_ORIGIN', value: publicUrl }
]

var aiEnv = useAi
  ? [
      { name: 'AI_PROVIDER', value: 'deepseek' }
      { name: 'DEEPSEEK_API_KEY', secretRef: aiSecretName }
      { name: 'AI_MONTHLY_BUDGET_USD', value: '2' }
    ]
  : [ { name: 'AI_PROVIDER', value: 'off' } ]

// B1ms: 35 conexiones de usuario. Los límites por rol están en db/limits.sql; si cambia un pool
// de acá, revisarlos.
var apiEnv = concat(demoEnv, aiEnv, previousKeyEnv, [
  { name: 'PORT', value: '3000' }
  // Dos saltos delante de la API: el ingress de Container Apps y nginx.
  { name: 'TRUST_PROXY', value: '2' }
  { name: 'DB_POOL_RUNTIME_MAX', value: '6' }
  { name: 'DB_POOL_MEMBER_MAX', value: '2' }
  { name: 'DB_POOL_AUTH_MAX', value: '3' }
  { name: 'AUTH_TWO_FACTOR_ENABLED', value: 'false' }
  { name: 'SUPPORT_CONTACT', value: supportContact }
  { name: 'DATABASE_URL', secretRef: 'runtime-database-url' }
  { name: 'RUNTIME_DATABASE_URL', secretRef: 'runtime-database-url' }
  { name: 'AUTH_DATABASE_URL', secretRef: 'auth-database-url' }
  { name: 'BETTER_AUTH_SECRET', secretRef: 'better-auth-secret' }
  { name: 'APP_ENCRYPTION_KEY', secretRef: 'app-encryption-key' }
])

// Referencias a Key Vault: la plataforma lee el valor con la identidad; el código no la recibe
// (identitySettings lifecycle None).
var apiSecrets = [for name in concat(apiSecretNames, aiSecrets, previousKeySecrets): {
  name: name
  keyVaultUrl: '${vaultSecretsUrl}${name}'
  identity: idApi.id
}]
var jobsSecrets = [for name in concat(jobsSecretNames, aiSecrets, previousKeySecrets): {
  name: name
  keyVaultUrl: '${vaultSecretsUrl}${name}'
  identity: idJobs.id
}]
var adminSecrets = [for name in adminSecretNames: {
  name: name
  keyVaultUrl: '${vaultSecretsUrl}${name}'
  identity: idAdmin.id
}]

var psqlEnv = [
  { name: 'PGHOST', value: postgres.properties.fullyQualifiedDomainName }
  // Verifica el certificado y el nombre del servidor contra las autoridades del sistema.
  { name: 'PGSSLMODE', value: 'verify-full' }
  { name: 'PGSSLROOTCERT', value: 'system' }
]
var small = {
  cpu: json('0.5')
  memory: '1Gi'
}

// ---------------------------------------------------------------- base de datos: admin, migraciones, roles, demo

resource dbJob 'Microsoft.App/jobs@2025-01-01' = {
  name: names.dbJob
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${idAdmin.id}': {}
    }
  }
  properties: {
    environmentId: appEnv.id
    workloadProfileName: 'Consumption'
    configuration: {
      triggerType: 'Manual'
      replicaTimeout: 1800
      replicaRetryLimit: 0
      manualTriggerConfig: {
        parallelism: 1
        replicaCompletionCount: 1
      }
      identitySettings: [ { identity: idAdmin.id, lifecycle: 'None' } ]
      registries: [ { server: registryServer, identity: idAdmin.id } ]
      secrets: adminSecrets
    }
    template: {
      // Se ejecutan en orden y cada uno recibe solo las credenciales que usa.
      initContainers: [
        {
          name: 'admin'
          image: image.dbAdmin
          command: [ 'bash', '-ec' ]
          args: [ 'psql -v ON_ERROR_STOP=1 -v owner_password="$OWNER_PASSWORD" -f /sql/admin.sql' ]
          resources: small
          env: concat(psqlEnv, [
            { name: 'PGDATABASE', value: 'postgres' }
            { name: 'PGUSER', value: postgresAdminLogin }
            { name: 'PGPASSWORD', secretRef: 'pg-admin-password' }
            { name: 'OWNER_PASSWORD', secretRef: 'pg-owner-password' }
          ])
        }
        {
          name: 'migrar'
          image: image.migrate
          command: [ 'npx', 'prisma', 'migrate', 'deploy' ]
          resources: small
          env: [ { name: 'DATABASE_URL', secretRef: 'owner-database-url' } ]
        }
        {
          name: 'roles'
          image: image.dbAdmin
          command: [ 'bash', '-ec' ]
          args: [
            'psql -v ON_ERROR_STOP=1 -v runtime_password="$RUNTIME_PASSWORD" -v auth_password="$AUTH_PASSWORD" -f /sql/db-roles.sql -f /sql/limits.sql'
          ]
          resources: small
          env: concat(psqlEnv, [
            { name: 'PGDATABASE', value: 'miclub' }
            { name: 'PGUSER', value: 'miclub_owner' }
            { name: 'PGPASSWORD', secretRef: 'pg-owner-password' }
            { name: 'RUNTIME_PASSWORD', secretRef: 'pg-runtime-password' }
            { name: 'AUTH_PASSWORD', secretRef: 'pg-auth-password' }
          ])
        }
      ]
      containers: [
        {
          name: 'demo'
          image: image.api
          command: [ 'node', 'dist/seed/demo.js' ]
          resources: small
          env: concat(demoEnv, [
            { name: 'RUNTIME_DATABASE_URL', secretRef: 'runtime-database-url' }
            { name: 'AUTH_DATABASE_URL', secretRef: 'auth-database-url' }
            { name: 'BETTER_AUTH_SECRET', secretRef: 'better-auth-secret' }
            { name: 'APP_ENCRYPTION_KEY', secretRef: 'app-encryption-key' }
            { name: 'DEMO_PASSWORD', secretRef: 'demo-password' }
            { name: 'DB_POOL_RUNTIME_MAX', value: '4' }
            { name: 'DB_POOL_AUTH_MAX', value: '2' }
            { name: 'SEED_LARGE', value: seedLargeClub ? '1' : '0' }
          ])
        }
      ]
    }
  }
}

// ---------------------------------------------------------------- web + API (una sola copia)

resource app 'Microsoft.App/containerApps@2025-01-01' = if (publishApp) {
  name: names.app
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${idApi.id}': {}
    }
  }
  properties: {
    managedEnvironmentId: appEnv.id
    workloadProfileName: 'Consumption'
    configuration: {
      activeRevisionsMode: 'Single'
      ingress: {
        external: true
        targetPort: 80 // nginx; la API no se expone fuera de la réplica
        transport: 'auto'
        allowInsecure: false
      }
      identitySettings: [ { identity: idApi.id, lifecycle: 'None' } ]
      registries: [ { server: registryServer, identity: idApi.id } ]
      secrets: apiSecrets
    }
    template: {
      containers: [
        {
          // La misma imagen y el mismo nginx.conf que en local: mismos encabezados y misma CSP.
          name: 'web'
          image: image.web
          resources: {
            cpu: json('0.25')
            memory: '0.5Gi'
          }
          env: [ { name: 'API_UPSTREAM_URL', value: 'http://127.0.0.1:3000' } ]
          probes: [
            {
              type: 'Liveness'
              httpGet: { path: '/', port: 80 }
              periodSeconds: 30
              failureThreshold: 3
            }
          ]
        }
        {
          name: 'api'
          image: image.api
          resources: {
            cpu: json('0.25')
            memory: '0.5Gi'
          }
          env: apiEnv
          probes: [
            {
              type: 'Startup'
              httpGet: { path: '/health', port: 3000 }
              periodSeconds: 5
              failureThreshold: 10
              timeoutSeconds: 3
            }
            {
              // No depende de la base: una caída de la base no reinicia la API.
              type: 'Liveness'
              httpGet: { path: '/health', port: 3000 }
              periodSeconds: 30
              failureThreshold: 3
              timeoutSeconds: 3
            }
            {
              type: 'Readiness'
              httpGet: { path: '/ready', port: 3000 }
              periodSeconds: 10
              failureThreshold: 3
              timeoutSeconds: 5
            }
          ]
        }
      ]
      // Una copia fija. Para apagar: scripts/operar.sh pausar.
      scale: {
        minReplicas: 1
        maxReplicas: 1
      }
    }
  }
  dependsOn: [ dbJob ]
}

// ---------------------------------------------------------------- reconciliación programada

resource cronJob 'Microsoft.App/jobs@2025-01-01' = if (publishApp) {
  name: names.cronJob
  location: location
  tags: tags
  identity: {
    type: 'UserAssigned'
    userAssignedIdentities: {
      '${idJobs.id}': {}
    }
  }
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
      identitySettings: [ { identity: idJobs.id, lifecycle: 'None' } ]
      registries: [ { server: registryServer, identity: idJobs.id } ]
      secrets: jobsSecrets
    }
    template: {
      containers: [
        {
          name: 'jobs'
          image: image.api
          // Durante el cambio de clave, cada corrida pasa a la nueva lo que falte; si algo queda, lo dice el log y sigue.
          command: rotateKey
            ? [ 'sh', '-c', 'node dist/modules/payments/reencryptCli.js; exec node dist/jobs.js' ]
            : [ 'node', 'dist/jobs.js' ]
          resources: {
            cpu: json('0.25')
            memory: '0.5Gi'
          }
          env: concat(demoEnv, aiEnv, previousKeyEnv, [
            { name: 'DB_POOL_JOBS_MAX', value: '2' }
            { name: 'RUNTIME_DATABASE_URL', secretRef: 'runtime-database-url' }
            { name: 'AUTH_DATABASE_URL', secretRef: 'auth-database-url' }
            { name: 'APP_ENCRYPTION_KEY', secretRef: 'app-encryption-key' }
          ])
        }
      ]
    }
  }
}

output publicUrl string = publicUrl
output dbJobName string = names.dbJob
