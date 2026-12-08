#Requires -Version 7.3
<#
.SYNOPSIS
  Deploys Patchbay to Azure Container Apps and registers its Entra app.
  Re-runnable: existing resources are reused. Run while signed in with `az login` to the hosting tenant.
.EXAMPLE
  ./scripts/deploy.ps1 -ResourceGroup rg-patchbay -Location westeurope -Owner you@contoso.onmicrosoft.com
#>
param(
  [Parameter(Mandatory)] [string] $ResourceGroup,
  [Parameter(Mandatory)] [string] $Owner,
  [string] $Location = "westeurope",
  [string] $Name = "patchbay",
  [switch] $LocalDockerBuild
)
$ErrorActionPreference = "Stop"
# PSNativeCommandUseErrorActionPreference is experimental before PowerShell 7.4, so check az exit codes here.
$azExe = (Get-Command az -CommandType Application | Select-Object -First 1).Source
function az { & $azExe @args; if ($LASTEXITCODE) { throw "az $($args[0..2] -join ' ') failed" } }

function Invoke-Graph([string] $Method, [string] $Url, $Body) {
  $file = New-TemporaryFile
  try {
    $Body | ConvertTo-Json -Depth 10 | Set-Content $file
    az rest --method $Method --url "https://graph.microsoft.com/v1.0$Url" --body "@$file" --headers "Content-Type=application/json" | Out-Null
  } finally { Remove-Item $file }
}

$tenantId = az account show --query tenantId -o tsv
$subId = az account show --query id -o tsv
$ownerId = az ad user show --id $Owner --query id -o tsv
az group create -n $ResourceGroup -l $Location --tags project=patchbay -o none
# Stable short suffix for globally unique names.
$hash = [Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes("$subId/$ResourceGroup"))
$suffix = [Convert]::ToHexString($hash).ToLower().Substring(0, 6)

Write-Host "Entra app registration"
# Exact match: --display-name is a prefix filter and would also find the "Patchbay - <alias>" apps.
$appId = az ad app list --filter "displayName eq 'Patchbay'" --query "[0].appId" -o tsv
if (-not $appId) {
  $appId = az ad app create --display-name "Patchbay" --sign-in-audience AzureADMyOrg --query appId -o tsv
}
$appObjectId = az ad app show --id $appId --query id -o tsv
$scopeId = az ad app show --id $appId --query "api.oauth2PermissionScopes[?value=='mcp'].id | [0]" -o tsv
if (-not $scopeId) { $scopeId = [guid]::NewGuid().ToString() }
Invoke-Graph PATCH "/applications/$appObjectId" @{
  identifierUris         = @("api://$appId")
  isFallbackPublicClient = $true
  publicClient           = @{ redirectUris = @("https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback") }
  api                    = @{
    requestedAccessTokenVersion = 2
    oauth2PermissionScopes      = @(@{
        id = $scopeId; value = "mcp"; type = "User"; isEnabled = $true
        adminConsentDisplayName = "Use Patchbay"; adminConsentDescription = "Call Patchbay tools as the signed-in user."
        userConsentDisplayName  = "Use Patchbay"; userConsentDescription  = "Call Patchbay tools as you."
      })
  }
}
$spId = az ad sp list --filter "appId eq '$appId'" --query "[0].id" -o tsv
if (-not $spId) { $spId = az ad sp create --id $appId --query id -o tsv }
# Only assigned users can get a token at all; the server checks the owner list on top.
Invoke-Graph PATCH "/servicePrincipals/$spId" @{ appRoleAssignmentRequired = $true }
$assigned = az rest --url "https://graph.microsoft.com/v1.0/servicePrincipals/$spId/appRoleAssignedTo" --query "value[?principalId=='$ownerId'] | length(@)" -o tsv
if ($assigned -eq "0") {
  Invoke-Graph POST "/servicePrincipals/$spId/appRoleAssignedTo" @{
    principalId = $ownerId; resourceId = $spId; appRoleId = "00000000-0000-0000-0000-000000000000"
  }
}

Write-Host "Log Analytics (daily cap 0.1 GB, 30 days)"
$law = "log-$Name"
az monitor log-analytics workspace create -g $ResourceGroup -n $law -l $Location --retention-time 30 --quota 0.1 -o none
$lawId = az monitor log-analytics workspace show -g $ResourceGroup -n $law --query customerId -o tsv
$lawKey = az monitor log-analytics workspace get-shared-keys -g $ResourceGroup -n $law --query primarySharedKey -o tsv

Write-Host "Container registry and image"
$acr = "acr$Name$suffix"
az acr create -g $ResourceGroup -n $acr --sku Basic --admin-enabled false -o none
$tag = Get-Date -Format "yyyyMMddHHmmss"
$image = "$acr.azurecr.io/patchbay:$tag"
if ($LocalDockerBuild) {
  az acr login -n $acr
  docker build -t $image .
  docker push $image
} else {
  az acr build -r $acr -t "patchbay:$tag" . --no-logs -o none
}

Write-Host "Managed identity (the credential for Microsoft connections, D9)"
$mi = "id-$Name"
az identity create -g $ResourceGroup -n $mi -l $Location -o none
$miId = az identity show -g $ResourceGroup -n $mi --query id -o tsv
$miClientId = az identity show -g $ResourceGroup -n $mi --query clientId -o tsv

Write-Host "Container Apps environment and app"
$envName = "cae-$Name"
if (-not (az containerapp env list -g $ResourceGroup --query "[?name=='$envName'].id" -o tsv)) {
  az containerapp env create -g $ResourceGroup -n $envName -l $Location `
    --logs-workspace-id $lawId --logs-workspace-key $lawKey -o none
}
$domain = az containerapp env show -g $ResourceGroup -n $envName --query properties.defaultDomain -o tsv
$publicUrl = "https://ca-$Name.$domain"
$envVars = "AUTH_TENANT_ID=$tenantId", "AUTH_CLIENT_ID=$appId", "AUTH_OWNERS=$ownerId", "PUBLIC_URL=$publicUrl", "AZURE_CLIENT_ID=$miClientId"
# The local patchbay.yaml (gitignored) is passed as a secret (D10). Without it, Patchbay starts with no connections.
$configFile = Join-Path $PSScriptRoot ".." "patchbay.yaml"
$configB64 = $null
if (Test-Path $configFile) {
  $configB64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes($configFile))
  $envVars += "PATCHBAY_CONFIG_B64=secretref:patchbay-config"
}
if (az containerapp list -g $ResourceGroup --query "[?name=='ca-$Name'].id" -o tsv) {
  az containerapp identity assign -g $ResourceGroup -n "ca-$Name" --user-assigned $miId -o none
  if ($configB64) { az containerapp secret set -g $ResourceGroup -n "ca-$Name" --secrets "patchbay-config=$configB64" -o none }
  az containerapp update -g $ResourceGroup -n "ca-$Name" --image $image --set-env-vars @envVars -o none
} else {
  $secretArgs = $configB64 ? @("--secrets", "patchbay-config=$configB64") : @()
  az containerapp create -g $ResourceGroup -n "ca-$Name" --environment $envName --image $image `
    --registry-server "$acr.azurecr.io" --registry-identity system --user-assigned $miId `
    --ingress external --target-port 3000 --min-replicas 0 --max-replicas 1 `
    --cpu 0.25 --memory 0.5Gi @secretArgs --env-vars @envVars -o none
}

Write-Host "Done. Add this URL as a custom connector in Claude: $publicUrl/mcp"
