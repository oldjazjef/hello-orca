# hello-orca-Server verwalten (Windows, jede Docker-kompatible Engine: Docker Desktop, Rancher Desktop im dockerd-Modus, Podman Desktop mit Docker-Kompatibilität). Gleiche Befehle wie orca-server.sh. Details: README.md.
#
#   .\orca-server.ps1 install [-ImageFile <pfad>] [-Url <hostname>] [-Tls off|auto|internal] [-HttpPort <n>]
#                             [-HttpsPort <n>] [-Version <x.y.z>] [-Start] [-Force]
#   .\orca-server.ps1 load <pfad>           (Image-Datei orca-server-image-<version>.tar.gz laden: docker load)
#   .\orca-server.ps1 check | engine-start | url
#   .\orca-server.ps1 setup-code            (Setup-Code für die Ersteinrichtung im Browser anzeigen)
#   .\orca-server.ps1 start | stop | status | logs [dienst]
#   .\orca-server.ps1 update [<pfad>]       (neue Image-Datei laden, ORCA_VERSION daraus setzen, neu starten)
#   .\orca-server.ps1 uninstall [-Purge] [-Yes]
#
# Das Server-Image kommt als Datei aus dem Release (kein Registry-Login nötig). Ohne -ImageFile bzw. <pfad> sucht
# das Skript orca-server-image-*.tar.gz neben sich und im aktuellen Ordner.
param(
  [Parameter(Mandatory = $true, Position = 0)][ValidateSet("install", "load", "check", "engine-start", "url", "setup-code", "start", "stop", "status", "logs", "update", "uninstall")][string]$Command,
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

# Compose-Aufruf: normalerweise das Plugin «docker compose». Findet die CLI das Plugin nicht (z. B. Rancher Desktop,
# wenn das erhöhte Setup die Plugin-Ordner aus ~/.docker/config.json nicht kennt), wird das Compose-v2-Programm
# docker-compose.exe direkt verwendet (siehe Get-DockerState).
$script:ComposeExe = $null

function Invoke-Compose {
  if ($script:ComposeExe) {
    & $script:ComposeExe --env-file .env @args
    if ($LASTEXITCODE -ne 0) { throw "docker-compose $($args -join ' ') ist fehlgeschlagen (Exit-Code $LASTEXITCODE)." }
  } else {
    Invoke-Docker compose --env-file .env @args
  }
}

# Prüft, ob ein docker-compose-Programm Compose v2 oder neuer ist («Docker Compose version v2.x.y»).
function Test-ComposeV2([string]$Exe) {
  $prev = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { $out = (@(& $Exe version 2>&1) | ForEach-Object { "$_" }) -join " " } catch { $out = "" } finally { $ErrorActionPreference = $prev }
  return ($out -match "version v?([2-9]|\d{2,})\.")
}

# ---------------------------------------------------------------- Docker-Engine finden und prüfen
# Unterstützt Docker Desktop, Rancher Desktop (dockerd/moby-Modus) und Podman Desktop mit Docker-Kompatibilität.

# Der Installer läuft erhöht und kennt den PATH einer frisch installierten Engine oft noch nicht: Benutzer- und
# Computer-PATH aus der Registry zum PATH des Prozesses hinzufügen.
$pathSep = [System.IO.Path]::PathSeparator

function Merge-RegistryPath {
  if ($PSVersionTable.PSEdition -eq "Core" -and -not $IsWindows) { return }
  $parts = New-Object System.Collections.Generic.List[string]
  foreach ($p in ($env:PATH -split $pathSep)) { if ($p) { $parts.Add($p) } }
  foreach ($key in @("HKCU:\Environment", "HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment")) {
    try {
      $raw = (Get-ItemProperty -Path $key -Name Path -ErrorAction Stop).Path
      foreach ($p in ([Environment]::ExpandEnvironmentVariables($raw) -split $pathSep)) {
        if ($p -and -not ($parts | Where-Object { $_ -ieq $p })) { $parts.Add($p) }
      }
    } catch { }
  }
  $env:PATH = $parts -join $pathSep
}

# Bekannte Ordner mit der Docker-CLI (und rdctl bzw. nerdctl bei Rancher Desktop).
function Get-EngineBinDirs {
  $dirs = New-Object System.Collections.Generic.List[string]
  if ($env:USERPROFILE) { $dirs.Add((Join-Path $env:USERPROFILE ".rd\bin")) }
  if ($env:ProgramFiles) {
    $dirs.Add((Join-Path $env:ProgramFiles "Rancher Desktop\resources\resources\win32\bin"))
    $dirs.Add((Join-Path $env:ProgramFiles "Docker\Docker\resources\bin"))
    $dirs.Add((Join-Path $env:ProgramFiles "RedHat\Podman"))
  }
  if ($env:LOCALAPPDATA) {
    $dirs.Add((Join-Path $env:LOCALAPPDATA "Programs\Rancher Desktop\resources\resources\win32\bin"))
  }
  # Das Setup läuft evtl. unter einem anderen Administrator-Konto als dem Benutzer der Engine: alle Profile prüfen.
  $users = "$(if ($env:SystemDrive) { $env:SystemDrive } else { 'C:' })\Users"
  $profiles = @()
  if (Test-Path -LiteralPath $users -ErrorAction SilentlyContinue) { $profiles = @(Get-ChildItem -LiteralPath $users -Directory -ErrorAction SilentlyContinue) }
  foreach ($u in $profiles) {
    $dirs.Add((Join-Path $u.FullName ".rd\bin"))
    $dirs.Add((Join-Path $u.FullName "AppData\Local\Programs\Rancher Desktop\resources\resources\win32\bin"))
  }
  return $dirs | Select-Object -Unique
}

function Find-EngineTool([string]$Name) {
  $cmd = Get-Command $Name -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd) { return $cmd.Source }
  foreach ($d in (Get-EngineBinDirs)) {
    $f = Join-Path $d "$Name.exe"
    if (Test-Path -LiteralPath $f) { return $f }
  }
  return ""
}

# Findet die Docker-CLI (PATH, dann bekannte Orte) und stellt ihren Ordner dem PATH des Prozesses voran.
function Initialize-DockerPath {
  Merge-RegistryPath
  $docker = Find-EngineTool "docker"
  if ($docker) {
    $dir = Split-Path -Parent $docker
    if (-not (($env:PATH -split $pathSep) | Where-Object { $_ -ieq $dir })) { $env:PATH = "$dir$pathSep$env:PATH" }
    elseif (-not ((Get-Command docker -ErrorAction SilentlyContinue).Source -ieq $docker)) { $env:PATH = "$dir$pathSep$env:PATH" }
  }
  return $docker
}

function Get-RancherExe {
  foreach ($base in @($env:ProgramFiles, $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "Programs" }))) {
    if (-not $base) { continue }
    $f = Join-Path $base "Rancher Desktop\Rancher Desktop.exe"
    if (Test-Path -LiteralPath $f) { return $f }
  }
  return ""
}

function Get-DockerDesktopExe {
  if (-not $env:ProgramFiles) { return "" }
  $f = Join-Path $env:ProgramFiles "Docker\Docker\Docker Desktop.exe"
  if (Test-Path -LiteralPath $f) { return $f }
  return ""
}

# Ist Rancher Desktop installiert (rdctl oder Programm gefunden)?
function Test-RancherInstalled {
  return [bool]((Find-EngineTool "rdctl") -or (Get-RancherExe))
}

# Läuft Rancher Desktop im containerd-Modus (statt dockerd/moby)? Laut «rdctl list-settings», sonst unbekannt.
function Test-RancherContainerd {
  $rdctl = Find-EngineTool "rdctl"
  if (-not $rdctl) { return $false }
  try {
    $json = (& $rdctl list-settings 2>$null | Out-String)
    if ($json) {
      $settings = $json | ConvertFrom-Json -ErrorAction Stop
      # Neuere Versionen: containerEngine.name; ältere: containerEngine als Zeichenkette.
      $engine = $settings.containerEngine
      $name = if ($engine -is [string]) { $engine } else { "$($engine.name)" }
      if ($name) { return ($name -eq "containerd") }
    }
  } catch { }
  return $false
}

# Kurz getrimmte Fehlerausgabe.
function Format-ErrorText([string]$Text, [int]$Max = 300) {
  $t = (($Text -split "[\r\n]+" | Where-Object { $_.Trim() }) -join " ").Trim()
  if ($t.Length -gt $Max) { $t = $t.Substring(0, $Max) + "..." }
  return $t
}

# Führt «docker <args>» aus und liefert Exit-Code, Ausgabe (stdout) und Fehlertext (stderr) getrennt.
function Invoke-DockerCapture([string[]]$DockerArgs) {
  $prev = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    $all = @(& docker @DockerArgs 2>&1)
    $code = $LASTEXITCODE
  } catch {
    $all = @($_.Exception.Message)
    $code = 1
  } finally { $ErrorActionPreference = $prev }
  $err = ($all | Where-Object { $_ -is [System.Management.Automation.ErrorRecord] } | ForEach-Object { "$_" }) -join "`n"
  $out = ($all | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] } | ForEach-Object { "$_" }) -join "`n"
  if ($code -ne 0 -and -not $err) { $err = $out }
  return @{ Code = $code; Out = $out.Trim(); Err = $err.Trim() }
}

# Sind Docker Desktop und Rancher Desktop beide installiert, bleibt der aktive Docker-Kontext oft auf der Engine, die
# gerade nicht läuft (z. B. «desktop-linux», während Rancher Desktop über «default» antwortet). Antwortet der aktive
# Kontext nicht, probiert diese Funktion die bekannten Engine-Kontexte und setzt DOCKER_CONTEXT für diesen Prozess
# (und alles, was er startet) auf den ersten, der antwortet. Die Einstellung des Benutzers bleibt unverändert.
# Kontexte anderer Programme (etwa eigene Sandbox-Engines) werden bewusst nicht probiert.
function Select-ReachableContext([string]$Current) {
  if ($env:DOCKER_HOST -or $env:DOCKER_CONTEXT) { return "" }
  $list = Invoke-DockerCapture @("context", "ls", "--format", "{{.Name}}")
  if ($list.Code -ne 0) { return "" }
  $names = @($list.Out -split "[\r\n]+" | ForEach-Object { $_.Trim().TrimEnd("*").Trim() } | Where-Object { $_ })
  $preferred = @("rancher-desktop", "default", "desktop-linux") + @($names | Where-Object { $_ -match "^podman" })
  foreach ($name in $preferred) {
    if ($name -eq $Current -or -not ($names -contains $name)) { continue }
    $probe = Invoke-DockerCapture @("--context", $name, "info", "--format", "{{.OperatingSystem}}")
    if ($probe.Code -eq 0 -and $probe.Out) {
      $env:DOCKER_CONTEXT = $name
      return $name
    }
  }
  return ""
}

# Name der Engine aus «docker info» (OperatingSystem) bzw. den installierten Programmen.
function Get-EngineName([string]$OperatingSystem, [string]$Context) {
  if ($OperatingSystem -match "Docker Desktop" -or $Context -match "desktop-linux") { return "Docker Desktop" }
  if ($OperatingSystem -match "Rancher" -or $Context -match "rancher") { return "Rancher Desktop" }
  if ($OperatingSystem -match "podman" -or $Context -match "podman") { return "Podman" }
  if ($OperatingSystem) { return "andere Docker-Engine ($OperatingSystem)" }
  if (Test-RancherInstalled) { return "Rancher Desktop" }
  if (Get-DockerDesktopExe) { return "Docker Desktop" }
  return "Docker-Engine"
}

# Prüft die Umgebung. Setzt $script:DockerReport (Zeilen für «check») und gibt den Status zurück:
# 0 bereit, 10 keine Engine/CLI installiert, 11 Compose v2 fehlt, 12 Daemon antwortet nicht,
# 13 Rancher Desktop im containerd-Modus (bzw. Engine installiert, aber ohne Docker-CLI).
function Get-DockerState {
  $script:DockerReport = @()
  $docker = Initialize-DockerPath
  $nerdctl = Find-EngineTool "nerdctl"
  $rancher = Test-RancherInstalled

  if (-not $docker) {
    if ($rancher -or $nerdctl) {
      $script:DockerReport += "Rancher Desktop ist installiert, aber es gibt keine Docker-CLI (docker.exe). Rancher Desktop läuft vermutlich im containerd-Modus."
      return 13
    }
    if (Find-EngineTool "podman") {
      $script:DockerReport += "Podman ist installiert, aber ohne Docker-Kompatibilität (docker.exe fehlt)."
      return 13
    }
    $script:DockerReport += "Keine Docker-kompatible Engine gefunden (docker.exe nicht im PATH und nicht in den bekannten Ordnern)."
    return 10
  }
  $script:DockerReport += "Docker-CLI: $docker"

  $ctx = Invoke-DockerCapture @("context", "show")
  $context = if ($ctx.Code -eq 0) { $ctx.Out } else { "" }
  if ($context) { $script:DockerReport += "Kontext: $context" }

  $script:ComposeExe = $null
  $compose = Invoke-DockerCapture @("compose", "version")
  if ($compose.Code -ne 0) {
    $standalone = Find-EngineTool "docker-compose"
    if ($standalone -and (Test-ComposeV2 $standalone)) {
      # Compose v2 ist da, nur nicht als Plugin registriert: direkt verwenden.
      $script:ComposeExe = $standalone
      $script:DockerReport += "Compose v2: $standalone"
    } else {
      $script:DockerReport += "«docker compose» (Compose v2) fehlt."
      if ($standalone) { $script:DockerReport += "Nur ein altes «docker-compose» (v1, $standalone) ist vorhanden; hello-orca braucht Compose v2. Engine aktualisieren." }
      return 11
    }
  }

  $info = Invoke-DockerCapture @("info", "--format", "{{.OperatingSystem}}")
  if ($info.Code -ne 0) {
    $other = Select-ReachableContext $context
    if ($other) {
      $script:DockerReport += "Kontext «${context}» antwortet nicht, verwende «${other}»."
      $context = $other
      $info = Invoke-DockerCapture @("info", "--format", "{{.OperatingSystem}}")
    }
  }
  if ($info.Code -ne 0) {
    $name = Get-EngineName "" $context
    $script:DockerReport = @("Engine: $name") + $script:DockerReport
    if ($rancher -and (Test-RancherContainerd)) {
      $script:DockerReport += "Rancher Desktop läuft im containerd-Modus: der Docker-Daemon fehlt."
      return 13
    }
    $script:DockerReport += "Fehler von «docker info»: " + (Format-ErrorText $info.Err)
    return 12
  }
  $name = Get-EngineName $info.Out $context
  $script:DockerReport = @("Engine: $name") + $script:DockerReport
  return 0
}

function Test-Docker {
  $state = Get-DockerState
  if ($state -eq 0) { return }
  $detail = ($script:DockerReport -join " ")
  switch ($state) {
    10 { throw "Docker fehlt. Docker Desktop oder Rancher Desktop (Container Engine: dockerd) installieren. $detail" }
    11 { throw "«docker compose» (Compose v2) fehlt. Engine aktualisieren. $detail" }
    12 { throw "Der Docker-Daemon antwortet nicht. Engine starten (Docker Desktop: «Engine running»; Rancher Desktop: bereit abwarten). $detail" }
    13 { throw "Die Engine ist nicht als Docker nutzbar. Rancher Desktop: Preferences > Container Engine > dockerd (moby) wählen. $detail" }
  }
}

# Versucht, die installierte Engine zu starten. Gibt den Namen der Engine aus (eine Zeile); Exit 0 gestartet, 1 nichts zu starten.
function Start-Engine {
  $rancher = Test-RancherInstalled
  $ddExe = Get-DockerDesktopExe
  $docker = Initialize-DockerPath
  $useRancher = $false
  if ($rancher -and -not $ddExe) { $useRancher = $true }
  elseif ($rancher -and $ddExe -and $docker -and ($docker -match "Rancher|\\\.rd\\")) { $useRancher = $true }
  if ($useRancher) {
    $rdctl = Find-EngineTool "rdctl"
    $exe = Get-RancherExe
    if ($rdctl) { Start-Process -FilePath $rdctl -ArgumentList "start" -WindowStyle Hidden }
    elseif ($exe) { Start-Process -FilePath $exe }
    else { return $null }
    return "Rancher Desktop"
  }
  # Nie Docker Desktop starten, wenn nur Rancher Desktop installiert ist (siehe oben).
  if ($ddExe) {
    Start-Process -FilePath $ddExe
    return "Docker Desktop"
  }
  return $null
}

Initialize-DockerPath | Out-Null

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

# Zeigt den Setup-Code für die Ersteinrichtung im Browser (nur wenn .env einen enthält).
function Show-SetupCode {
  $code = Get-EnvValue "ORCA_SETUP_TOKEN"
  if (-not $code) { return }
  Write-Host ""
  Write-Host "Setup-Code für die Ersteinrichtung im Browser (wird im Setup-Formular verlangt; steht in .env als ORCA_SETUP_TOKEN):"
  Write-Host "  $code"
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
  try {
    $images = if ($script:ComposeExe) {
      @(& $script:ComposeExe --env-file .env config --images 2>$null | ForEach-Object { "$_" })
    } else {
      @(& docker compose --env-file .env config --images 2>$null | ForEach-Object { "$_" })
    }
  } finally { $ErrorActionPreference = $prev }
  return ($images | Where-Object { $_ -match "(^|/)orca-server:" } | Select-Object -First 1)
}

# Compose-Ausgabe als Zeilen, ohne Abbruch bei Fehlern (für «config»).
function Get-ComposeOutput([string[]]$ComposeArgs) {
  $prev = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    if ($script:ComposeExe) { return @(& $script:ComposeExe --env-file .env @ComposeArgs 2>$null | ForEach-Object { "$_" }) }
    return @(& docker compose --env-file .env @ComposeArgs 2>$null | ForEach-Object { "$_" })
  } finally { $ErrorActionPreference = $prev }
}

# Gibt einer bestehenden Datenbank das Passwort aus .env. Postgres übernimmt POSTGRES_PASSWORD nur beim allerersten
# Start eines leeren Volumes. Gibt es das Volume <projekt>_pg-data schon (früherer Start per docker compose aus dem
# Repository, frühere Installation ohne .env, install -Force), passt das neue Passwort nicht mehr und der Server kann
# sich nicht anmelden. Darum: Container des Projekts stoppen und das Passwort im Einzelbenutzermodus von Postgres
# setzen. Die Daten bleiben unverändert.
function Set-ExistingDbPassword([string]$Password) {
  $config = Get-ComposeOutput @("config")
  $project = ($config | Where-Object { $_ -match "^name:\s*(\S+)" } | ForEach-Object { $Matches[1] } | Select-Object -First 1)
  if (-not $project) { $project = "hello-orca" }
  $volume = "${project}_pg-data"
  docker volume inspect $volume *> $null
  if ($LASTEXITCODE -ne 0) { return }
  if (-not $Password) { throw "POSTGRES_PASSWORD fehlt in .env." }
  $user = Get-EnvValue "POSTGRES_USER"
  if ($user -notmatch "^[a-z_][a-z0-9_]*$") { throw "POSTGRES_USER «$user» in .env ist ungültig." }
  $pgImage = (Get-ComposeOutput @("config", "--images")) | Where-Object { $_ -match "(^|/)postgres:" } | Select-Object -First 1
  if (-not $pgImage) { $pgImage = "postgres:17" }
  Write-Host "Bestehende Datenbank gefunden (Volume $volume). Sie bekommt das Passwort aus .env; die Daten bleiben erhalten."
  # Kein zweiter Postgres-Prozess auf denselben Dateien: alle Container stoppen, die das Volume nutzen.
  $running = @(docker ps -q --filter "volume=$volume")
  if ($running.Count -gt 0) { Invoke-Docker stop @running | Out-Null }
  $prev = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  # Windows PowerShell stellt Text, der an ein Programm geht, je nach Konsole ein BOM voran (Postgres: Syntaxfehler);
  # der Container entfernt es (und CR). Das Passwort geht über stdin, nicht über Argumente oder die Umgebung.
  try {
    $out = @("ALTER USER `"$user`" WITH PASSWORD '$($Password.Replace("'", "''"))';" | & docker run --rm -i --user postgres -v "${volume}:/var/lib/postgresql/data" $pgImage sh -c "sed '1s/^\xEF\xBB\xBF//' | tr -d '\r' | postgres --single -D /var/lib/postgresql/data postgres" 2>&1 | ForEach-Object { "$_" })
    $code = $LASTEXITCODE
  } finally { $ErrorActionPreference = $prev }
  if ($code -ne 0 -or ($out -match "ERROR:")) {
    throw "Das Passwort der bestehenden Datenbank konnte nicht gesetzt werden: $(Format-ErrorText ($out -join "`n"))"
  }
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

switch ($Command) {
  "check" {
    # Ausgabe (für das Setup): Zeilen mit Engine, Kontext und Fehlertext; Exit-Code siehe Get-DockerState.
    $state = Get-DockerState
    $summary = switch ($state) {
      0 { "Docker ist bereit." }
      10 { "Docker ist nicht installiert." }
      11 { "Compose v2 fehlt." }
      12 { "Der Docker-Daemon antwortet nicht." }
      13 { "Rancher Desktop im containerd-Modus bzw. keine Docker-CLI." }
    }
    Write-Host $summary
    foreach ($l in $script:DockerReport) { Write-Host $l }
    exit $state
  }
  "engine-start" {
    $started = Start-Engine
    if ($started) { Write-Host $started; exit 0 }
    Write-Host ""
    exit 1
  }
  "url" {
    Assert-Env
    Write-Host (Get-PublicUrl)
  }
  "setup-code" {
    Assert-Env
    # Nur der Code, ohne Text: das Setup liest die Ausgabe.
    Write-Host (Get-EnvValue "ORCA_SETUP_TOKEN")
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
      # Setup-Code: schützt die Ersteinrichtung, bis der erste Admin angelegt ist (der Server verlangt ihn im Setup-Formular).
      Set-EnvValue "ORCA_SETUP_TOKEN" (New-RandomPassword)
      Set-EnvValue "DATABASE_URL" ("postgres://{0}:{1}@postgres:5432/{2}" -f (Get-EnvValue "POSTGRES_USER"), $pw, (Get-EnvValue "POSTGRES_DB"))
      Write-Host ".env erstellt (Version $bundleVersion, Adresse $hostName, TLS $Tls)."
    }
    # Auch bei bestehender .env: heilt eine Datenbank, deren Passwort nicht zu .env passt (z. B. nach einem früheren
    # Lauf, der eine neue .env neben einer alten Datenbank angelegt hat). Ohne bestehende Datenbank passiert nichts.
    Set-ExistingDbPassword (Get-EnvValue "POSTGRES_PASSWORD")
    if ($Start) {
      Assert-Image
      Invoke-Compose up -d --wait
      Write-Host ""
      Write-Host "hello-orca läuft: $(Get-PublicUrl)  (Status für den Instanz-Admin: $(Get-PublicUrl)/admin)"
      Show-SetupCode
    } else {
      if (-not $ImageFile) {
        Write-Host ""
        Write-Host "Noch kein Server-Image geladen? Datei orca-server-image-$bundleVersion.tar.gz aus dem Release laden:"
        Write-Host "  .\orca-server.ps1 load <pfad>"
      }
      Write-Host ""
      Write-Host "Starten: .\orca-server.ps1 start"
      Show-SetupCode
    }
  }
  "start" {
    Test-Docker; Assert-Env
    Assert-Image
    Invoke-Compose up -d --wait
    Write-Host ""
    Write-Host "hello-orca läuft: $(Get-PublicUrl)  (Status für den Instanz-Admin: $(Get-PublicUrl)/admin)"
    Show-SetupCode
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
