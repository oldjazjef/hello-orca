# One-line installation of the hello-orca server on Windows (PowerShell):
#
#   irm https://raw.githubusercontent.com/oldjazjef/hello-orca/main/deploy/server/install.ps1 | iex
#
# Downloads the setup of the newest release (Orca-Server-Setup-<version>.exe) and starts it: the wizard checks the Docker
# engine (Docker Desktop, Rancher Desktop with dockerd, Podman), asks for the address, pulls the server image from GHCR
# (no sign-in) and starts the server. Windows asks for administrator rights (UAC). A file downloaded by PowerShell is not
# marked as coming from the internet, so SmartScreen does not stop the unsigned setup.
#
# Optional before the call: $env:ORCA_VERSION = "1.2.3" (a specific version), $env:ORCA_SETUP_ARGS = "/S /URL=orca.example.com"
# (silent installation; options in deploy/server/installer/windows/orca-server.nsi).
#
# Runs through "iex" in the caller's session: no "exit" (it would close the window), errors are thrown.
& {
  $ErrorActionPreference = "Stop"
  # Windows PowerShell 5.1 may still default to TLS 1.0; GitHub needs TLS 1.2.
  try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }
  $repo = "oldjazjef/hello-orca"
  $version = "$env:ORCA_VERSION" -replace "^v", ""
  if (-not $version) {
    $release = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/latest" -UseBasicParsing -Headers @{ "User-Agent" = "hello-orca-install" }
    $version = "$($release.tag_name)" -replace "^v", ""
  }
  if ($version -notmatch "^\d+\.\d+\.\d+$") { throw "The hello-orca version could not be determined (got `"$version`")." }
  $file = Join-Path ([System.IO.Path]::GetTempPath()) "Orca-Server-Setup-$version.exe"
  $url = "https://github.com/$repo/releases/download/v$version/Orca-Server-Setup-$version.exe"
  Write-Host "Downloading hello-orca server $version ..."
  $progress = $ProgressPreference
  # The progress bar makes Invoke-WebRequest very slow in Windows PowerShell 5.1.
  $ProgressPreference = "SilentlyContinue"
  try { Invoke-WebRequest -Uri $url -OutFile $file -UseBasicParsing } finally { $ProgressPreference = $progress }
  Write-Host "Starting the setup (Windows asks for administrator rights) ..."
  $setupArgs = if ($env:ORCA_SETUP_ARGS) { $env:ORCA_SETUP_ARGS } else { $null }
  $process = if ($setupArgs) { Start-Process -FilePath $file -ArgumentList $setupArgs -Verb RunAs -Wait -PassThru } else { Start-Process -FilePath $file -Verb RunAs -Wait -PassThru }
  Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
  if ($process.ExitCode -ne 0) { throw "The setup ended with exit code $($process.ExitCode)." }
  Write-Host "Done. Manage the server from the Start menu (folder Orca Server) or with orca-server.ps1 in %ProgramData%\Orca Server (update: orca-server.ps1 update)."
}
