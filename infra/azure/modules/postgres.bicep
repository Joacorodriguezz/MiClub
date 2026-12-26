// PostgreSQL Flexible Server con acceso PRIVADO (integración con la red virtual).
//
// Por qué esta opción de red (README, "Decisiones"):
//   - Sin endpoint público: el servidor solo responde dentro de la VNet, donde viven la
//     API y los jobs de Container Apps. Nadie en Internet puede ni intentar conectarse.
//   - La alternativa "acceso público + regla 0.0.0.0" deja entrar a cualquier recurso
//     de cualquier cliente de Azure. Descartada.
//   - Private Endpoint tiene un costo por hora y por dato; la integración con la VNet
//     no agrega costo de red (solo la zona DNS privada, sin verificar el monto).

param location string
param tags object
param serverName string
param databaseName string

@description('Usuario administrador. Solo lo usa el job de migraciones para crear los roles; la API nunca.')
param adminLogin string

@secure()
param adminPassword string

@description('Id de la subred delegada a Microsoft.DBforPostgreSQL/flexibleServers.')
param delegatedSubnetId string

@description('Id de la VNet que resuelve la zona DNS privada.')
param vnetId string

@description('Zona DNS privada. Debe terminar en .postgres.database.azure.com.')
param privateDnsZoneName string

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
@description('Retención de backups automáticos, en días.')
param backupRetentionDays int = 7

resource zone 'Microsoft.Network/privateDnsZones@2020-06-01' = {
  name: privateDnsZoneName
  location: 'global'
  tags: tags
}

resource zoneLink 'Microsoft.Network/privateDnsZones/virtualNetworkLinks@2020-06-01' = {
  parent: zone
  name: 'link-vnet'
  location: 'global'
  tags: tags
  properties: {
    registrationEnabled: false
    virtualNetwork: {
      id: vnetId
    }
  }
}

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
      delegatedSubnetResourceId: delegatedSubnetId
      privateDnsZoneArmResourceId: zone.id
      publicNetworkAccess: 'Disabled'
    }
  }
  dependsOn: [
    zoneLink
  ]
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

resource database 'Microsoft.DBforPostgreSQL/flexibleServers/databases@2024-08-01' = {
  parent: server
  name: databaseName
  properties: {
    charset: 'UTF8'
    collation: 'en_US.utf8'
  }
  dependsOn: [
    requireTls
  ]
}

output serverName string = server.name
output fqdn string = server.properties.fullyQualifiedDomainName
