# Orca-Server verwalten (Windows, Docker Desktop). Gleiche Befehle wie orca-server.sh. Details: README.md.
#
#   .\orca-server.ps1 install [-Url <hostname>] [-Tls off|auto|internal] [-HttpPort <n>] [-HttpsPort <n>]
#                             [-Version <x.y.z|latest>] [-Start] [-Force]
#   .\orca-server.ps1 login -GhcrUser <benutzer>      (Token: Umgebungsvariable ORCA_GHCR_TOKEN, Standardeingabe oder Abfrage)
#   .\orca-server.ps1 check | url
#   .\orca-server.ps1 start | stop | status | logs [dienst]
#   .\orca-server.ps1 update [version]      (ohne Angabe: latest)
#   .\orca-server.ps1 uninstall [-Purge] [-Yes]
param(
  [Parameter(Mandatory = $true, Position = 0)][ValidateSet("install", "login", "check", "url", "start", "stop", "status", "logs", "update", "uninstall")][string]$Command,
  # update: Version (1.2.3 oder latest); logs: Name eines Dienstes (server, postgres, caddy).
  [Parameter(Position = 1)][string]$Arg,
  # install: öffentlicher Hostname und TLS-Modus.
  [string]$Url = "localhost",
  [ValidateSet("off", "auto", "internal")][string]$Tls = "off",
  # install: Host-Ports von Caddy (Standard 80 / 443); Version der Images (Standard: Version des Bundles).
  [ValidateRange(1, 65535)][int]$HttpPort = 80,
  [ValidateRange(1, 65535)][int]$HttpsPort = 443,
  [string]$Version = "",
  # install: nach dem Einrichten Images ziehen und den Stack starten (vorher login).
  [switch]$Start,
  # login: GitHub-Benutzer für ghcr.io.
  [string]$GhcrUser = "",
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

# Frisch installiertes Docker Desktop steht im PATH erst nach einer neuen Anmeldung: Standardordner ergänzen.
if ($env:ProgramFiles -and -not (Get-Command docker -ErrorAction SilentlyContinue)) {
  $dockerBin = Join-Path $env:ProgramFiles "Docker\Docker\resources\bin"
  if (Test-Path (Join-Path $dockerBin "docker.exe")) { $env:PATH = "$dockerBin;$env:PATH" }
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

function Protect-EnvFile {
  # .env enthält das Datenbank-Passwort: unter Windows nur Administratoren, SYSTEM und der aktuelle Benutzer.
  if (-not $IsWindows -and $PSVersionTable.PSEdition -eq "Core") { return }
  $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
  & icacls.exe $envFile /inheritance:r /grant:r "*S-1-5-32-544:F" "*S-1-5-18:F" "${user}:F" | Out-Null
  if ($LASTEXITCODE -ne 0) { Write-Warning "Zugriffsrechte von .env konnten nicht eingeschränkt werden." }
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

# Exit-Codes von «check»: 0 bereit, 10 Docker fehlt, 11 Compose v2 fehlt, 12 Docker-Daemon antwortet nicht.
function Get-DockerState {
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) { return 10 }
  docker compose version *> $null
  if ($LASTEXITCODE -ne 0) { return 11 }
  docker info *> $null
  if ($LASTEXITCODE -ne 0) { return 12 }
  return 0
}

switch ($Command) {
  "check" {
    $state = Get-DockerState
    switch ($state) {
      0 { Write-Host "Docker ist bereit." }
      10 { Write-Host "Docker ist nicht installiert." }
      11 { Write-Host "«docker compose» (Compose v2) fehlt." }
      12 { Write-Host "Der Docker-Daemon antwortet nicht." }
    }
    exit $state
  }
  "url" {
    Assert-Env
    Write-Host (Get-PublicUrl)
  }
  "login" {
    if (-not $GhcrUser) { throw "-GhcrUser fehlt." }
    if ($GhcrUser -notmatch "^[A-Za-z0-9][A-Za-z0-9-]*$") { throw "Ungültiger GitHub-Benutzername." }
    Test-Docker
    # Das Token nie als Argument: Umgebungsvariable, Standardeingabe oder verdeckte Abfrage.
    $token = $env:ORCA_GHCR_TOKEN
    $env:ORCA_GHCR_TOKEN = $null
    if (-not $token -and [Console]::IsInputRedirected) { $token = [Console]::In.ReadLine() }
    if (-not $token) {
      $secure = Read-Host "GitHub-Token (read:packages)" -AsSecureString
      $token = [System.Runtime.InteropServices.Marshal]::PtrToStringAuto([System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
    }
    if (-not $token) { throw "Kein Token angegeben." }
    $token.Trim() | docker login ghcr.io -u $GhcrUser --password-stdin
    if ($LASTEXITCODE -ne 0) { throw "Anmeldung bei ghcr.io fehlgeschlagen. Token (read:packages) und Benutzername prüfen." }
    $token = $null
  }
  "install" {
    $hostName = $Url -replace "^https?://", "" -replace "/.*$", ""
    if (-not $hostName) { throw "-Url darf nicht leer sein." }
    if ($hostName -notmatch "^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$") { throw "Ungültiger Hostname «$hostName»." }
    if ($Version) {
      $Version = $Version -replace "^v", ""
      if ($Version -ne "latest" -and $Version -notmatch "^\d+\.\d+\.\d+$") { throw "Ungültige Version «$Version» (erwartet: 1.2.3 oder latest)." }
      $bundleVersion = $Version
    }
    Test-Docker
    if ((Test-Path $envFile) -and -not $Force) {
      Write-Host ".env besteht bereits und bleibt unverändert, nur ORCA_VERSION wird gesetzt (neu erzeugen mit -Force; das ändert das Datenbank-Passwort)."
      Set-EnvValue "ORCA_VERSION" $bundleVersion
    } else {
      $pw = New-RandomPassword
      Copy-Item ".env.example" $envFile -Force
      Protect-EnvFile
      Set-EnvValue "ORCA_VERSION" $bundleVersion
      Set-EnvValue "ORCA_PUBLIC_URL" $hostName
      Set-EnvValue "ORCA_TLS_MODE" $Tls
      Set-EnvValue "ORCA_HTTP_PORT" "$HttpPort"
      Set-EnvValue "ORCA_HTTPS_PORT" "$HttpsPort"
      Set-EnvValue "POSTGRES_PASSWORD" $pw
      Set-EnvValue "DATABASE_URL" ("postgres://{0}:{1}@postgres:5432/{2}" -f (Get-EnvValue "POSTGRES_USER"), $pw, (Get-EnvValue "POSTGRES_DB"))
      Write-Host ".env erstellt (Version $bundleVersion, Adresse $hostName, TLS $Tls)."
    }
    if (-not $Start) { Write-Host @"

Die Images liegen in einer privaten GitHub-Container-Registry. Einmalig anmelden, mit einem Personal Access Token
(classic) mit Berechtigung read:packages:
  docker login ghcr.io -u <github-benutzer>      (das Token als Passwort eingeben)

Danach: .\orca-server.ps1 start
"@ }
    if ($Start) {
      Invoke-Compose pull
      Invoke-Compose up -d --wait
      Write-Host ""
      Write-Host "Orca läuft: $(Get-PublicUrl)  (Status für den Instanz-Admin: $(Get-PublicUrl)/admin)"
    }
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
