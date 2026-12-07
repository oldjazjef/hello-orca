# orca-host unter Windows (Docker Desktop) als Container betreiben. Hintergrund und Grenzen: apps/host/README.md,
# Abschnitt «Windows (Docker Desktop)».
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

# Konfiguration und Job-Sockets liegen in der Docker-VM, nicht unter Windows: Unix-Sockets gehen nicht über die
# Dateifreigabe. Der Pfad muss für orca-host und den Docker-Daemon gleich sein (er wird an die Runner weitergereicht).
$configDir = "/var/lib/orca-host"
# Das Windows-Home, wie der Docker-Daemon es sieht. orca-host bekommt es als HOME, damit die Login-Mounts der Runner
# (z. B. $HOME/.claude) Pfade sind, die der Daemon auflösen kann.
$userPath = $env:USERPROFILE -replace "\\", "/"
$vmHome = "/run/desktop/mnt/host/" + $userPath.Substring(0, 1).ToLower() + $userPath.Substring(2)

$logins = @{
  ".claude"      = Join-Path $env:USERPROFILE ".claude"
  ".claude.json" = Join-Path $env:USERPROFILE ".claude.json"
  ".codex"       = Join-Path $env:USERPROFILE ".codex"
  ".gitconfig"   = Join-Path $env:USERPROFILE ".gitconfig"
  ".git-credentials" = Join-Path $env:USERPROFILE ".git-credentials"
  ".ssh"         = Join-Path $env:USERPROFILE ".ssh"
  # gh speichert unter Windows in %APPDATA%\GitHub CLI; im Runner wird daraus ~/.config/gh.
  ".config/gh"   = Join-Path $env:APPDATA "GitHub CLI"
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
  if ((docker network ls --format "{{.Name}}") -contains $Network) {
    $list += @("--network", $Network)
  }
  return $list
}

switch ($Command) {
  "join" {
    if (-not $Link) { throw "Bitte den Join-Link angeben (Web: Workspace > Hosts > Join-Befehl erzeugen)." }
    # Der Ordner in der Docker-VM gehört root; orca-host läuft als uid 1000.
    docker run --rm --entrypoint sh -v "${configDir}:/d" $Image -c "chown 1000:1000 /d"
    $hostArgs = Get-OrcaHostArgs
    $optArgs = $SecurityOpt | ForEach-Object { "--security-opt"; $_ }
    $imageArgs = if ($RunnerImage) { @("--image", $RunnerImage) } else { @() }
    docker run --rm @hostArgs $Image join $Link --name $Name @imageArgs @optArgs
  }
  "run" {
    if ((docker ps -a --format "{{.Names}}") -contains "orca-host") { docker rm -f orca-host | Out-Null }
    $hostArgs = Get-OrcaHostArgs
    docker run -d --name orca-host --restart unless-stopped @hostArgs $Image run
  }
  "status" { docker exec orca-host orca-host status }
  "logs" { docker logs -f orca-host }
  "stop" { docker rm -f orca-host }
}
