#Requires -Version 7.3
<#
.SYNOPSIS
  Hosting-tenant half of a microsoft-graph connection (D9): creates the connection's multi-tenant app
  and lets it trust Patchbay's managed identity. Re-runnable. Run after deploy.ps1, signed in with `az login`
  to the hosting tenant. Then run connect-m365-tenant.ps1 as an admin of the target tenant.
.EXAMPLE
  ./scripts/add-m365-connection.ps1 -Alias club -ResourceGroup rg-patchbay
#>
param(
  [Parameter(Mandatory)] [ValidatePattern("^[a-z0-9][a-z0-9-]*$")] [string] $Alias,
  [Parameter(Mandatory)] [string] $ResourceGroup,
  [string] $Name = "patchbay"
)
$ErrorActionPreference = "Stop"
# PSNativeCommandUseErrorActionPreference is experimental before PowerShell 7.4, so check az exit codes here.
$azExe = (Get-Command az -CommandType Application | Select-Object -First 1).Source
function az { & $azExe @args; if ($LASTEXITCODE) { throw "az $($args[0..2] -join ' ') failed" } }

$hostTenant = az account show --query tenantId -o tsv
$miPrincipal = az identity show -g $ResourceGroup -n "id-$Name" --query principalId -o tsv
$displayName = "Patchbay - $Alias"

# Exact match: --display-name is a prefix filter ("club" would also find "club2").
$appId = az ad app list --filter "displayName eq '$displayName'" --query "[0].appId" -o tsv
if (-not $appId) {
  $appId = az ad app create --display-name $displayName --sign-in-audience AzureADMultipleOrgs --query appId -o tsv
}

# Only Sites.Selected is requested: it grants nothing until a site is shared with the app.
# Mail and calendar come from Exchange RBAC for Applications in the target tenant, not from Entra.
$graphAppId = "00000003-0000-0000-c000-000000000000"
$sitesSelected = az ad sp show --id $graphAppId --query "appRoles[?value=='Sites.Selected'].id | [0]" -o tsv
$file = New-TemporaryFile
try {
  @{ requiredResourceAccess = @(@{ resourceAppId = $graphAppId; resourceAccess = @(@{ id = $sitesSelected; type = "Role" }) }) } |
    ConvertTo-Json -Depth 5 | Set-Content $file
  $appObjectId = az ad app show --id $appId --query id -o tsv
  az rest --method PATCH --url "https://graph.microsoft.com/v1.0/applications/$appObjectId" --body "@$file" --headers "Content-Type=application/json" | Out-Null

  if (-not (az ad app federated-credential list --id $appId --query "[?name=='patchbay-mi'].name" -o tsv)) {
    @{
      name      = "patchbay-mi"
      issuer    = "https://login.microsoftonline.com/$hostTenant/v2.0"
      subject   = $miPrincipal
      audiences = @("api://AzureADTokenExchange")
    } | ConvertTo-Json | Set-Content $file
    az ad app federated-credential create --id $appId --parameters "@$file" -o none
  }
} finally { Remove-Item $file }

Write-Host @"
App "$displayName" is ready: $appId

Next, as an admin of the target tenant:
  ./scripts/connect-m365-tenant.ps1 -TenantDomain <tenant>.onmicrosoft.com -AppId $appId -Mailboxes a@x.org,b@x.org -Sites https://<tenant>.sharepoint.com/sites/<site>

Then add to patchbay.yaml and run deploy.ps1:
  ${Alias}:
    plug: microsoft-graph
    tenantId: "<tenant>.onmicrosoft.com"
    clientId: "$appId"
    mailboxes: [...]
    sites: [...]
    tools: [mail_search, mail_read, mail_thread, calendar_list, files_search, files_list, files_read, list_items]
"@
