# Manage the hello-orca server (Windows, any Docker-compatible engine: Docker Desktop, Rancher Desktop in dockerd mode, Podman Desktop with Docker compatibility). Same commands as orca-server.sh. Details: README.md.
#
#   .\orca-server.ps1 install [-ImageFile <path>] [-Url <hostname>] [-Tls off|auto|internal] [-HttpPort <n>]
#                             [-HttpsPort <n>] [-Version <x.y.z>] [-Start] [-Force]
#   .\orca-server.ps1 load <path>           (offline: load the image file orca-server-image-<version>.tar.gz)
#   .\orca-server.ps1 check | engine-start | url
#   .\orca-server.ps1 setup-code            (show the setup code for the initial setup in the browser)
#   .\orca-server.ps1 start | stop | status | logs [service]
#   .\orca-server.ps1 update [<x.y.z>]      (newest or given release: new bundle files, pull the image, restart)
#   .\orca-server.ps1 update <path>         (offline: load a new image file, set ORCA_VERSION from it, restart)
#   .\orca-server.ps1 uninstall [-Purge] [-Yes]
#
# The server image is pulled from GHCR (public, no sign-in). Offline, the image file from the release works too: give it
# with -ImageFile or <path>, or put orca-server-image-*.tar.gz next to the script or into the current folder.
param(
  [Parameter(Mandatory = $true, Position = 0)][ValidateSet("install", "load", "check", "engine-start", "url", "setup-code", "start", "stop", "status", "logs", "update", "uninstall")][string]$Command,
  # load: path of the image file; update: version or path of the image file; logs: name of a service (server, postgres, caddy).
  [Parameter(Position = 1)][string]$Arg,
  # install: public hostname and TLS mode.
  [string]$Url = "localhost",
  [ValidateSet("off", "auto", "internal")][string]$Tls = "off",
  # install: host ports of Caddy (default 80 / 443); version of the image (default: version of the image file or of the bundle).
  [ValidateRange(1, 65535)][int]$HttpPort = 80,
  [ValidateRange(1, 65535)][int]$HttpsPort = 443,
  [string]$Version = "",
  # install: start the stack after setting up (the server image must be loaded).
  [switch]$Start,
  # install: image file (orca-server-image-<version>.tar.gz), loaded before setting up.
  [string]$ImageFile = "",
  # install: recreate the existing .env (changes the database password).
  [switch]$Force,
  # uninstall: also delete the volumes (database, files, certificates).
  [switch]$Purge,
  # uninstall -Purge: without confirmation.
  [switch]$Yes
)
$ErrorActionPreference = "Stop"
$startDir = (Get-Location).Path
Set-Location $PSScriptRoot

# The bundle's version is in VERSION (written when the release is built).
$bundleVersion = "latest"
if (Test-Path "VERSION") {
  $v = (Get-Content "VERSION" -Raw).Trim()
  if ($v) { $bundleVersion = $v }
}
$envFile = Join-Path $PSScriptRoot ".env"
# Where releases are downloaded from (overridable for tests).
$releaseBase = if ($env:ORCA_RELEASE_BASE) { $env:ORCA_RELEASE_BASE } else { "https://github.com/oldjazjef/hello-orca/releases" }
$releaseApi = if ($env:ORCA_RELEASE_API) { $env:ORCA_RELEASE_API } else { "https://api.github.com/repos/oldjazjef/hello-orca/releases/latest" }
# Windows PowerShell 5.1 may still default to TLS 1.0; GitHub needs TLS 1.2.
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }
$utf8 = New-Object System.Text.UTF8Encoding($false)

function Invoke-Docker {
  & docker @args
  if ($LASTEXITCODE -ne 0) { throw "docker $($args -join ' ') failed (exit code $LASTEXITCODE)." }
}

# Compose call: normally the plugin "docker compose". If the CLI does not find the plugin (e.g. Rancher Desktop,
# when the elevated setup does not know the plugin folders from ~/.docker/config.json), the Compose v2 program
# docker-compose.exe is used directly (see Get-DockerState).
$script:ComposeExe = $null

function Invoke-Compose {
  if ($script:ComposeExe) {
    & $script:ComposeExe --env-file .env @args
    if ($LASTEXITCODE -ne 0) { throw "docker-compose $($args -join ' ') failed (exit code $LASTEXITCODE)." }
  } else {
    Invoke-Docker compose --env-file .env @args
  }
}

# Checks whether a docker-compose program is Compose v2 or newer ("Docker Compose version v2.x.y").
function Test-ComposeV2([string]$Exe) {
  $prev = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { $out = (@(& $Exe version 2>&1) | ForEach-Object { "$_" }) -join " " } catch { $out = "" } finally { $ErrorActionPreference = $prev }
  return ($out -match "version v?([2-9]|\d{2,})\.")
}

# ---------------------------------------------------------------- Find and check the Docker engine
# Supports Docker Desktop, Rancher Desktop (dockerd/moby mode) and Podman Desktop with Docker compatibility.

# The installer runs elevated and often does not know the PATH of a freshly installed engine yet: add the user and
# machine PATH from the registry to the process PATH.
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

# Known folders with the Docker CLI (and rdctl or nerdctl for Rancher Desktop).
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
  # The setup may run under a different administrator account than the engine's user: check all profiles.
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

# Finds the Docker CLI (PATH, then known locations) and prepends its folder to the process PATH.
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

# Is Rancher Desktop installed (rdctl or program found)?
function Test-RancherInstalled {
  return [bool]((Find-EngineTool "rdctl") -or (Get-RancherExe))
}

# Does Rancher Desktop run in containerd mode (instead of dockerd/moby)? According to "rdctl list-settings", otherwise unknown.
function Test-RancherContainerd {
  $rdctl = Find-EngineTool "rdctl"
  if (-not $rdctl) { return $false }
  try {
    $json = (& $rdctl list-settings 2>$null | Out-String)
    if ($json) {
      $settings = $json | ConvertFrom-Json -ErrorAction Stop
      # Newer versions: containerEngine.name; older ones: containerEngine as a string.
      $engine = $settings.containerEngine
      $name = if ($engine -is [string]) { $engine } else { "$($engine.name)" }
      if ($name) { return ($name -eq "containerd") }
    }
  } catch { }
  return $false
}

# Shortened error output.
function Format-ErrorText([string]$Text, [int]$Max = 300) {
  $t = (($Text -split "[\r\n]+" | Where-Object { $_.Trim() }) -join " ").Trim()
  if ($t.Length -gt $Max) { $t = $t.Substring(0, $Max) + "..." }
  return $t
}

# Runs "docker <args>" and returns exit code, output (stdout) and error text (stderr) separately.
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

# If Docker Desktop and Rancher Desktop are both installed, the active Docker context often stays on the engine that
# is not running (e.g. "desktop-linux" while Rancher Desktop answers via "default"). If the active
# context does not answer, this function tries the known engine contexts and sets DOCKER_CONTEXT for this process
# (and everything it starts) to the first one that answers. The user's setting stays unchanged.
# Contexts of other programs (such as their own sandbox engines) are deliberately not tried.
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

# Name of the engine from "docker info" (OperatingSystem) or the installed programs.
function Get-EngineName([string]$OperatingSystem, [string]$Context) {
  if ($OperatingSystem -match "Docker Desktop" -or $Context -match "desktop-linux") { return "Docker Desktop" }
  if ($OperatingSystem -match "Rancher" -or $Context -match "rancher") { return "Rancher Desktop" }
  if ($OperatingSystem -match "podman" -or $Context -match "podman") { return "Podman" }
  if ($OperatingSystem) { return "Other Docker engine ($OperatingSystem)" }
  if (Test-RancherInstalled) { return "Rancher Desktop" }
  if (Get-DockerDesktopExe) { return "Docker Desktop" }
  return "Docker engine"
}

# Checks the environment. Sets $script:DockerReport (lines for "check") and returns the status:
# 0 ready, 10 no engine/CLI installed, 11 Compose v2 missing, 12 daemon does not answer,
# 13 Rancher Desktop in containerd mode (or engine installed but without a Docker CLI).
function Get-DockerState {
  $script:DockerReport = @()
  $docker = Initialize-DockerPath
  $nerdctl = Find-EngineTool "nerdctl"
  $rancher = Test-RancherInstalled

  if (-not $docker) {
    if ($rancher -or $nerdctl) {
      $script:DockerReport += "Rancher Desktop is installed, but there is no Docker CLI (docker.exe). Rancher Desktop probably runs in containerd mode."
      return 13
    }
    if (Find-EngineTool "podman") {
      $script:DockerReport += "Podman is installed, but without Docker compatibility (docker.exe is missing)."
      return 13
    }
    $script:DockerReport += "No Docker-compatible engine found (docker.exe is not in PATH and not in the known folders)."
    return 10
  }
  $script:DockerReport += "Docker-CLI: $docker"

  $ctx = Invoke-DockerCapture @("context", "show")
  $context = if ($ctx.Code -eq 0) { $ctx.Out } else { "" }
  if ($context) { $script:DockerReport += "Context: $context" }

  $script:ComposeExe = $null
  $compose = Invoke-DockerCapture @("compose", "version")
  if ($compose.Code -ne 0) {
    $standalone = Find-EngineTool "docker-compose"
    if ($standalone -and (Test-ComposeV2 $standalone)) {
      # Compose v2 is there, just not registered as a plugin: use it directly.
      $script:ComposeExe = $standalone
      $script:DockerReport += "Compose v2: $standalone"
    } else {
      $script:DockerReport += "`"docker compose`" (Compose v2) is missing."
      if ($standalone) { $script:DockerReport += "Only an old `"docker-compose`" (v1, $standalone) is present; hello-orca needs Compose v2. Update the engine." }
      return 11
    }
  }

  $info = Invoke-DockerCapture @("info", "--format", "{{.OperatingSystem}}")
  if ($info.Code -ne 0) {
    $other = Select-ReachableContext $context
    if ($other) {
      $script:DockerReport += "Context `"${context}`" does not answer, using `"${other}`"."
      $context = $other
      $info = Invoke-DockerCapture @("info", "--format", "{{.OperatingSystem}}")
    }
  }
  if ($info.Code -ne 0) {
    $name = Get-EngineName "" $context
    $script:DockerReport = @("Engine: $name") + $script:DockerReport
    if ($rancher -and (Test-RancherContainerd)) {
      $script:DockerReport += "Rancher Desktop runs in containerd mode: the Docker daemon is missing."
      return 13
    }
    $script:DockerReport += "Error from `"docker info`": " + (Format-ErrorText $info.Err)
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
    10 { throw "Docker is missing. Install Docker Desktop or Rancher Desktop (container engine: dockerd). $detail" }
    11 { throw "`"docker compose`" (Compose v2) is missing. Update the engine. $detail" }
    12 { throw "The Docker daemon does not answer. Start the engine (Docker Desktop: `"Engine running`"; Rancher Desktop: wait until it is ready). $detail" }
    13 { throw "The engine cannot be used as Docker. Rancher Desktop: choose Preferences > Container Engine > dockerd (moby). $detail" }
  }
}

# Tries to start the installed engine. Prints the name of the engine (one line); exit 0 started, 1 nothing to start.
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
  # Never start Docker Desktop if only Rancher Desktop is installed (see above).
  if ($ddExe) {
    Start-Process -FilePath $ddExe
    return "Docker Desktop"
  }
  return $null
}

Initialize-DockerPath | Out-Null

function Assert-Env {
  if (-not (Test-Path $envFile)) { throw ".env is missing. Run `".\orca-server.ps1 install`" first." }
}

function Get-EnvValue([string]$Key) {
  $line = Get-Content $envFile | Where-Object { $_ -like "$Key=*" } | Select-Object -Last 1
  if ($line) { return $line.Substring($Key.Length + 1) }
  return ""
}

# Sets KEY=VALUE in .env (replaces an existing or commented-out line, otherwise appends). UTF-8 without BOM, LF.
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
  # .env contains the database password: on Windows only administrators, SYSTEM and the current user.
  if (-not $IsWindows -and $PSVersionTable.PSEdition -eq "Core") { return }
  $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
  & icacls.exe $envFile /inheritance:r /grant:r "*S-1-5-32-544:F" "*S-1-5-18:F" "${user}:F" | Out-Null
  if ($LASTEXITCODE -ne 0) { Write-Warning "The permissions of .env could not be restricted." }
}

function New-RandomPassword {
  $bytes = New-Object byte[] 24
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($bytes)
  $rng.Dispose()
  return (($bytes | ForEach-Object { $_.ToString("x2") }) -join "")
}

# Shows the setup code for the initial setup in the browser (only if .env contains one).
function Show-SetupCode {
  $code = Get-EnvValue "ORCA_SETUP_TOKEN"
  if (-not $code) { return }
  Write-Host ""
  Write-Host "Setup code for the initial setup in the browser (required in the setup form; stored in .env as ORCA_SETUP_TOKEN):"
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

# Newest image file orca-server-image-*.tar(.gz) next to the script or in the folder it was called from.
function Find-ImageFile {
  foreach ($d in @($PSScriptRoot, $startDir)) {
    $found = @(Get-ChildItem -Path $d -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -like "orca-server-image-*.tar.gz" -or $_.Name -like "orca-server-image-*.tar" })
    if ($found.Count -gt 0) {
      return ($found | Sort-Object { if ($_.Name -match "(\d+)\.(\d+)\.(\d+)") { [int]$Matches[1] * 1000000 + [int]$Matches[2] * 1000 + [int]$Matches[3] } else { 0 } } | Select-Object -Last 1).FullName
    }
  }
  return ""
}

# Loads the image file (docker load, .tar or .tar.gz) and returns the version of the orca-server image.
function Import-ImageFile([string]$File) {
  $path = $File
  if (-not [System.IO.Path]::IsPathRooted($path)) { $path = Join-Path $startDir $path }
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
    throw "Image file `"$File`" not found. Download the file orca-server-image-<version>.tar.gz from the release."
  }
  Write-Host "Loading image file $path (this can take a few minutes) ..."
  # docker writes the progress to stderr; without "Continue" PowerShell would treat that as an error.
  $prev = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { $lines = @(& docker load -i $path 2>&1 | ForEach-Object { "$_" }) } finally { $ErrorActionPreference = $prev }
  $code = $LASTEXITCODE
  foreach ($l in $lines) { Write-Host $l }
  if ($code -ne 0) {
    throw "`"docker load`" failed (exit code $code). Is the file completely downloaded and a Docker image (orca-server-image-<version>.tar.gz)?"
  }
  $ref = $lines | ForEach-Object { if ($_ -match "^Loaded image: *(\S*orca-server:\S+)$") { $Matches[1] } } | Select-Object -Last 1
  if (-not $ref) {
    throw "The file contains no orca-server image. What is needed is orca-server-image-<version>.tar.gz (orca-host-images-<version>.tar.gz belongs on the host machines)."
  }
  $loaded = $ref.Substring($ref.LastIndexOf(":") + 1)
  if ($loaded -notmatch "^\d+\.\d+\.\d+$") { throw "The image has the version `"$loaded`" (expected: 1.2.3)." }
  Write-Host "Loaded: $ref (version $loaded)"
  return $loaded
}

# Name of the server image according to the compose file and .env.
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

# Compose output as lines, without aborting on errors (for "config").
function Get-ComposeOutput([string[]]$ComposeArgs) {
  $prev = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try {
    if ($script:ComposeExe) { return @(& $script:ComposeExe --env-file .env @ComposeArgs 2>$null | ForEach-Object { "$_" }) }
    return @(& docker compose --env-file .env @ComposeArgs 2>$null | ForEach-Object { "$_" })
  } finally { $ErrorActionPreference = $prev }
}

# Gives an existing database the password from .env. Postgres takes over POSTGRES_PASSWORD only on the very first
# start of an empty volume. If the volume <project>_pg-data already exists (earlier start via docker compose from the
# repository, earlier installation without .env, install -Force), the new password no longer matches and the server cannot
# sign in. Therefore: stop the project's containers and set the password in Postgres' single-user mode.
# The data stays unchanged.
function Set-ExistingDbPassword([string]$Password) {
  $config = Get-ComposeOutput @("config")
  $project = ($config | Where-Object { $_ -match "^name:\s*(\S+)" } | ForEach-Object { $Matches[1] } | Select-Object -First 1)
  if (-not $project) { $project = "hello-orca" }
  $volume = "${project}_pg-data"
  docker volume inspect $volume *> $null
  if ($LASTEXITCODE -ne 0) { return }
  if (-not $Password) { throw "POSTGRES_PASSWORD is missing in .env." }
  $user = Get-EnvValue "POSTGRES_USER"
  if ($user -notmatch "^[a-z_][a-z0-9_]*$") { throw "POSTGRES_USER `"$user`" in .env is invalid." }
  $pgImage = (Get-ComposeOutput @("config", "--images")) | Where-Object { $_ -match "(^|/)postgres:" } | Select-Object -First 1
  if (-not $pgImage) { $pgImage = "postgres:17" }
  Write-Host "Existing database found (volume $volume). It gets the password from .env; the data is kept."
  # No second Postgres process on the same files: stop all containers that use the volume.
  $running = @(docker ps -q --filter "volume=$volume")
  if ($running.Count -gt 0) { Invoke-Docker stop @running | Out-Null }
  $prev = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  # Windows PowerShell prepends a BOM to text sent to a program, depending on the console (Postgres: syntax error);
  # the container removes it (and CR). The password goes via stdin, not via arguments or the environment.
  try {
    $out = @("ALTER USER `"$user`" WITH PASSWORD '$($Password.Replace("'", "''"))';" | & docker run --rm -i --user postgres -v "${volume}:/var/lib/postgresql/data" $pgImage sh -c "sed '1s/^\xEF\xBB\xBF//' | tr -d '\r' | postgres --single -D /var/lib/postgresql/data postgres" 2>&1 | ForEach-Object { "$_" })
    $code = $LASTEXITCODE
  } finally { $ErrorActionPreference = $prev }
  if ($code -ne 0 -or ($out -match "ERROR:")) {
    throw "The password of the existing database could not be set: $(Format-ErrorText ($out -join "`n"))"
  }
}

# Pulls an image if it is not there yet; returns $true if it is there afterwards.
function Get-ImageIfMissing([string]$Image) {
  docker image inspect $Image *> $null
  if ($LASTEXITCODE -eq 0) { return $true }
  Write-Host "Pulling $Image ..."
  # docker writes the progress to stderr; without "Continue" PowerShell would treat that as an error.
  $prev = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { & docker pull $Image 2>&1 | ForEach-Object { Write-Host "$_" } } finally { $ErrorActionPreference = $prev }
  return ($LASTEXITCODE -eq 0)
}

# Makes sure the server image is there: pulls it from GHCR if missing (no sign-in), with a clear message if that fails.
function Assert-Image {
  $image = Get-ExpectedImage
  if (-not $image) { throw "The compose file could not be read (is ORCA_VERSION set in .env?)." }
  if (-not (Get-ImageIfMissing $image)) {
    throw "The server image $image could not be pulled. Without internet access load the image file with `".\orca-server.ps1 load <path>`" (orca-server-image-$(Get-EnvValue 'ORCA_VERSION').tar.gz from the release)."
  }
}

# Version of the newest release (1.2.3).
function Get-LatestVersion {
  try { $tag = "$((Invoke-RestMethod -Uri $releaseApi -UseBasicParsing -Headers @{ "User-Agent" = "hello-orca-server" }).tag_name)" } catch { $tag = "" }
  $v = $tag -replace "^v", ""
  if ($v -notmatch "^\d+\.\d+\.\d+$") { throw "The newest version could not be determined ($releaseApi). Give it: update <x.y.z>." }
  return $v
}

# Replaces the bundle files (compose file, scripts, README, ...) with those of release <version>; .env stays.
# PowerShell has read this script completely, so replacing it while it runs is safe.
function Update-BundleFiles([string]$TargetVersion) {
  $name = "orca-server-$TargetVersion"
  $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("orca-" + [guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    $zip = Join-Path $tmp "bundle.zip"
    Write-Host "Downloading $name.zip ..."
    try { Invoke-WebRequest -Uri "$releaseBase/download/v$TargetVersion/$name.zip" -OutFile $zip -UseBasicParsing } catch { throw "Download of $releaseBase/download/v$TargetVersion/$name.zip failed: $($_.Exception.Message)" }
    Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $tmp "x") -Force
    $src = Join-Path (Join-Path $tmp "x") $name
    if (-not (Test-Path -LiteralPath (Join-Path $src "orca-server.ps1"))) { throw "The bundle $name.zip has an unexpected layout." }
    foreach ($item in @(Get-ChildItem -LiteralPath $src -Force)) {
      if ($item.Name -eq ".env") { continue }
      Copy-Item -LiteralPath $item.FullName -Destination (Join-Path $PSScriptRoot $item.Name) -Recurse -Force
    }
  } finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}

switch ($Command) {
  "check" {
    # Output (for the setup): lines with engine, context and error text; for the exit code see Get-DockerState.
    $state = Get-DockerState
    $summary = switch ($state) {
      0 { "Docker is ready." }
      10 { "Docker is not installed." }
      11 { "Compose v2 is missing." }
      12 { "The Docker daemon does not answer." }
      13 { "Rancher Desktop in containerd mode or no Docker CLI." }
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
    # Only the code, without text: the setup reads the output.
    Write-Host (Get-EnvValue "ORCA_SETUP_TOKEN")
  }
  "load" {
    if (-not $Arg) { throw "Usage: .\orca-server.ps1 load <path to the file orca-server-image-<version>.tar.gz>" }
    Test-Docker
    $loaded = Import-ImageFile $Arg
    if (Test-Path $envFile) {
      $want = Get-EnvValue "ORCA_VERSION"
      if ($want -ne $loaded) {
        throw "The file contains version $loaded, the installed one (ORCA_VERSION) is $want. To switch to the new version: `".\orca-server.ps1 update <path>`"; otherwise load the file for $want."
      }
      Assert-Image
    }
    Write-Host "Image loaded. Continue with `".\orca-server.ps1 start`" (or install)."
  }
  "install" {
    $hostName = $Url -replace "^https?://", "" -replace "/.*$", ""
    if (-not $hostName) { throw "-Url must not be empty." }
    if ($hostName -notmatch "^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$") { throw "Invalid hostname `"$hostName`"." }
    if ($Version) {
      $Version = $Version -replace "^v", ""
      if ($Version -ne "latest" -and $Version -notmatch "^\d+\.\d+\.\d+$") { throw "Invalid version `"$Version`" (expected: 1.2.3 or latest)." }
    }
    Test-Docker
    if (-not $ImageFile) { $ImageFile = Find-ImageFile }
    if ($ImageFile) {
      $loaded = Import-ImageFile $ImageFile
      if ($Version -and $Version -ne $loaded) { throw "The image file contains version $loaded, but $Version was requested." }
      $bundleVersion = $loaded
    } elseif ($Version) {
      $bundleVersion = $Version
    }
    if ($bundleVersion -eq "latest") { $bundleVersion = Get-LatestVersion }
    if ((Test-Path $envFile) -and -not $Force) {
      Write-Host ".env already exists and stays unchanged, only ORCA_VERSION is set (recreate it with -Force; that changes the database password)."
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
      # Setup code: protects the initial setup until the first admin is created (the server requires it in the setup form).
      Set-EnvValue "ORCA_SETUP_TOKEN" (New-RandomPassword)
      Set-EnvValue "DATABASE_URL" ("postgres://{0}:{1}@postgres:5432/{2}" -f (Get-EnvValue "POSTGRES_USER"), $pw, (Get-EnvValue "POSTGRES_DB"))
      Write-Host ".env created (version $bundleVersion, address $hostName, TLS $Tls)."
    }
    # Also with an existing .env: heals a database whose password does not match .env (e.g. after an earlier
    # run that created a new .env next to an old database). Without an existing database nothing happens.
    Set-ExistingDbPassword (Get-EnvValue "POSTGRES_PASSWORD")
    Assert-Image
    if ($Start) {
      Invoke-Compose up -d --wait
      Write-Host ""
      Write-Host "hello-orca is running: $(Get-PublicUrl)  (status for the instance admin: $(Get-PublicUrl)/admin)"
      Show-SetupCode
    } else {
      Write-Host ""
      Write-Host "Start: .\orca-server.ps1 start"
      Show-SetupCode
    }
  }
  "start" {
    Test-Docker; Assert-Env
    Assert-Image
    Invoke-Compose up -d --wait
    Write-Host ""
    Write-Host "hello-orca is running: $(Get-PublicUrl)  (status for the instance admin: $(Get-PublicUrl)/admin)"
    Show-SetupCode
  }
  "stop" {
    Test-Docker; Assert-Env
    Invoke-Compose stop
  }
  "status" {
    Test-Docker; Assert-Env
    Write-Host "Version: $(Get-EnvValue 'ORCA_VERSION')   Address: $(Get-PublicUrl)"
    Invoke-Compose ps
  }
  "logs" {
    Test-Docker; Assert-Env
    $services = if ($Arg) { @($Arg) } else { @() }
    Invoke-Compose logs -f --tail 200 @services
  }
  "update" {
    Test-Docker; Assert-Env
    $previous = Get-EnvValue "ORCA_VERSION"
    $isVersion = ($Arg -replace "^v", "") -match "^\d+\.\d+\.\d+$"
    $file = if ($Arg -and -not $isVersion) { $Arg } elseif (-not $Arg) { Find-ImageFile } else { "" }
    if ($file) {
      # Offline: image file given or lying next to the script.
      $target = Import-ImageFile $file
    } else {
      $target = if ($isVersion) { $Arg -replace "^v", "" } else { Get-LatestVersion }
      if ($target -eq $previous -and -not $Arg) { Write-Host "Already on the newest version $target."; break }
      # Pull first: without the image nothing changes (bundle files and ORCA_VERSION stay).
      $image = Get-ExpectedImage
      if (-not $image) { throw "The compose file could not be read (is ORCA_VERSION set in .env?)." }
      $image = $image.Substring(0, $image.LastIndexOf(":")) + ":" + $target
      if (-not (Get-ImageIfMissing $image)) {
        throw "The image $image could not be pulled; ORCA_VERSION stays $previous. Offline: update <path to orca-server-image-$target.tar.gz>."
      }
      Update-BundleFiles $target
    }
    Set-EnvValue "ORCA_VERSION" $target
    Write-Host "ORCA_VERSION=$target"
    Assert-Image
    Invoke-Compose up -d --wait
    Write-Host "Updated to $target."
  }
  "uninstall" {
    Test-Docker; Assert-Env
    if ($Purge) {
      if (-not $Yes) {
        $answer = Read-Host "Delete all data (database, files, certificates) irreversibly? Type `"yes`""
        if ($answer -ne "yes") { throw "Aborted." }
      }
      Invoke-Compose down --volumes
      Write-Host "Containers and volumes have been deleted."
    } else {
      Invoke-Compose down
      Write-Host "Containers have been removed, the data (volumes) is kept. To delete the data too: -Purge."
    }
  }
}
