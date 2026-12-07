<#
.SYNOPSIS
  Create invite codes (or list users) on a running PaperReels API.

.DESCRIPTION
  Uses the admin endpoints with the ADMIN_TOKEN set on the server (Render → service → Environment).
  The token is read from $env:PAPERREELS_ADMIN_TOKEN, or asked for (hidden input).

.EXAMPLE
  ./scripts/invite.ps1 -Api https://paperreels-api.onrender.com -Count 3 -Note "lab friends"
  ./scripts/invite.ps1 -Api https://paperreels-api.onrender.com -Users
  ./scripts/invite.ps1 -Api https://paperreels-api.onrender.com -MakeAdmin PR-XXXX-XXXX   # the invite that user redeemed
  ./scripts/invite.ps1 -Api https://paperreels-api.onrender.com -MakeAdmin 3 -Revoke      # by user id (see -Users)
#>
param(
  [Parameter(Mandatory = $true)][string]$Api,
  [int]$Count = 1,
  [string]$Note = "",
  [int]$ExpiresDays = 30,
  [switch]$Users,
  # Make a user an admin (can create invites from the app): the invite code they redeemed, or their user id.
  [string]$MakeAdmin = "",
  [switch]$Revoke
)
$ErrorActionPreference = "Stop"
$base = $Api.TrimEnd("/")
if ($base -notmatch "/api$") { $base = "$base/api" }

$token = $env:PAPERREELS_ADMIN_TOKEN
if (-not $token) {
  $sec = Read-Host "Admin token" -AsSecureString
  $token = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
}
$headers = @{ "X-Admin-Token" = $token }

# The free Render instance may be asleep: the first request can take about a minute.
if ($MakeAdmin) {
  $body = @{ admin = -not $Revoke }
  if ($MakeAdmin -match '^\d+$') { $body.user_id = [int]$MakeAdmin } else { $body.invite_code = $MakeAdmin }
  $r = Invoke-RestMethod -Method Post -Uri "$base/admin/admins" -Headers $headers -ContentType "application/json" `
    -Body ($body | ConvertTo-Json) -TimeoutSec 120
  $state = if ($r.is_admin) { "is now an admin" } else { "is no longer an admin" }
  Write-Host "$($r.name) (id $($r.id)) $state"
  return
}
if ($Users) {
  Invoke-RestMethod -Method Get -Uri "$base/admin/users" -Headers $headers -TimeoutSec 120 |
    Select-Object id, name, username, is_admin, has_password, created_at, last_seen_at, devices, saved, invited_by |
    Format-Table -AutoSize
  return
}
$body = @{ count = $Count; expires_days = $ExpiresDays }
if ($Note) { $body.note = $Note }
$res = Invoke-RestMethod -Method Post -Uri "$base/admin/invites" -Headers $headers -ContentType "application/json" `
  -Body ($body | ConvertTo-Json) -TimeoutSec 120
$res.codes
