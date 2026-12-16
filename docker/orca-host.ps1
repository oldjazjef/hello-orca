# Run orca-host on Windows as a container (Docker Desktop, Rancher Desktop in dockerd mode or another
# Docker-compatible engine). Background and limits: apps/host/README.md, the Windows (Docker Desktop) section.
#
# One command (the web app shows it with the link under Hosts; pulls the images, joins and starts the daemon):
#   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/oldjazjef/hello-orca/v<x.y.z>/docker/orca-host.ps1))) setup <link> -Version <x.y.z>
#
#   .\docker\orca-host.ps1 setup <link> [-Version <x.y.z>]   pull the images, join and run (also to update: new link)
#   .\docker\orca-host.ps1 join <link> [-SecurityOpt seccomp=unconfined]   once: let the host join
#   .\docker\orca-host.ps1 run             Start the daemon in the background (container "orca-host", restarts with Docker)
#   .\docker\orca-host.ps1 status|logs|stop
#
# Images:
#   Published (-Version <x.y.z>): ghcr.io/oldjazjef/orca-host:<x.y.z> and .../orca-runner:<x.y.z>, pulled without a
#     sign-in (multi-arch). Use the version of the server (the web app puts it into the command).
#   Development (repository checkout): build locally; the defaults -Image orca-host and runner image orca-runner fit.
#     docker build -f images/runner/Dockerfile -t orca-runner .
#     docker build -f docker/host.Dockerfile -t orca-host .
#   Server bundle (release): when building the bundle the workflow sets the defaults to the published images
#     (ghcr.io/<owner>/orca-host:<version> and .../orca-runner:<version>). The images come as a file from the release,
#     without a registry sign-in: `docker load -i orca-host-images-<version>.tar.gz` (contains both images, the names
#     match the defaults). Other images can be given with -Image and -RunnerImage.
#     `join` stores the runner image in the host configuration (orca-host join --image); a later `run`
#     keeps using it. After updating the bundle, run `join` again to set a new runner image.
param(
  [Parameter(Mandatory = $true, Position = 0)][ValidateSet("setup", "join", "run", "status", "logs", "stop")][string]$Command,
  [Parameter(Position = 1)][string]$Link,
  [string]$Name = $env:COMPUTERNAME,
  # Additional docker run --security-opt per runner, e.g. "seccomp=unconfined" for the Codex CLI sandbox.
  [string[]]$SecurityOpt = @(),
  # Compose network of the instance, if it runs on the same machine (then it is reachable as http://server:3000).
  [string]$Network = "hello-orca_default",
  # Image of the host container. In the bundle the default points to the published image.
  [string]$Image = "orca-host", # ORCA-BUNDLE-IMAGE
  # Runner image that `join` stores in the host configuration (empty: the host's default, "orca-runner").
  [string]$RunnerImage = "", # ORCA-BUNDLE-RUNNER-IMAGE
  # Published version (x.y.z or latest): sets -Image and -RunnerImage to the GHCR images of this version.
  [string]$Version = ""
)
$ErrorActionPreference = "Stop"

if ($Version) {
  $v = $Version -replace "^v", ""
  if ($v -ne "latest" -and $v -notmatch "^\d+\.\d+\.\d+$") { throw "Invalid version `"$Version`" (expected: 1.2.3 or latest)." }
  if (-not $PSBoundParameters.ContainsKey("Image")) { $Image = "ghcr.io/oldjazjef/orca-host:$v" }
  if (-not $PSBoundParameters.ContainsKey("RunnerImage")) { $RunnerImage = "ghcr.io/oldjazjef/orca-runner:$v" }
}

# Find the Docker CLI: PATH, otherwise prepend known locations (Rancher Desktop, Docker Desktop) to PATH.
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
  throw "Docker is missing. Install and start Docker Desktop or Rancher Desktop (container engine: dockerd)."
}
# docker writes errors to stderr; under "Stop" Windows PowerShell 5.1 would treat that as an abort.
$ErrorActionPreference = "Continue"
$infoOutput = (docker info 2>&1 | Out-String).Trim()
$infoCode = $LASTEXITCODE
if ($infoCode -ne 0 -and -not $env:DOCKER_HOST -and -not $env:DOCKER_CONTEXT) {
  # With Docker Desktop and Rancher Desktop installed: the active context often points to the engine that is not running.
  # Try known engine contexts and use the first one that answers for this process.
  $current = (docker context show 2>$null | Out-String).Trim()
  $names = @(docker context ls --format "{{.Name}}" 2>$null | ForEach-Object { "$_".Trim().TrimEnd("*").Trim() } | Where-Object { $_ })
  foreach ($name in (@("rancher-desktop", "default", "desktop-linux") + @($names | Where-Object { $_ -match "^podman" }))) {
    if ($name -eq $current -or -not ($names -contains $name)) { continue }
    $null = docker --context $name info --format "{{.OperatingSystem}}" 2>&1
    if ($LASTEXITCODE -eq 0) {
      $env:DOCKER_CONTEXT = $name
      Write-Host "Context `"${current}`" does not answer, using `"${name}`"."
      $infoOutput = (docker info 2>&1 | Out-String).Trim()
      $infoCode = $LASTEXITCODE
      break
    }
  }
}
$ErrorActionPreference = "Stop"
if ($infoCode -ne 0) {
  $detail = $infoOutput
  throw "The Docker daemon does not answer. Start the engine (Docker Desktop: `"Engine running`"; Rancher Desktop: container engine dockerd (moby), and wait until it is ready). Error from `"docker info`": $detail"
}
$engineOs = (docker info --format "{{.OperatingSystem}}" 2>$null | Out-String).Trim()

# Configuration and job sockets live in the Docker VM, not on Windows: Unix sockets do not work over the
# file share. The path must be the same for orca-host and the Docker daemon (it is passed on to the runners).
$configDir = "/var/lib/orca-host"
# The Windows home as the Docker daemon sees it. orca-host gets it as HOME so that the runners' login mounts
# (e.g. $HOME/.claude) are paths the daemon can resolve. Docker Desktop: /run/desktop/mnt/host/<drive>/...;
# other WSL engines (Rancher Desktop): /mnt/<drive>/....
$mountRoot = if ($engineOs -match "Docker Desktop") { "/run/desktop/mnt/host/" } else { "/mnt/" }
function ConvertTo-VmPath([string]$WindowsPath) {
  $p = $WindowsPath -replace "\\", "/"
  return $mountRoot + $p.Substring(0, 1).ToLower() + $p.Substring(2)
}
$vmHome = ConvertTo-VmPath $env:USERPROFILE

# On Windows gh stores its data in %APPDATA%\GitHub CLI, not in ~/.config/gh. orca-host gets the folder under the
# path the Docker daemon knows, and as GH_CONFIG_DIR: from there it mounts it into the runners (as ~/.config/gh).
# A mount to $vmHome/.config/gh is not enough: the path does not exist on the daemon, so the runner would get an empty folder.
$ghConfig = if ($env:GH_CONFIG_DIR) { $env:GH_CONFIG_DIR } else { Join-Path $env:APPDATA "GitHub CLI" }
$vmGhConfig = ConvertTo-VmPath $ghConfig

# Note: of these, orca-host passes only Claude/Codex (filtered) on to the runners, and .ssh, .git-credentials and the gh login only to the
# git sidecar, never to the agent's container. orca-host reads .gitconfig only for user.name and user.email.
$logins = @{
  ".claude"      = Join-Path $env:USERPROFILE ".claude"
  ".claude.json" = Join-Path $env:USERPROFILE ".claude.json"
  ".codex"       = Join-Path $env:USERPROFILE ".codex"
  ".gitconfig"   = Join-Path $env:USERPROFILE ".gitconfig"
  ".git-credentials" = Join-Path $env:USERPROFILE ".git-credentials"
  ".ssh"         = Join-Path $env:USERPROFILE ".ssh"
}

# Runners see only files. If the gh token is in the Windows Credential Manager, it is missing from hosts.yml, and
# cloning private repositories as well as pull requests fail in the runner.
function Test-GhLogin {
  $hostsFile = Join-Path $ghConfig "hosts.yml"
  if (-not (Test-Path -LiteralPath $hostsFile)) {
    Write-Warning "No gh login found ($hostsFile). For private repositories and pull requests: gh auth login --insecure-storage"
  } elseif (-not (Select-String -LiteralPath $hostsFile -Pattern "oauth_token:" -Quiet)) {
    Write-Warning "gh stores the token in the Windows Credential Manager; runners cannot see it. Run once: gh auth login --insecure-storage"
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

# Pulls a published image (name with a registry/owner part); local development images (orca-host) are left alone.
function Get-PublishedImage([string]$Name) {
  if (-not $Name -or $Name -notmatch "/") { return }
  # A versioned image that is already there (pulled before or loaded from the release file) is kept.
  if ($Name -notmatch ":latest$") {
    docker image inspect $Name *> $null
    if ($LASTEXITCODE -eq 0) { return }
  }
  Write-Host "Pulling $Name ..."
  $prev = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { & docker pull $Name 2>&1 | ForEach-Object { Write-Host "$_" } } finally { $ErrorActionPreference = $prev }
  if ($LASTEXITCODE -ne 0) { throw "$Name could not be pulled. Without internet access: docker load -i orca-host-images-<version>.tar.gz (from the release)." }
}

# If the instance runs on this machine (Compose network present), the host container reaches it as http://server:3000,
# not via localhost (inside the container that is the container itself).
function Convert-JoinLink([string]$JoinLink) {
  if ($JoinLink -match "^https?://(localhost|127\.0\.0\.1)(:\d+)?/" -and ((docker network ls --format "{{.Name}}") -contains $Network)) {
    $converted = $JoinLink -replace "^https?://(localhost|127\.0\.0\.1)(:\d+)?/", "http://server:3000/"
    Write-Host "The instance runs on this machine: using $converted"
    return $converted
  }
  return $JoinLink
}

function Invoke-Join([string]$JoinLink) {
  Test-GhLogin
  if (-not $JoinLink) { throw "Please give the join link (web: Workspace > Hosts > create the join command)." }
  # The folder in the Docker VM belongs to root; orca-host runs as uid 1000.
  docker run --rm --entrypoint sh -v "${configDir}:/d" $Image -c "chown 1000:1000 /d"
  $hostArgs = Get-OrcaHostArgs
  $optArgs = $SecurityOpt | ForEach-Object { "--security-opt"; $_ }
  $imageArgs = if ($RunnerImage) { @("--image", $RunnerImage) } else { @() }
  docker run --rm @hostArgs $Image join $JoinLink --name $Name @imageArgs @optArgs
  if ($LASTEXITCODE -ne 0) { throw "orca-host join failed (exit code $LASTEXITCODE)." }
}

function Start-OrcaHost {
  if ((docker ps -a --format "{{.Names}}") -contains "orca-host") { docker rm -f orca-host | Out-Null }
  $hostArgs = Get-OrcaHostArgs
  docker run -d --name orca-host --restart unless-stopped @hostArgs $Image run
  if ($LASTEXITCODE -ne 0) { throw "orca-host could not be started (exit code $LASTEXITCODE)." }
}

switch ($Command) {
  "setup" {
    # A link like "orca-host join <url>" copied completely also works.
    $joinLink = "$Link" -replace "^\s*orca-host\s+join\s+", ""
    Get-PublishedImage $Image
    Get-PublishedImage $RunnerImage
    Invoke-Join (Convert-JoinLink $joinLink)
    Start-OrcaHost
    Write-Host ""
    Write-Host "orca-host is running (container orca-host, restarts with Docker). Status: docker exec orca-host orca-host status"
  }
  "join" { Invoke-Join (Convert-JoinLink $Link) }
  "run" { Test-GhLogin; Start-OrcaHost }
  "status" { docker exec orca-host orca-host status }
  "logs" { docker logs -f orca-host }
  "stop" { docker rm -f orca-host }
}
