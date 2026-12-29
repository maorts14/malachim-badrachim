[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('development', 'integration', 'production')]
    [string]$Environment,

    [ValidateSet('debug', 'release')]
    [string]$Mode = 'release',

    [ValidateSet('apk', 'appbundle')]
    [string]$Format = 'apk',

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
if ($Format -eq 'appbundle' -and $Mode -ne 'release') {
    throw 'App bundles must use release mode.'
}
$signingFile = if ($Environment -eq 'integration') { 'key.properties' } else { "$Environment-key.properties" }
if ($Mode -eq 'release' -and -not (Test-Path -LiteralPath (Join-Path $projectRoot "android/$signingFile"))) {
    throw "Release signing is not configured. Add android/$signingFile and a secure upload keystore."
}

$previousSigningEnvironment = $env:ANGELS_SIGNING_ENV
$env:ANGELS_SIGNING_ENV = $Environment
Push-Location $projectRoot
try {
    $arguments = @(
        'build', $Format, "--$Mode", '--flavor', $Environment,
        "--dart-define=ENV=$Environment",
        "--dart-define=API_BASE_URL=$resolvedApiBaseUrl",
        "--dart-define=MAPBOX_ACCESS_TOKEN=$($config.MAPBOX_ACCESS_TOKEN)"
    )
    & flutter @arguments
    if ($LASTEXITCODE -ne 0) {
        throw "flutter build $Format failed with exit code $LASTEXITCODE."
    }

    $artifact = if ($Format -eq 'appbundle') {
        Join-Path $projectRoot "build/app/outputs/bundle/${Environment}Release/app-$Environment-release.aab"
    } else {
        Join-Path $projectRoot "build/app/outputs/flutter-apk/app-$Environment-$Mode.apk"
    }
    if (-not (Test-Path -LiteralPath $artifact)) {
        throw "Flutter reported success but did not create $artifact."
    }
    $releaseDirectory = Join-Path $projectRoot 'build/releases'
    New-Item -ItemType Directory -Force -Path $releaseDirectory | Out-Null
    $extension = if ($Format -eq 'appbundle') { 'aab' } else { 'apk' }
    $destination = Join-Path $releaseDirectory "rescue-alert-$Environment-$Mode.$extension"
    Copy-Item -LiteralPath $artifact -Destination $destination -Force
    Write-Output "Built $destination"
}
finally {
    Pop-Location
    $env:ANGELS_SIGNING_ENV = $previousSigningEnvironment
}
