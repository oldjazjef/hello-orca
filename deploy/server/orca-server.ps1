# Orca-Server verwalten (Windows, Docker Desktop). Gleiche Befehle wie orca-server.sh. Details: README.md.
#
#   .\orca-server.ps1 install [-Url <hostname>] [-Tls off|auto|internal] [-Force]
#   .\orca-server.ps1 start | stop | status | logs [dienst]
#   .\orca-server.ps1 update [version]      (ohne Angabe: latest)
#   .\orca-server.ps1 uninstall [-Purge] [-Yes]
param(
  [Parameter(Mandatory = $true, Position = 0)][ValidateSet("install", "start", "stop", "status", "logs", "update", "uninstall")][string]$Command,
  # update: Version (1.2.3 oder latest); logs: Name eines Dienstes (server, postgres, caddy).
  [Parameter(Position = 1)][string]$Arg,
  # install: öffentlicher Hostname und TLS-Modus.
  [string]$Url = "localhost",
  [ValidateSet("off", "auto", "internal")][string]$Tls = "off",
  # install: bestehende .env neu erzeugen (ändert das Datenbank-Passwort).
  [switch]$Force,
  # uninstall: auch die Volumes (Datenbank, Dateien, Zertifikate) löschen.
  [switch]$Purge,
  # uninstall -Purge: ohne Rückfrage.
  [switch]$Yes
)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

# Die Version des Bundles steht in VERSION (beim Bauen des Releases geschrieben).
$bundleVersion = "latest"
if (Test-Path "VERSION") {
  $v = (Get-Content "VERSION" -Raw).Trim()
  if ($v) { $bundleVersion = $v }
}
$envFile = Join-Path $PSScriptRoot ".env"
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Invoke-Docker {
  & docker @args
  if ($LASTEXITCODE -ne 0) { throw "docker $($args -join ' ') ist fehlgeschlagen (Exit-Code $LASTEXITCODE)." }
}

function Invoke-Compose {
  Invoke-Docker compose --env-file .env @args
}

function Test-Docker {
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw "Docker fehlt. Docker Desktop installieren: https://docs.docker.com/desktop/setup/install/windows-install/"
  }
  docker compose version *> $null
  if ($LASTEXITCODE -ne 0) { throw "«docker compose» (Compose v2) fehlt. Docker Desktop aktualisieren." }
  docker info *> $null
  if ($LASTEXITCODE -ne 0) { throw "Der Docker-Daemon antwortet nicht (läuft Docker Desktop?)." }
}

function Assert-Env {
  if (-not (Test-Path $envFile)) { throw ".env fehlt. Zuerst «.\orca-server.ps1 install» ausführen." }
}

function Get-EnvValue([string]$Key) {
  $line = Get-Content $envFile | Where-Object { $_ -like "$Key=*" } | Select-Object -Last 1
  if ($line) { return $line.Substring($Key.Length + 1) }
  return ""
}

# Setzt KEY=VALUE in .env (ersetzt eine vorhandene oder auskommentierte Zeile, sonst anhängen). UTF-8 ohne BOM, LF.
function Set-EnvValue([string]$Key, [string]$Value) {
  $lines = @(Get-Content $envFile)
  $done = $false
  $out = foreach ($line in $lines) {
    if ($line.StartsWith("$Key=") -or $line.StartsWith("# $Key=")) {
      if (-not $done) { "$Key=$Value"; $done = $true }
    } else {
      $line
    }
  }
  if (-not $done) { $out = @($out) + "$Key=$Value" }
  [System.IO.File]::WriteAllText($envFile, (($out -join "`n") + "`n"), $utf8)
}

function New-RandomPassword {
  $bytes = New-Object byte[] 24
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($bytes)
  $rng.Dispose()
  return (($bytes | ForEach-Object { $_.ToString("x2") }) -join "")
}

function Get-PublicUrl {
  $scheme = if ((Get-EnvValue "ORCA_TLS_MODE") -eq "off") { "http" } else { "https" }
  $hostName = Get-EnvValue "ORCA_PUBLIC_URL"
  if (-not $hostName) { $hostName = "localhost" }
  $port = if ($scheme -eq "http") { Get-EnvValue "ORCA_HTTP_PORT" } else { Get-EnvValue "ORCA_HTTPS_PORT" }
  $defaultPort = if ($scheme -eq "http") { "80" } else { "443" }
  if ($port -and $port -ne $defaultPort) { return "${scheme}://${hostName}:$port" }
  return "${scheme}://$hostName"
}

switch ($Command) {
  "install" {
    $hostName = $Url -replace "^https?://", "" -replace "/.*$", ""
    if (-not $hostName) { throw "-Url darf nicht leer sein." }
    Test-Docker
    if ((Test-Path $envFile) -and -not $Force) {
      Write-Host ".env besteht bereits und bleibt unverändert, nur ORCA_VERSION wird gesetzt (neu erzeugen mit -Force; das ändert das Datenbank-Passwort)."
      Set-EnvValue "ORCA_VERSION" $bundleVersion
    } else {
      $pw = New-RandomPassword
      Copy-Item ".env.example" $envFile -Force
      Set-EnvValue "ORCA_VERSION" $bundleVersion
      Set-EnvValue "ORCA_PUBLIC_URL" $hostName
      Set-EnvValue "ORCA_TLS_MODE" $Tls
      Set-EnvValue "POSTGRES_PASSWORD" $pw
      Set-EnvValue "DATABASE_URL" ("postgres://{0}:{1}@postgres:5432/{2}" -f (Get-EnvValue "POSTGRES_USER"), $pw, (Get-EnvValue "POSTGRES_DB"))
      Write-Host ".env erstellt (Version $bundleVersion, Adresse $hostName, TLS $Tls)."
    }
    Write-Host @"

Die Images liegen in einer privaten GitHub-Container-Registry. Einmalig anmelden, mit einem Personal Access Token
(classic) mit Berechtigung read:packages:
  docker login ghcr.io -u <github-benutzer>      (das Token als Passwort eingeben)

Danach: .\orca-server.ps1 start
"@
  }
  "start" {
    Test-Docker; Assert-Env
    Invoke-Compose up -d --wait
    Write-Host ""
    Write-Host "Orca läuft: $(Get-PublicUrl)  (Status für den Instanz-Admin: $(Get-PublicUrl)/admin)"
  }
  "stop" {
    Test-Docker; Assert-Env
    Invoke-Compose stop
  }
  "status" {
    Test-Docker; Assert-Env
    Write-Host "Version: $(Get-EnvValue 'ORCA_VERSION')   Adresse: $(Get-PublicUrl)"
    Invoke-Compose ps
  }
  "logs" {
    Test-Docker; Assert-Env
    $services = if ($Arg) { @($Arg) } else { @() }
    Invoke-Compose logs -f --tail 200 @services
  }
  "update" {
    Test-Docker; Assert-Env
    $version = if ($Arg) { $Arg -replace "^v", "" } else { "latest" }
    if ($version -ne "latest" -and $version -notmatch "^\d+\.\d+\.\d+$") {
      throw "Ungültige Version «$Arg» (erwartet: 1.2.3 oder latest)."
    }
    Set-EnvValue "ORCA_VERSION" $version
    Write-Host "ORCA_VERSION=$version"
    Invoke-Compose pull
    Invoke-Compose up -d --wait
    Write-Host "Aktualisiert auf $version."
  }
  "uninstall" {
    Test-Docker; Assert-Env
    if ($Purge) {
      if (-not $Yes) {
        $answer = Read-Host "Alle Daten (Datenbank, Dateien, Zertifikate) unwiderruflich löschen? Tippe «ja»"
        if ($answer -ne "ja") { throw "Abgebrochen." }
      }
      Invoke-Compose down --volumes
      Write-Host "Container und Volumes sind gelöscht."
    } else {
      Invoke-Compose down
      Write-Host "Container sind entfernt, die Daten (Volumes) bleiben erhalten. Auch die Daten löschen: -Purge."
    }
  }
}
