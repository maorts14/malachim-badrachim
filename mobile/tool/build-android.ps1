[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('development', 'integration', 'production')]
    [string]$Environment,

    [ValidateSet('debug', 'release')]
    [string]$Mode = 'release',

    [string]$ApiBaseUrl
)

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$configPath = Join-Path $projectRoot "config/$Environment.json"

if (-not (Test-Path -LiteralPath $configPath)) {
    throw "Missing $configPath. Copy config/$Environment.json.example, set the real endpoint and token, then retry."
}

$config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
foreach ($name in 'ENV', 'API_BASE_URL', 'MAPBOX_ACCESS_TOKEN') {
    if ([string]::IsNullOrWhiteSpace($config.$name)) {
        throw "$configPath must define a non-empty $name."
    }
}
if ($config.ENV -ne $Environment) {
    throw "$configPath declares ENV=$($config.ENV), expected $Environment."
}

$resolvedApiBaseUrl = if ($ApiBaseUrl) { $ApiBaseUrl } else { [string]$config.API_BASE_URL }
if ($resolvedApiBaseUrl -match 'replace-with') {
    throw "$configPath still contains a placeholder API_BASE_URL."
}
if ($config.MAPBOX_ACCESS_TOKEN -match 'replace-with') {
    throw "$configPath still contains a placeholder MAPBOX_ACCESS_TOKEN."
}
if ($Environment -ne 'development' -and -not $resolvedApiBaseUrl.StartsWith('https://')) {
    throw "$Environment builds require an HTTPS API_BASE_URL."
}

Push-Location $projectRoot
try {
    $arguments = @(
        'build', 'apk', "--$Mode",
        "--dart-define=ENV=$Environment",
        "--dart-define=API_BASE_URL=$resolvedApiBaseUrl",
        "--dart-define=MAPBOX_ACCESS_TOKEN=$($config.MAPBOX_ACCESS_TOKEN)"
    )
    & flutter @arguments
    if ($LASTEXITCODE -ne 0) {
        throw "flutter build apk failed with exit code $LASTEXITCODE."
    }

    $apk = Join-Path $projectRoot "build/app/outputs/flutter-apk/app-$Mode.apk"
    if (-not (Test-Path -LiteralPath $apk)) {
        throw "Flutter reported success but did not create $apk."
    }
    $releaseDirectory = Join-Path $projectRoot 'build/releases'
    New-Item -ItemType Directory -Force -Path $releaseDirectory | Out-Null
    $destination = Join-Path $releaseDirectory "rescue-alert-$Environment-$Mode.apk"
    Copy-Item -LiteralPath $apk -Destination $destination -Force
    Write-Output "Built $destination"
}
finally {
    Pop-Location
}
