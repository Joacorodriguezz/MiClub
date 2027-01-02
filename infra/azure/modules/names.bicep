// Nombres y reparto de secretos, en un solo lugar: main.bicep (permisos) y apps.bicep (uso)
// no pueden quedar desalineados.

@export()
@description('Nombres de los recursos. `suffix` sale de uniqueString(resourceGroup().id).')
func resourceNames(prefix string, env string, suffix string) object => {
  logs: 'log-${prefix}-${env}'
  registry: 'acr${prefix}${suffix}' // global, solo alfanumérico
  vault: 'kv-${prefix}-${suffix}' // global, 3 a 24
  containerEnv: 'cae-${prefix}-${env}'
  app: 'ca-${prefix}-${env}'
  dbJob: 'caj-${prefix}-${env}-db'
  cronJob: 'caj-${prefix}-${env}-jobs'
  postgres: 'psql-${prefix}-${env}-${suffix}'
  identityApi: 'id-${prefix}-${env}-api'
  identityJobs: 'id-${prefix}-${env}-jobs'
  identityAdmin: 'id-${prefix}-${env}-admin'
  identityDeploy: 'id-${prefix}-${env}-deploy'
}

// Qué secretos de Key Vault puede leer cada proceso. El permiso se asigna secreto por secreto:
// nadie tiene lectura sobre la bóveda entera. La API y los trabajos NO pueden leer
// pg-admin-password, pg-owner-password ni owner-database-url.
@export()
var apiSecretNames = [
  'runtime-database-url'
  'auth-database-url'
  'better-auth-secret'
  'app-encryption-key'
]

@export()
var jobsSecretNames = [
  'runtime-database-url'
  'auth-database-url' // modo demo: los trabajos comprueban que la base sea la de la demo
  'app-encryption-key'
]

@export()
var adminSecretNames = [
  'pg-admin-password'
  'pg-owner-password'
  'pg-runtime-password'
  'pg-auth-password'
  'owner-database-url'
  'runtime-database-url'
  'auth-database-url'
  'better-auth-secret'
  'app-encryption-key'
  'demo-password'
]

// Solo mientras dura el cambio de app-encryption-key: la clave anterior.
@export()
var previousKeySecretName = 'app-encryption-key-previous'

// Solo si se enciende la IA.
@export()
var aiSecretName = 'deepseek-api-key'
