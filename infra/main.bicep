// Phase 2: one Key Vault and two managed identities per environment.
// Deploy one environment at a time (see infra/README.md).
// Nothing here holds a secret value. Secrets are added to the vault separately.

targetScope = 'resourceGroup'

@description('Which environment this deployment is for.')
@allowed([
  'staging'
  'prod'
])
param environment string

@description('Azure region. Matches the existing resources.')
param location string = resourceGroup().location

@description('Short suffix that makes the vault name globally unique.')
param suffix string = 'k4q'

// Built-in role: Key Vault Secrets User (read secret values, nothing else).
// Role definition IDs are fixed GUIDs published by Microsoft.
var keyVaultSecretsUserRoleId = '4633458b-17de-408a-b874-0445c86b69e6'

var vaultName = 'kv-sami-${environment}-${suffix}'

// ---- Identities: one per program, so each can hold its own small set of roles ----

resource apiIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-booking-api-${environment}'
  location: location
}

resource agentIdentity 'Microsoft.ManagedIdentity/userAssignedIdentities@2023-01-31' = {
  name: 'id-booking-agent-${environment}'
  location: location
}

// ---- The vault ----

resource vault 'Microsoft.KeyVault/vaults@2023-07-01' = {
  name: vaultName
  location: location
  properties: {
    tenantId: subscription().tenantId
    sku: {
      family: 'A'
      name: 'standard'
    }
    // Access is granted by Azure roles (IAM), not by a separate access-policy list.
    enableRbacAuthorization: true
    // Deleted secrets can be recovered for 7 days.
    enableSoftDelete: true
    softDeleteRetentionInDays: 7
    // Everything reaches the vault through Azure, so no vault keys or old-style access.
    enabledForDeployment: false
    enabledForDiskEncryption: false
    enabledForTemplateDeployment: false
    publicNetworkAccess: 'Enabled'
    networkAcls: {
      defaultAction: 'Allow'
      bypass: 'AzureServices'
    }
  }
}

// ---- Role assignments: each identity may read secrets in THIS vault only ----

resource apiCanReadSecrets 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: vault
  name: guid(vault.id, apiIdentity.id, keyVaultSecretsUserRoleId)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', keyVaultSecretsUserRoleId)
    principalId: apiIdentity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

resource agentCanReadSecrets 'Microsoft.Authorization/roleAssignments@2022-04-01' = {
  scope: vault
  name: guid(vault.id, agentIdentity.id, keyVaultSecretsUserRoleId)
  properties: {
    roleDefinitionId: subscriptionResourceId('Microsoft.Authorization/roleDefinitions', keyVaultSecretsUserRoleId)
    principalId: agentIdentity.properties.principalId
    principalType: 'ServicePrincipal'
  }
}

output vaultName string = vault.name
output vaultUri string = vault.properties.vaultUri
output apiIdentityName string = apiIdentity.name
output agentIdentityName string = agentIdentity.name
