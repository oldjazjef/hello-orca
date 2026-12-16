# orca-host unter Windows als Container betreiben (Docker Desktop, Rancher Desktop im dockerd-Modus oder andere
# Docker-kompatible Engine). Hintergrund und Grenzen: apps/host/README.md, Abschnitt «Windows (Docker Desktop)».
#
#   .\docker\orca-host.ps1 join <link> [-SecurityOpt seccomp=unconfined]   einmalig: Host beitreten lassen
#   .\docker\orca-host.ps1 run             Daemon im Hintergrund starten (Container «orca-host», startet mit Docker neu)
#   .\docker\orca-host.ps1 status|logs|stop
#
# Images:
#   Entwicklung (Repository-Checkout): lokal bauen, die Standardwerte -Image orca-host und Runner-Image orca-runner passen.
#     docker build -f images/runner/Dockerfile -t orca-runner .
#     docker build -f docker/host.Dockerfile -t orca-host .
#   Server-Bundle (Release): beim Bauen des Bundles setzt der Workflow die Standardwerte auf die veröffentlichten Images
#     (ghcr.io/<besitzer>/orca-host:<version> und .../orca-runner:<version>). Die Images kommen als Datei aus dem Release,
#     ohne Registry-Anmeldung: `docker load -i orca-host-images-<version>.tar.gz` (enthält beide Images, die Namen
#     passen zu den Standardwerten). Mit -Image und -RunnerImage lassen sich andere Images angeben.
#     Das Runner-Image merkt sich `join` in der Host-Konfiguration (orca-host join --image); ein späteres `run`
#     nutzt es weiter. Nach einem Update des Bundles `join` erneut ausführen, um ein neues Runner-Image zu setzen.
param(
  [Parameter(Mandatory = $true, Position = 0)][ValidateSet("join", "run", "status", "logs", "stop")][string]$Command,
  [Parameter(Position = 1)][string]$Link,
  [string]$Name = $env:COMPUTERNAME,
  # Zusätzliche docker run --security-opt je Runner, z. B. "seccomp=unconfined" für die Sandbox der Codex-CLI.
  [string[]]$SecurityOpt = @(),
  # Compose-Netz der Instanz, falls sie auf derselben Maschine läuft (dann ist sie als http://server:3000 erreichbar).
  [string]$Network = "hello-orca_default",
  # Image des Host-Containers. Im Bundle zeigt der Standardwert auf das veröffentlichte Image.
  [string]$Image = "orca-host", # ORCA-BUNDLE-IMAGE
  # Runner-Image, das `join` in der Host-Konfiguration speichert (leer: Standard des Hosts, «orca-runner»).
  [string]$RunnerImage = "" # ORCA-BUNDLE-RUNNER-IMAGE
)
$ErrorActionPreference = "Stop"

# Docker-CLI finden: PATH, sonst bekannte Orte (Rancher Desktop, Docker Desktop) dem PATH voranstellen.
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  $known = @(
    (Join-Path $env:USERPROFILE ".rd\bin"),
    (Join-Path $env:ProgramFiles "Rancher Desktop\resources\resources\win32\bin"),
    (Join-Path $env:ProgramFiles "Docker\Docker\resources\bin")
  )
  foreach ($dir in $known) {
    if (Test-Path -LiteralPath (Join-Path $dir "docker.exe")) { $env:PATH = "$dir;$env:PATH"; break }
  }
}
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  throw "Docker fehlt. Docker Desktop oder Rancher Desktop (Container Engine: dockerd) installieren und starten."
}
# docker schreibt Fehler nach stderr; unter «Stop» würde Windows PowerShell 5.1 das als Abbruch werten.
$ErrorActionPreference = "Continue"
$infoOutput = (docker info 2>&1 | Out-String).Trim()
$infoCode = $LASTEXITCODE
if ($infoCode -ne 0 -and -not $env:DOCKER_HOST -and -not $env:DOCKER_CONTEXT) {
  # Docker Desktop und Rancher Desktop installiert: Der aktive Kontext zeigt oft auf die Engine, die nicht läuft.
  # Bekannte Engine-Kontexte probieren und den ersten, der antwortet, für diesen Prozess verwenden.
  $current = (docker context show 2>$null | Out-String).Trim()
  $names = @(docker context ls --format "{{.Name}}" 2>$null | ForEach-Object { "$_".Trim().TrimEnd("*").Trim() } | Where-Object { $_ })
  foreach ($name in (@("rancher-desktop", "default", "desktop-linux") + @($names | Where-Object { $_ -match "^podman" }))) {
    if ($name -eq $current -or -not ($names -contains $name)) { continue }
    $null = docker --context $name info --format "{{.OperatingSystem}}" 2>&1
    if ($LASTEXITCODE -eq 0) {
      $env:DOCKER_CONTEXT = $name
      Write-Host "Kontext «${current}» antwortet nicht, verwende «${name}»."
      $infoOutput = (docker info 2>&1 | Out-String).Trim()
      $infoCode = $LASTEXITCODE
      break
    }
  }
}
$ErrorActionPreference = "Stop"
if ($infoCode -ne 0) {
  $detail = $infoOutput
  throw "Der Docker-Daemon antwortet nicht. Engine starten (Docker Desktop: «Engine running»; Rancher Desktop: Container Engine dockerd (moby) und bereit abwarten). Fehler von «docker info»: $detail"
}
$engineOs = (docker info --format "{{.OperatingSystem}}" 2>$null | Out-String).Trim()

# Konfiguration und Job-Sockets liegen in der Docker-VM, nicht unter Windows: Unix-Sockets gehen nicht über die
# Dateifreigabe. Der Pfad muss für orca-host und den Docker-Daemon gleich sein (er wird an die Runner weitergereicht).
$configDir = "/var/lib/orca-host"
# Das Windows-Home, wie der Docker-Daemon es sieht. orca-host bekommt es als HOME, damit die Login-Mounts der Runner
# (z. B. $HOME/.claude) Pfade sind, die der Daemon auflösen kann. Docker Desktop: /run/desktop/mnt/host/<laufwerk>/...;
# andere WSL-Engines (Rancher Desktop): /mnt/<laufwerk>/....
$mountRoot = if ($engineOs -match "Docker Desktop") { "/run/desktop/mnt/host/" } else { "/mnt/" }
function ConvertTo-VmPath([string]$WindowsPath) {
  $p = $WindowsPath -replace "\\", "/"
  return $mountRoot + $p.Substring(0, 1).ToLower() + $p.Substring(2)
}
$vmHome = ConvertTo-VmPath $env:USERPROFILE

# gh speichert unter Windows in %APPDATA%\GitHub CLI, nicht in ~/.config/gh. orca-host bekommt den Ordner unter dem
# Pfad, den der Docker-Daemon kennt, und als GH_CONFIG_DIR: Von dort mountet er ihn in die Runner (dort ~/.config/gh).
# Ein Mount nach $vmHome/.config/gh reicht nicht: Den Pfad gibt es auf dem Daemon nicht, der Runner bekäme einen leeren Ordner.
$ghConfig = if ($env:GH_CONFIG_DIR) { $env:GH_CONFIG_DIR } else { Join-Path $env:APPDATA "GitHub CLI" }
$vmGhConfig = ConvertTo-VmPath $ghConfig

# Hinweis: orca-host reicht davon nur Claude/Codex (gefiltert) an die Runner und .ssh, .git-credentials und das gh-Login nur an den
# Git-Sidecar weiter, nie an den Container des Agents. .gitconfig liest orca-host nur für user.name und user.email.
$logins = @{
  ".claude"      = Join-Path $env:USERPROFILE ".claude"
  ".claude.json" = Join-Path $env:USERPROFILE ".claude.json"
  ".codex"       = Join-Path $env:USERPROFILE ".codex"
  ".gitconfig"   = Join-Path $env:USERPROFILE ".gitconfig"
  ".git-credentials" = Join-Path $env:USERPROFILE ".git-credentials"
  ".ssh"         = Join-Path $env:USERPROFILE ".ssh"
}

# Runner sehen nur Dateien. Liegt das gh-Token im Windows-Anmeldeinformationsspeicher, fehlt es in hosts.yml, und
# der Klon privater Repositories sowie Pull Requests scheitern im Runner.
function Test-GhLogin {
  $hostsFile = Join-Path $ghConfig "hosts.yml"
  if (-not (Test-Path -LiteralPath $hostsFile)) {
    Write-Warning "Kein gh-Login gefunden ($hostsFile). Für private Repositories und Pull Requests: gh auth login --insecure-storage"
  } elseif (-not (Select-String -LiteralPath $hostsFile -Pattern "oauth_token:" -Quiet)) {
    Write-Warning "gh speichert das Token im Windows-Anmeldeinformationsspeicher; Runner sehen es nicht. Einmalig ausführen: gh auth login --insecure-storage"
  }
}

function Get-OrcaHostArgs {
  $list = @(
    "--user", "1000:1000", "--group-add", "0",
    "-e", "HOME=$vmHome",
    "-v", "/var/run/docker.sock:/var/run/docker.sock",
    "-v", "${configDir}:${configDir}"
  )
  foreach ($entry in $logins.GetEnumerator()) {
    if (Test-Path $entry.Value) {
      $list += @("-v", "$($entry.Value):$vmHome/$($entry.Key):ro")
    }
  }
  if (Test-Path -LiteralPath $ghConfig) {
    $list += @("-v", "${ghConfig}:${vmGhConfig}:ro", "-e", "GH_CONFIG_DIR=$vmGhConfig")
  }
  if ((docker network ls --format "{{.Name}}") -contains $Network) {
    $list += @("--network", $Network)
  }
  return $list
}

switch ($Command) {
  "join" {
    Test-GhLogin
    if (-not $Link) { throw "Bitte den Join-Link angeben (Web: Workspace > Hosts > Join-Befehl erzeugen)." }
    # Der Ordner in der Docker-VM gehört root; orca-host läuft als uid 1000.
    docker run --rm --entrypoint sh -v "${configDir}:/d" $Image -c "chown 1000:1000 /d"
    $hostArgs = Get-OrcaHostArgs
    $optArgs = $SecurityOpt | ForEach-Object { "--security-opt"; $_ }
    $imageArgs = if ($RunnerImage) { @("--image", $RunnerImage) } else { @() }
    docker run --rm @hostArgs $Image join $Link --name $Name @imageArgs @optArgs
  }
  "run" {
    Test-GhLogin
    if ((docker ps -a --format "{{.Names}}") -contains "orca-host") { docker rm -f orca-host | Out-Null }
    $hostArgs = Get-OrcaHostArgs
    docker run -d --name orca-host --restart unless-stopped @hostArgs $Image run
  }
  "status" { docker exec orca-host orca-host status }
  "logs" { docker logs -f orca-host }
  "stop" { docker rm -f orca-host }
}
