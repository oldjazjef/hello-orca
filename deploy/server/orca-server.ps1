# Orca-Server verwalten (Windows, Docker Desktop). Gleiche Befehle wie orca-server.sh. Details: README.md.
#
#   .\orca-server.ps1 install [-ImageFile <pfad>] [-Url <hostname>] [-Tls off|auto|internal] [-HttpPort <n>]
#                             [-HttpsPort <n>] [-Version <x.y.z>] [-Start] [-Force]
#   .\orca-server.ps1 load <pfad>           (Image-Datei orca-server-image-<version>.tar.gz laden: docker load)
#   .\orca-server.ps1 check | url
#   .\orca-server.ps1 start | stop | status | logs [dienst]
#   .\orca-server.ps1 update [<pfad>]       (neue Image-Datei laden, ORCA_VERSION daraus setzen, neu starten)
#   .\orca-server.ps1 uninstall [-Purge] [-Yes]
#
# Das Server-Image kommt als Datei aus dem Release (kein Registry-Login nötig). Ohne -ImageFile bzw. <pfad> sucht
# das Skript orca-server-image-*.tar.gz neben sich und im aktuellen Ordner.
param(
  [Parameter(Mandatory = $true, Position = 0)][ValidateSet("install", "load", "check", "url", "start", "stop", "status", "logs", "update", "uninstall")][string]$Command,
  # load/update: Pfad der Image-Datei; logs: Name eines Dienstes (server, postgres, caddy).
  [Parameter(Position = 1)][string]$Arg,
  # install: öffentlicher Hostname und TLS-Modus.
  [string]$Url = "localhost",
  [ValidateSet("off", "auto", "internal")][string]$Tls = "off",
  # install: Host-Ports von Caddy (Standard 80 / 443); Version des Images (Standard: Version der Image-Datei bzw. des Bundles).
  [ValidateRange(1, 65535)][int]$HttpPort = 80,
  [ValidateRange(1, 65535)][int]$HttpsPort = 443,
  [string]$Version = "",
  # install: nach dem Einrichten den Stack starten (das Server-Image muss geladen sein).
  [switch]$Start,
  # install: Image-Datei (orca-server-image-<version>.tar.gz), wird vor dem Einrichten geladen.
  [string]$ImageFile = "",
  # install: bestehende .env neu erzeugen (ändert das Datenbank-Passwort).
  [switch]$Force,
  # uninstall: auch die Volumes (Datenbank, Dateien, Zertifikate) löschen.
  [switch]$Purge,
  # uninstall -Purge: ohne Rückfrage.
  [switch]$Yes
)
$ErrorActionPreference = "Stop"
$startDir = (Get-Location).Path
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

# Neueste Image-Datei orca-server-image-*.tar(.gz) neben dem Skript oder im Ordner, aus dem es aufgerufen wurde.
function Find-ImageFile {
  foreach ($d in @($PSScriptRoot, $startDir)) {
    $found = @(Get-ChildItem -Path $d -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -like "orca-server-image-*.tar.gz" -or $_.Name -like "orca-server-image-*.tar" })
    if ($found.Count -gt 0) {
      return ($found | Sort-Object { if ($_.Name -match "(\d+)\.(\d+)\.(\d+)") { [int]$Matches[1] * 1000000 + [int]$Matches[2] * 1000 + [int]$Matches[3] } else { 0 } } | Select-Object -Last 1).FullName
    }
  }
  return ""
}

# Lädt die Image-Datei (docker load, .tar oder .tar.gz) und gibt die Version des orca-server-Images zurück.
function Import-ImageFile([string]$File) {
  $path = $File
  if (-not [System.IO.Path]::IsPathRooted($path)) { $path = Join-Path $startDir $path }
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
    throw "Image-Datei «$File» nicht gefunden. Die Datei orca-server-image-<version>.tar.gz aus dem Release herunterladen."
  }
  Write-Host "Lade Image-Datei $path (das kann einige Minuten dauern) ..."
  # docker schreibt den Fortschritt nach stderr; ohne «Continue» würde PowerShell das als Fehler werten.
  $prev = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { $lines = @(& docker load -i $path 2>&1 | ForEach-Object { "$_" }) } finally { $ErrorActionPreference = $prev }
  $code = $LASTEXITCODE
  foreach ($l in $lines) { Write-Host $l }
  if ($code -ne 0) {
    throw "«docker load» ist fehlgeschlagen (Exit-Code $code). Ist die Datei vollständig heruntergeladen und ein Docker-Image (orca-server-image-<version>.tar.gz)?"
  }
  $ref = $lines | ForEach-Object { if ($_ -match "^Loaded image: *(\S*orca-server:\S+)$") { $Matches[1] } } | Select-Object -Last 1
  if (-not $ref) {
    throw "Die Datei enthält kein orca-server-Image. Benötigt wird orca-server-image-<version>.tar.gz (orca-host-images-<version>.tar.gz gehört auf die Host-Maschinen)."
  }
  $loaded = $ref.Substring($ref.LastIndexOf(":") + 1)
  if ($loaded -notmatch "^\d+\.\d+\.\d+$") { throw "Das Image trägt die Version «$loaded» (erwartet: 1.2.3)." }
  Write-Host "Geladen: $ref (Version $loaded)"
  return $loaded
}

# Name des Server-Images laut Compose-Datei und .env.
function Get-ExpectedImage {
  $prev = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { $images = @(& docker compose --env-file .env config --images 2>$null | ForEach-Object { "$_" }) } finally { $ErrorActionPreference = $prev }
  return ($images | Where-Object { $_ -match "(^|/)orca-server:" } | Select-Object -First 1)
}

# Bricht mit klarer Meldung ab, wenn das Server-Image nicht geladen ist.
function Assert-Image {
  $image = Get-ExpectedImage
  if (-not $image) { throw "Die Compose-Datei konnte nicht gelesen werden (ORCA_VERSION in .env gesetzt?)." }
  docker image inspect $image *> $null
  if ($LASTEXITCODE -ne 0) {
    throw "Das Server-Image $image fehlt. Image-Datei mit «.\orca-server.ps1 load <pfad>» laden (orca-server-image-$(Get-EnvValue 'ORCA_VERSION').tar.gz aus dem Release)."
  }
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
  "load" {
    if (-not $Arg) { throw "Aufruf: .\orca-server.ps1 load <pfad zur Datei orca-server-image-<version>.tar.gz>" }
    Test-Docker
    $loaded = Import-ImageFile $Arg
    if (Test-Path $envFile) {
      $want = Get-EnvValue "ORCA_VERSION"
      if ($want -ne $loaded) {
        throw "Die Datei enthält Version $loaded, installiert (ORCA_VERSION) ist $want. Auf die neue Version wechseln: «.\orca-server.ps1 update <pfad>»; sonst die Datei für $want laden."
      }
      Assert-Image
    }
    Write-Host "Image geladen. Weiter mit «.\orca-server.ps1 start» (bzw. install)."
  }
  "install" {
    $hostName = $Url -replace "^https?://", "" -replace "/.*$", ""
    if (-not $hostName) { throw "-Url darf nicht leer sein." }
    if ($hostName -notmatch "^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$") { throw "Ungültiger Hostname «$hostName»." }
    if ($Version) {
      $Version = $Version -replace "^v", ""
      if ($Version -ne "latest" -and $Version -notmatch "^\d+\.\d+\.\d+$") { throw "Ungültige Version «$Version» (erwartet: 1.2.3 oder latest)." }
    }
    Test-Docker
    if (-not $ImageFile) { $ImageFile = Find-ImageFile }
    if ($ImageFile) {
      $loaded = Import-ImageFile $ImageFile
      if ($Version -and $Version -ne $loaded) { throw "Die Image-Datei enthält Version $loaded, angefordert ist $Version." }
      $bundleVersion = $loaded
    } else {
      Write-Host "Keine Image-Datei angegeben oder gefunden (orca-server-image-*.tar.gz); es wird ein bereits geladenes Image verwendet."
      if ($Version) { $bundleVersion = $Version }
    }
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
    if ($Start) {
      Assert-Image
      Invoke-Compose up -d --wait
      Write-Host ""
      Write-Host "Orca läuft: $(Get-PublicUrl)  (Status für den Instanz-Admin: $(Get-PublicUrl)/admin)"
    } else {
      if (-not $ImageFile) {
        Write-Host ""
        Write-Host "Noch kein Server-Image geladen? Datei orca-server-image-$bundleVersion.tar.gz aus dem Release laden:"
        Write-Host "  .\orca-server.ps1 load <pfad>"
      }
      Write-Host ""
      Write-Host "Starten: .\orca-server.ps1 start"
    }
  }
  "start" {
    Test-Docker; Assert-Env
    Assert-Image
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
    $file = $Arg
    if (-not $file) { $file = Find-ImageFile }
    if (-not $file) { throw "Image-Datei fehlt. Aufruf: .\orca-server.ps1 update <pfad zur Datei orca-server-image-<version>.tar.gz> (aus dem Release)." }
    $loaded = Import-ImageFile $file
    Set-EnvValue "ORCA_VERSION" $loaded
    Write-Host "ORCA_VERSION=$loaded"
    Assert-Image
    Invoke-Compose up -d --wait
    Write-Host "Aktualisiert auf $loaded."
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
