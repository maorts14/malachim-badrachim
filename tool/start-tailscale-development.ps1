[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$tailscale = Get-Command tailscale -ErrorAction Stop
$tailscaleIp = @(& $tailscale.Source ip -4 | Where-Object { $_ })[0]
if (-not $tailscaleIp) {
    throw 'Tailscale did not report an IPv4 address. Connect Tailscale, then retry.'
}

$env:TAILSCALE_IP = $tailscaleIp
docker compose -f docker-compose.local.yml -f docker-compose.tailscale.yml up -d backend livekit
if ($LASTEXITCODE -ne 0) {
    throw "Could not start the Tailscale development services (exit code $LASTEXITCODE)."
}

$deadline = (Get-Date).AddSeconds(60)
do {
    $health = docker inspect --format '{{.State.Health.Status}}' rescue-alert-local-backend-1 2>$null
    if ($health -eq 'healthy') { break }
    Start-Sleep -Seconds 2
} while ((Get-Date) -lt $deadline)

if ($health -ne 'healthy') {
    throw "Backend did not become healthy (last state: $health)."
}

Write-Output "Tailscale development services are ready. API: http://${tailscaleIp}:8004  LiveKit: ws://${tailscaleIp}:7880"
