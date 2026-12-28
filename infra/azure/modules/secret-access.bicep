// Permiso de lectura sobre secretos puntuales (alcance: cada secreto, no la bóveda).
// Los secretos ya tienen que existir.

param vaultName string
param secretNames string[]
param principalId string

@description('Id (público) del rol integrado a asignar.')
param roleDefinitionGuid string

resource vault 'Microsoft.KeyVault/vaults@2023-07-01' existing = {
  name: vaultName
}

resource items 'Microsoft.KeyVault/vaults/secrets@2023-07-01' existing = [for name in secretNames: {
  parent: vault
  name: name
}]

resource grants 'Microsoft.Authorization/roleAssignments@2022-04-01' = [for (name, i) in secretNames: {
  name: guid(items[i].id, principalId, roleDefinitionGuid)
  scope: items[i]
  properties: {
    principalId: principalId
    principalType: 'ServicePrincipal'
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', roleDefinitionGuid)
  }
}]
