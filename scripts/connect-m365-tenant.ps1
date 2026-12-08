#Requires -Version 7.4
# ExchangeOnlineManagement 3.7+ needs .NET 8, which means PowerShell 7.4 or later.
<#
.SYNOPSIS
  Target-tenant half of a microsoft-graph connection. Run as a Global Admin of the target tenant.
  Adds the Patchbay app to the tenant, shares the listed SharePoint sites with it (read), and limits
  its mail and calendar access to the listed mailboxes with Exchange RBAC for Applications. Re-runnable.
.EXAMPLE
  ./scripts/connect-m365-tenant.ps1 -TenantDomain club.onmicrosoft.com -AppId <appId> -Mailboxes info@club.org -Sites https://club.sharepoint.com/sites/Board
#>
param(
  [Parameter(Mandatory)] [string] $TenantDomain,
  [Parameter(Mandatory)] [guid] $AppId,
  [string[]] $Mailboxes = @(),
  [string[]] $Sites = @()
)
$ErrorActionPreference = "Stop"
# `pwsh -File` passes "a,b" as one string, so split here as well.
$Mailboxes = @($Mailboxes -split "," | ForEach-Object Trim | Where-Object { $_ })
$Sites = @($Sites -split "," | ForEach-Object Trim | Where-Object { $_ })

foreach ($m in "Microsoft.Graph.Authentication", "ExchangeOnlineManagement") {
  if (-not (Get-Module -ListAvailable $m)) { Install-Module $m -Scope CurrentUser -Force }
}

Write-Host "Signing in to Microsoft Graph for $TenantDomain"
Connect-MgGraph -TenantId $TenantDomain -NoWelcome -Scopes Application.ReadWrite.All, AppRoleAssignment.ReadWrite.All, Sites.FullControl.All
$sp = (Invoke-MgGraphRequest GET "/v1.0/servicePrincipals?`$filter=appId eq '$AppId'").value | Select-Object -First 1
if (-not $sp) { $sp = Invoke-MgGraphRequest POST "/v1.0/servicePrincipals" -Body @{ appId = "$AppId" } }
Write-Host "App in tenant: $($sp.displayName) ($($sp.id))"

if ($Sites) {
  $graph = (Invoke-MgGraphRequest GET "/v1.0/servicePrincipals?`$filter=appId eq '00000003-0000-0000-c000-000000000000'").value[0]
  $roleId = ($graph.appRoles | Where-Object { $_.value -eq "Sites.Selected" }).id
  $granted = (Invoke-MgGraphRequest GET "/v1.0/servicePrincipals/$($sp.id)/appRoleAssignments").value | Where-Object { $_.appRoleId -eq $roleId }
  if (-not $granted) {
    Invoke-MgGraphRequest POST "/v1.0/servicePrincipals/$($sp.id)/appRoleAssignments" -Body @{
      principalId = $sp.id; resourceId = $graph.id; appRoleId = $roleId
    } | Out-Null
  }
  foreach ($site in $Sites) {
    $u = [Uri]$site
    $path = $u.AbsolutePath.TrimEnd("/")
    $siteId = (Invoke-MgGraphRequest GET "/v1.0/sites/$($u.Host)$($path ? ":$path" : '')").id
    $existing = (Invoke-MgGraphRequest GET "/v1.0/sites/$siteId/permissions").value |
      Where-Object { $_.grantedToIdentities.application.id -contains "$AppId" }
    if (-not $existing) {
      Invoke-MgGraphRequest POST "/v1.0/sites/$siteId/permissions" -Body @{
        roles = @("read"); grantedToIdentities = @(@{ application = @{ id = "$AppId"; displayName = $sp.displayName } })
      } | Out-Null
    }
    Write-Host "Site shared (read): $site"
  }
}

if ($Mailboxes) {
  Write-Host "Signing in to Exchange Online"
  Connect-ExchangeOnline -Organization $TenantDomain -ShowBanner:$false

  # Retries while a one-time org change (Enable-OrganizationCustomization) is still being applied.
  function Invoke-WithRetry([scriptblock] $Action) {
    for ($i = 1; ; $i++) {
      try { return & $Action }
      catch {
        if ($i -ge 20 -or $_.Exception.Message -notmatch "OrganizationCustomization|dehydrated|isn't currently allowed") { throw }
        Write-Host "  Exchange is still applying organization customization, retrying in 30s ($i/20)"
        Start-Sleep 30
      }
    }
  }

  # Small tenants start without customization; custom scopes need this one-time switch.
  if ((Get-OrganizationConfig).IsDehydrated) {
    Write-Host "Enabling organization customization (one-time)"
    try { Enable-OrganizationCustomization } catch { Write-Host "  $($_.Exception.Message)" }
  }

  if (-not (Get-ServicePrincipal -Identity $sp.id -ErrorAction SilentlyContinue)) {
    New-ServicePrincipal -AppId "$AppId" -ObjectId $sp.id -DisplayName $sp.displayName | Out-Null
  }

  # The scope filter matches primary SMTP addresses, so resolve each address to its mailbox first.
  $primary = foreach ($m in $Mailboxes) {
    $mbx = try { Get-EXOMailbox -Identity $m -Properties PrimarySmtpAddress, UserPrincipalName -ErrorAction Stop } catch { $null }
    if (-not $mbx) { Write-Warning "$m is not a mailbox (a group or distribution list?), skipped."; continue }
    if ($mbx.UserPrincipalName -ne $m) {
      Write-Warning "${m}: use $($mbx.UserPrincipalName) in patchbay.yaml (Graph finds mailboxes by user principal name)."
    }
    "$($mbx.PrimarySmtpAddress)"
  }
  if (-not $primary) { throw "None of the given addresses is a mailbox." }

  $scope = "$($sp.displayName) mailboxes"
  $filter = ($primary | ForEach-Object { "PrimarySmtpAddress -eq '$_'" }) -join " -or "
  $existingScope = try { Get-ManagementScope -Identity $scope -ErrorAction Stop } catch { $null }
  if ($existingScope) {
    Invoke-WithRetry { Set-ManagementScope -Identity $scope -RecipientRestrictionFilter $filter }
  } else {
    Invoke-WithRetry { New-ManagementScope -Name $scope -RecipientRestrictionFilter $filter | Out-Null }
  }
  foreach ($role in "Application Mail.Read", "Application Calendars.Read") {
    $name = "$($sp.displayName) $role"
    $existing = try { Get-ManagementRoleAssignment -Identity $name -ErrorAction Stop } catch { $null }
    if (-not $existing) {
      Invoke-WithRetry { New-ManagementRoleAssignment -Name $name -App $sp.id -Role $role -CustomResourceScope $scope | Out-Null }
    }
  }
  Write-Host "Mailbox access limited to: $($primary -join ', ')"
  foreach ($m in $primary) {
    try {
      Test-ServicePrincipalAuthorization -Identity $sp.id -Resource $m -ErrorAction Stop |
        Format-Table @{ n = "Mailbox"; e = { $m } }, RoleName, InScope -HideTableHeaders
    } catch { Write-Host "  Could not verify $m yet: $($_.Exception.Message)" }
  }
  Disconnect-ExchangeOnline -Confirm:$false
}

Disconnect-MgGraph | Out-Null
Write-Host "Done. Exchange can take up to 2 hours to apply new role assignments."
