// PostgreSQL Flexible Server para la DEMO: acceso público con la regla «servicios de Azure».
//
// Qué protege: TLS obligatorio (y los clientes verifican el certificado), claves largas generadas,
// límite de conexiones por rol y ninguna otra regla de firewall (nada de Internet fuera de Azure).
//
// RIESGO aceptado (ADR 0001 y README): la regla 0.0.0.0 deja ABRIR conexiones desde cualquier
// recurso de Azure, también de suscripciones de otros clientes; lo que los frena es la clave.
// Vale SOLO para la demo con datos inventados. Con clubes reales, red privada.
//
// Por qué no privada ahora: exige un entorno de Container Apps en red propia, que cobra un
// balanceador y dos IP públicas mientras existe.

param location string
param tags object
param serverName string

@description('Usuario administrador (no es superusuario). Solo lo usa el trabajo de base de datos; la API nunca.')
param adminLogin string

@secure()
param adminPassword string

@description('SKU de cómputo. Standard_B1ms es el Burstable más chico.')
param skuName string = 'Standard_B1ms'

@allowed([ 'Burstable', 'GeneralPurpose', 'MemoryOptimized' ])
param skuTier string = 'Burstable'

@description('Almacenamiento en GB. 32 es el mínimo.')
param storageGb int = 32

@allowed([ '14', '15', '16', '17' ])
param postgresVersion string = '16'

@minValue(7)
@maxValue(35)
@description('Retención de backups automáticos, en días. Pérdida máxima aceptada en la demo: un día.')
param backupRetentionDays int = 7

resource server 'Microsoft.DBforPostgreSQL/flexibleServers@2024-08-01' = {
  name: serverName
  location: location
  tags: tags
  sku: {
    name: skuName
    tier: skuTier
  }
  properties: {
    version: postgresVersion
    administratorLogin: adminLogin
    administratorLoginPassword: adminPassword
    authConfig: {
      activeDirectoryAuth: 'Disabled'
      passwordAuth: 'Enabled'
    }
    storage: {
      storageSizeGB: storageGb
      autoGrow: 'Disabled' // en una demo, un crecimiento inesperado es un costo inesperado
    }
    backup: {
      backupRetentionDays: backupRetentionDays
      geoRedundantBackup: 'Disabled'
    }
    highAvailability: {
      mode: 'Disabled'
    }
    network: {
      publicNetworkAccess: 'Enabled'
    }
  }
}

// TLS: Flexible Server exige conexión cifrada por defecto (require_secure_transport = on).
// Se deja explícito para que un cambio quede en el historial de git.
resource requireTls 'Microsoft.DBforPostgreSQL/flexibleServers/configurations@2024-08-01' = {
  parent: server
  name: 'require_secure_transport'
  properties: {
    value: 'on'
    source: 'user-override'
  }
}

// Única regla. 0.0.0.0-0.0.0.0 es la forma que tiene Azure de decir «servicios de Azure».
// Después de la configuración: el servidor rechaza dos cambios a la vez.
resource azureServices 'Microsoft.DBforPostgreSQL/flexibleServers/firewallRules@2024-08-01' = {
  parent: server
  name: 'AllowAllAzureServicesAndResourcesWithinAzureIps'
  properties: {
    startIpAddress: '0.0.0.0'
    endIpAddress: '0.0.0.0'
  }
  dependsOn: [ requireTls ]
}

// La base `miclub` no se declara acá: la crea db/admin.sql con `miclub_owner` como dueño.

output serverName string = server.name
output fqdn string = server.properties.fullyQualifiedDomainName
