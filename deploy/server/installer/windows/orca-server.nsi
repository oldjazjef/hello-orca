; Orca-Server-Setup: NSIS installer for the hello-orca server on Windows (Docker Desktop, Rancher Desktop with dockerd or another Docker engine).
;
; Build (Linux or Windows, NSIS 3):
;   makensis -WX -DVERSION=1.2.3 -DBUNDLE_DIR=<bundle-folder> [-DOUT_FILE=Orca-Server-Setup-1.2.3.exe] orca-server.nsi
; BUNDLE_DIR is the assembled server bundle (docker-compose.yml, Caddyfile, .env.example, orca-server.ps1,
; orca-host.ps1, VERSION, README.md). The file must be UTF-8 with BOM (it still contains non-ASCII legacy shortcut names).
;
; Flow: files to %ProgramData%\Orca Server -> check Docker (install it with winget if needed and wait for the
; daemon) -> orca-server.ps1 install -ImageFile <path> -Start (loads the image with docker load, sets up,
; starts) -> Start menu. The logic lives in orca-server.ps1, this file is only the UI.
;
; No registry login: the image file orca-server-image-<version>.tar.gz from the release is chosen in the setup via
; a file dialog (prefilled if it lies next to Setup.exe; $EXEDIR).
; Upgrade: run a newer setup and choose the new image file; .env and data are kept.
;
; Folders: $PROGRAMFILES64\Orca Server (uninstaller, icon) and %ProgramData%\Orca Server (bundle and .env).
; Silent installation (/S): /IMAGE=<path> /URL= /TLS=off|internal|auto /HTTPPORT= /HTTPSPORT= /NOSTART
; (without /IMAGE, orca-server-image-*.tar.gz is searched next to Setup.exe).

Unicode true
!ifndef VERSION
  !error "VERSION is missing (makensis -DVERSION=1.2.3)"
!endif
!ifndef BUNDLE_DIR
  !error "BUNDLE_DIR is missing (makensis -DBUNDLE_DIR=<bundle-folder>)"
!endif
!ifndef OUT_FILE
  !define OUT_FILE "Orca-Server-Setup-${VERSION}.exe"
!endif
!ifndef ICON_FILE
  !define ICON_FILE "../../../../apps/desktop/build/icon.ico"
!endif

!define APP_NAME "Orca Server"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\OrcaServer"
!define DOCKER_URL "https://docs.docker.com/desktop/setup/install/windows-install/"

Name "${APP_NAME}"
OutFile "${OUT_FILE}"
InstallDir "$PROGRAMFILES64\${APP_NAME}"
InstallDirRegKey HKLM "${UNINST_KEY}" "InstallLocation"
RequestExecutionLevel admin
SetCompressor /SOLID lzma
BrandingText "hello-orca server ${VERSION}"

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1033 "ProductName" "${APP_NAME}"
VIAddVersionKey /LANG=1033 "CompanyName" "hello-orca"
VIAddVersionKey /LANG=1033 "FileDescription" "hello-orca server setup"
VIAddVersionKey /LANG=1033 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "hello-orca"

!include MUI2.nsh
!include nsDialogs.nsh
!include LogicLib.nsh
!include FileFunc.nsh
!include TextFunc.nsh
!include x64.nsh
!include WinMessages.nsh

Var EngineName
Var DockerOut

!define MUI_ICON "${ICON_FILE}"
!define MUI_UNICON "${ICON_FILE}"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Set up hello-orca server ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "This wizard sets up the hello-orca server (server, PostgreSQL and Caddy) with a Docker engine (Docker Desktop or Rancher Desktop with dockerd).$\r$\n$\r$\nIt checks Docker, asks for the address and the server's image file (orca-server-image-<version>.tar.gz from the release, no registry login needed), creates the files and starts the server.$\r$\n$\r$\nAn existing installation keeps its configuration (.env) and data; for an upgrade choose the new image file.$\r$\n$\r$\nWindows SmartScreen may warn about the unsigned setup: More info, then Run anyway."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Open hello-orca in the browser"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenOrca
!define MUI_FINISHPAGE_TEXT "The files are in %ProgramData%\Orca Server. The containers restart with the Docker engine (restart: unless-stopped); the engine (Docker Desktop or Rancher Desktop) should start automatically at sign-in for that.$\r$\n$\r$\nStart menu: Orca Server."

Var Url
Var Tls
Var HttpPort
Var HttpsPort
Var ImageFile
Var StartAfter
Var Existing
Var OrcaUrl
Var PsExe
Var Script
Var DataDir
Var UrlCtl
Var TlsCtl
Var HttpCtl
Var HttpsCtl
Var ImageCtl
Var StartCtl

!insertmacro MUI_PAGE_WELCOME
Page custom ConfigPageCreate ConfigPageLeave
Page custom ImagePageCreate ImagePageLeave
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

; ------------------------------------------------------------------ Helper functions

; Checks whether the text contains only characters from the allowed list (and is not empty). Result on the stack: 1 or 0.
; Call: Push <allowed> / Push <text> / Call IsSafe / Pop $0
Function IsSafe
  Exch $R0 ; text
  Exch
  Exch $R1 ; allowed characters
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  StrLen $R3 $R0
  ${If} $R3 == 0
    StrCpy $R0 0
    Goto done
  ${EndIf}
  StrCpy $R2 0
  outer:
    StrCpy $R4 $R0 1 $R2
    StrCpy $R5 0
    inner:
      StrCpy $R6 $R1 1 $R5
      ${If} $R6 == ""
        StrCpy $R0 0
        Goto done
      ${EndIf}
      StrCmpS $R6 $R4 found
      IntOp $R5 $R5 + 1
      Goto inner
    found:
    IntOp $R2 $R2 + 1
    ${If} $R2 < $R3
      Goto outer
    ${EndIf}
  StrCpy $R0 1
  done:
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Exch $R0
FunctionEnd

; Runs orca-server.ps1 with the arguments from the stack, output in the log. Exit code on the stack.
Function RunScriptLog
  Exch $R0
  nsExec::ExecToLog '"$PsExe" -NoProfile -ExecutionPolicy Bypass -File "$Script" $R0'
  Pop $R0
  Exch $R0
FunctionEnd

; Like RunScriptLog, but the output ends up on the stack (exit code on top, the output below).
Function RunScriptCapture
  Exch $R0
  nsExec::ExecToStack '"$PsExe" -NoProfile -ExecutionPolicy Bypass -File "$Script" $R0'
  Pop $R0 ; exit code
  Exch    ; stack: saved $R0, output
  Exch $R0
FunctionEnd

Function OpenOrca
  ExecShell "open" "$OrcaUrl"
FunctionEnd

Function ShowError
  Exch $R0
  DetailPrint "ERROR: $R0"
  MessageBox MB_OK|MB_ICONSTOP "$R0" /SD IDOK
  Pop $R0
FunctionEnd

; ------------------------------------------------------------------ Initialization

Function .onInit
  SetShellVarContext all
  ${If} ${RunningX64}
    SetRegView 64
  ${Else}
    MessageBox MB_OK|MB_ICONSTOP "hello-orca server needs 64-bit Windows (Docker engines run only there)." /SD IDOK
    Abort
  ${EndIf}
  StrCpy $DataDir "$APPDATA\${APP_NAME}"
  StrCpy $Url "localhost"
  StrCpy $Tls "off"
  StrCpy $HttpPort "80"
  StrCpy $HttpsPort "443"
  StrCpy $StartAfter 1
  StrCpy $Existing 0
  ${If} ${FileExists} "$DataDir\.env"
    StrCpy $Existing 1
  ${EndIf}
  ; Command line (mainly for /S)
  ${GetParameters} $R0
  ${GetOptions} $R0 "/URL=" $Url
  ${GetOptions} $R0 "/TLS=" $Tls
  ${GetOptions} $R0 "/HTTPPORT=" $HttpPort
  ${GetOptions} $R0 "/HTTPSPORT=" $HttpsPort
  ${GetOptions} $R0 "/IMAGE=" $ImageFile
  ClearErrors
  ${GetOptions} $R0 "/NOSTART" $R1
  ${IfNot} ${Errors}
    StrCpy $StartAfter 0
  ${EndIf}
  ClearErrors
  ; Without /IMAGE: look for the image file next to Setup.exe (the highest version if there are several).
  ${If} $ImageFile == ""
    Call FindImageNextToSetup
  ${EndIf}
  ; Silent installation: the same checks as the pages.
  ${If} ${Silent}
    Call ValidateConfig
    Call ValidateImage
  ${EndIf}
FunctionEnd

; ------------------------------------------------------------------ Page: configuration

Function ConfigPageCreate
  ${If} $Existing == 1
    Abort ; upgrade: the existing .env stays, no questions
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "Configuration" "Address, TLS and ports of the server."
  nsDialogs::Create 1018
  Pop $R0
  ${If} $R0 == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 10u "Public address (hostname only, without https://; local: localhost):"
  Pop $R0
  ${NSD_CreateText} 0 11u 100% 12u "$Url"
  Pop $UrlCtl
  ${NSD_CreateLabel} 0 29u 100% 10u "TLS mode:"
  Pop $R0
  ${NSD_CreateDropList} 0 40u 100% 60u ""
  Pop $TlsCtl
  ${NSD_CB_AddString} $TlsCtl "off: HTTP only (local or behind a reverse proxy)"
  ${NSD_CB_AddString} $TlsCtl "internal: self-signed certificate (Caddy's own CA)"
  ${NSD_CB_AddString} $TlsCtl "auto: Let's Encrypt (public hostname, ports 80 and 443 required)"
  ${If} $Tls == "internal"
    SendMessage $TlsCtl ${CB_SETCURSEL} 1 0
  ${ElseIf} $Tls == "auto"
    SendMessage $TlsCtl ${CB_SETCURSEL} 2 0
  ${Else}
    SendMessage $TlsCtl ${CB_SETCURSEL} 0 0
  ${EndIf}
  ${NSD_CreateLabel} 0 62u 48% 10u "HTTP port:"
  Pop $R0
  ${NSD_CreateNumber} 0 73u 48% 12u "$HttpPort"
  Pop $HttpCtl
  ${NSD_CreateLabel} 52% 62u 48% 10u "HTTPS port:"
  Pop $R0
  ${NSD_CreateNumber} 52% 73u 48% 12u "$HttpsPort"
  Pop $HttpsCtl
  ${NSD_CreateLabel} 0 92u 100% 30u "With a different HTTP port the address is http://<hostname>:<port>. Let's Encrypt (auto) needs ports 80 and 443. The settings are later stored in .env and can be changed there."
  Pop $R0
  nsDialogs::Show
FunctionEnd

Function ConfigPageLeave
  ${NSD_GetText} $UrlCtl $Url
  ${NSD_GetText} $HttpCtl $HttpPort
  ${NSD_GetText} $HttpsCtl $HttpsPort
  SendMessage $TlsCtl ${CB_GETCURSEL} 0 0 $R0
  ${If} $R0 == 1
    StrCpy $Tls "internal"
  ${ElseIf} $R0 == 2
    StrCpy $Tls "auto"
  ${Else}
    StrCpy $Tls "off"
  ${EndIf}
  Call ValidateConfig
FunctionEnd

; Checks $Url, $HttpPort, $HttpsPort and $Tls. On an error: message and Abort (the page stays, or the silent setup ends).
Function ValidateConfig
  ${If} $Existing == 1
    Return
  ${EndIf}
  Push "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-"
  Push $Url
  Call IsSafe
  Pop $R0
  ${If} $R0 != 1
    MessageBox MB_OK|MB_ICONEXCLAMATION "The address may contain only letters, digits, dots and hyphens (no https://, no path) and must not be empty." /SD IDOK
    Abort
  ${EndIf}
  ${If} $HttpPort == ""
  ${OrIf} $HttpPort < 1
  ${OrIf} $HttpPort > 65535
    MessageBox MB_OK|MB_ICONEXCLAMATION "The HTTP port must be between 1 and 65535." /SD IDOK
    Abort
  ${EndIf}
  ${If} $HttpsPort == ""
  ${OrIf} $HttpsPort < 1
  ${OrIf} $HttpsPort > 65535
    MessageBox MB_OK|MB_ICONEXCLAMATION "The HTTPS port must be between 1 and 65535." /SD IDOK
    Abort
  ${EndIf}
  ${If} $Tls != "off"
  ${AndIf} $Tls != "internal"
  ${AndIf} $Tls != "auto"
    MessageBox MB_OK|MB_ICONEXCLAMATION "Invalid TLS mode $\"$Tls$\" (off, internal or auto)." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

; ------------------------------------------------------------------ Page: image file and start

; Looks for $EXEDIR\orca-server-image-*.tar.gz and sets $ImageFile to the last match (empty if none).
Function FindImageNextToSetup
  FindFirst $R1 $R2 "$EXEDIR\orca-server-image-*.tar.gz"
  ${DoWhile} $R2 != ""
    StrCpy $ImageFile "$EXEDIR\$R2"
    FindNext $R1 $R2
  ${Loop}
  FindClose $R1
FunctionEnd

Function ImagePageCreate
  !insertmacro MUI_HEADER_TEXT "Image file and start" "The server image comes as a file from the release."
  nsDialogs::Create 1018
  Pop $R0
  ${If} $R0 == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 36u "The server's Docker image is a file on the release (orca-server-image-<version>.tar.gz). No registry sign-in is needed: download the file by hand and choose it here. The setup loads it with $\"docker load$\". For an upgrade choose the file of the new version."
  Pop $R0
  ${NSD_CreateLabel} 0 40u 100% 10u "Image file (.tar.gz or .tar):"
  Pop $R0
  ${NSD_CreateFileRequest} 0 51u 75% 12u "$ImageFile"
  Pop $ImageCtl
  ${NSD_CreateBrowseButton} 77% 50u 23% 14u "Browse ..."
  Pop $R0
  ${NSD_OnClick} $R0 ImageBrowse
  ${NSD_CreateCheckbox} 0 76u 100% 12u "Start the server after the installation"
  Pop $StartCtl
  ${If} $StartAfter == 1
    ${NSD_Check} $StartCtl
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function ImageBrowse
  ${NSD_GetText} $ImageCtl $R1
  nsDialogs::SelectFileDialog open "$R1" "Docker image (*.tar.gz;*.tar)|*.tar.gz;*.tar|All files (*.*)|*.*"
  Pop $R0
  ${If} $R0 != ""
    ${NSD_SetText} $ImageCtl $R0
  ${EndIf}
FunctionEnd

Function ImagePageLeave
  ${NSD_GetText} $ImageCtl $ImageFile
  ${NSD_GetState} $StartCtl $StartAfter
  Call ValidateImage
FunctionEnd

; Checks $ImageFile: empty is allowed only if the server is not started (then an already loaded image
; stays usable); otherwise the file must exist and end in .tar or .tar.gz, without quotation marks in the path.
Function ValidateImage
  ${If} $ImageFile == ""
    ${If} $StartAfter == 1
      MessageBox MB_OK|MB_ICONEXCLAMATION "Please choose the server's image file (orca-server-image-<version>.tar.gz from the release). Without an image the server cannot be started; alternatively clear $\"Start the server after the installation$\" and load the image later with orca-server.ps1 load <path>." /SD IDOK
      Abort
    ${EndIf}
    Return
  ${EndIf}
  ${IfNot} ${FileExists} "$ImageFile"
    MessageBox MB_OK|MB_ICONEXCLAMATION "The image file was not found:$\r$\n$ImageFile" /SD IDOK
    Abort
  ${EndIf}
  StrCpy $R2 $ImageFile "" -7
  StrCpy $R3 $ImageFile "" -4
  ${If} $R2 != ".tar.gz"
  ${AndIf} $R3 != ".tar"
    MessageBox MB_OK|MB_ICONEXCLAMATION "The file must end in .tar.gz or .tar (Docker image from the release)." /SD IDOK
    Abort
  ${EndIf}
  ; Quotation marks in the path would break the command line for PowerShell (Windows paths never contain them).
  Push $ImageFile
  Call ContainsQuote
  Pop $R0
  ${If} $R0 == 1
    MessageBox MB_OK|MB_ICONEXCLAMATION "The path contains a quotation mark." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

; Does the text contain a quotation mark? Call: Push <text> / Call ContainsQuote / Pop $0 (1 or 0)
Function ContainsQuote
  Exch $R0 ; text
  Push $R1
  Push $R2
  Push $R3
  StrLen $R1 $R0
  StrCpy $R2 0
  loop:
    ${If} $R2 >= $R1
      StrCpy $R0 0
      Goto done
    ${EndIf}
    StrCpy $R3 $R0 1 $R2
    ${If} $R3 == '"'
      StrCpy $R0 1
      Goto done
    ${EndIf}
    IntOp $R2 $R2 + 1
    Goto loop
  done:
  Pop $R3
  Pop $R2
  Pop $R1
  Exch $R0
FunctionEnd

; ------------------------------------------------------------------ Docker

; Exit code of "orca-server.ps1 check" (0 ready, 10 no engine, 11 Compose missing, 12 daemon does not answer,
; 13 Rancher Desktop in containerd mode or engine without a Docker CLI) in $R0, the output (engine, context, error
; from "docker info") in $DockerOut.
Function DockerState
  Push "check"
  Call RunScriptCapture
  Pop $R0
  Pop $R1
  ${TrimNewLines} "$R1" $R1
  StrCpy $DockerOut "$R1" 450
FunctionEnd

; Hints for fixing it, matching the engine ($EngineName), in $R2. Each text stays short (NSIS strings: 1024 characters).
Function DockerHints
  ${If} $EngineName == "Rancher Desktop"
    StrCpy $R2 "Rancher Desktop: choose Preferences > Container Engine > dockerd (moby) and wait until Rancher Desktop is ready. User without rights on the pipe: do not start Rancher Desktop as administrator."
  ${ElseIf} $EngineName == "Docker Desktop"
    StrCpy $R2 "Docker Desktop: accept the license, wait until $\"Engine running$\" appears; otherwise run $\"wsl --update$\" or restart. No rights: add the user to the docker-users group and sign in again."
  ${Else}
    StrCpy $R2 "Rancher Desktop: choose the container engine dockerd (moby) and wait until it is ready. Docker Desktop: accept the license, wait for $\"Engine running$\", $\"wsl --update$\" or restart. No rights: docker-users group."
  ${EndIf}
FunctionEnd

; Waits up to 5 minutes until "check" returns 0. Result in $R0 (0 ready, otherwise the exit code of the last "check").
Function WaitForDocker
  StrCpy $R9 0
  waitLoop:
    IntOp $R9 $R9 + 1
    DetailPrint "Waiting for $EngineName ($R9/60) ..."
    Sleep 5000
    Call DockerState
    ${If} $R0 == 0
      Return
    ${EndIf}
    ${If} $R0 == 13
      Return
    ${EndIf}
    ${If} $R9 < 60
      Goto waitLoop
    ${EndIf}
FunctionEnd

Function EnsureDocker
  StrCpy $EngineName "Docker engine"
  checkAgain:
  DetailPrint "Checking the Docker engine ..."
  Call DockerState
  ${If} $R0 == 0
    DetailPrint "Docker is ready."
    DetailPrint "$DockerOut"
    Return
  ${EndIf}
  DetailPrint "$DockerOut"
  ${If} $R0 == 11
    StrCpy $R3 "Compose v2 ($\"docker compose$\") is missing.$\r$\n$\r$\n$DockerOut$\r$\n$\r$\nPlease update the engine (Docker Desktop or Rancher Desktop) and run the setup again."
    Push $R3
    Call ShowError
    Abort
  ${EndIf}
  ${If} $R0 == 13
    StrCpy $R3 "The engine cannot be used as Docker."
    Goto failDialog
  ${EndIf}
  ${If} $R0 == 10
    ; Offer Docker Desktop only if neither Rancher Desktop nor Podman was found (otherwise it would be 13).
    DetailPrint "No Docker-compatible engine found."
    MessageBox MB_YESNOCANCEL|MB_ICONQUESTION "No Docker-compatible engine was found (Docker Desktop, Rancher Desktop with dockerd).$\r$\n$\r$\nYes: install Docker Desktop now with winget$\r$\nNo: open the download page (alternatively Rancher Desktop with container engine dockerd)$\r$\nCancel: exit the setup" /SD IDYES IDYES installDocker IDNO openPage
    Abort
    openPage:
      ExecShell "open" "${DOCKER_URL}"
      Push "Install and start Docker Desktop or Rancher Desktop (container engine: dockerd), then run this setup again."
      Call ShowError
      Abort
    installDocker:
      StrCpy $EngineName "Docker Desktop"
      DetailPrint "winget install -e --id Docker.DockerDesktop"
      nsExec::ExecToLog '"$SYSDIR\cmd.exe" /C winget install -e --id Docker.DockerDesktop --accept-package-agreements --accept-source-agreements'
      Pop $R0
      ${If} $R0 != 0
        ExecShell "open" "${DOCKER_URL}"
        Push "The installation with winget failed (exit code $R0; is winget available?). Install Docker Desktop by hand (download page opened), start it and run the setup again."
        Call ShowError
        Abort
      ${EndIf}
  ${EndIf}
  ; Engine installed, daemon does not answer: start the engine (Rancher Desktop preferred, Docker Desktop only if
  ; Rancher is missing) and wait.
  Push "engine-start"
  Call RunScriptCapture
  Pop $R0
  Pop $R1
  ${TrimNewLines} "$R1" $R1
  ${If} $R1 != ""
    StrCpy $EngineName "$R1"
  ${EndIf}
  DetailPrint "Starting $EngineName ..."
  Call WaitForDocker
  ${If} $R0 == 0
    DetailPrint "Docker is ready ($EngineName)."
    Return
  ${EndIf}
  ${If} $R0 == 13
    StrCpy $R3 "The engine cannot be used as Docker."
  ${Else}
    StrCpy $R3 "$EngineName still does not answer after 5 minutes."
  ${EndIf}
  failDialog:
  Call DockerHints
  DetailPrint "ERROR: $R3 $DockerOut"
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$R3$\r$\n$\r$\n$DockerOut$\r$\n$\r$\n$R2$\r$\n$\r$\nRetry: check again. Cancel: exit the setup." /SD IDCANCEL IDRETRY checkAgain
  DetailPrint "Aborted: no usable Docker engine."
  Abort "No usable Docker engine."
FunctionEnd

; ------------------------------------------------------------------ Installation

Section "Orca Server" SecMain
  SetShellVarContext all
  ${DisableX64FSRedirection}
  SetRegView 64
  StrCpy $PsExe "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  StrCpy $DataDir "$APPDATA\${APP_NAME}"
  StrCpy $Script "$DataDir\orca-server.ps1"

  ${IfNot} ${FileExists} "$PsExe"
    Push "Windows PowerShell was not found."
    Call ShowError
    Abort
  ${EndIf}

  ; 1. Files. First, because "orca-server.ps1 check" already needs the script. An existing .env is not part of it.
  DetailPrint "Copying files to $DataDir ..."
  CreateDirectory "$DataDir"
  SetOutPath "$DataDir"
  File "${BUNDLE_DIR}\docker-compose.yml"
  File "${BUNDLE_DIR}\Caddyfile"
  File "${BUNDLE_DIR}\.env.example"
  File "${BUNDLE_DIR}\orca-server.ps1"
  File "${BUNDLE_DIR}\orca-host.ps1"
  File "${BUNDLE_DIR}\VERSION"
  File "${BUNDLE_DIR}\README.md"

  SetOutPath "$INSTDIR"
  File "/oname=icon.ico" "${ICON_FILE}"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UNINST_KEY}" "Publisher" "hello-orca"
  WriteRegStr HKLM "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\icon.ico"
  WriteRegStr HKLM "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINST_KEY}" "NoRepair" 1

  ; 2. Docker
  Call EnsureDocker

  ; 3. Set up (and start). "install -ImageFile" first loads the image file (docker load) and sets ORCA_VERSION
  ; to the version of the image; with an existing .env, configuration and data are kept (upgrade).
  DetailPrint "Setting up the hello-orca server ..."
  StrCpy $R5 "install -Url $Url -Tls $Tls -HttpPort $HttpPort -HttpsPort $HttpsPort"
  ${If} $ImageFile != ""
    StrCpy $R5 '$R5 -ImageFile "$ImageFile"'
  ${EndIf}
  ${If} $StartAfter == 1
    StrCpy $R5 "$R5 -Start"
  ${EndIf}
  Push $R5
  Call RunScriptLog
  Pop $R0
  ${If} $R0 != 0
    ${IfNot} ${FileExists} "$DataDir\.env"
      Push "The setup failed (exit code $R0), the configuration could not be created. Is the image file completely downloaded? See the log for details."
      Call ShowError
      Abort
    ${EndIf}
    ; .env exists, but loading or starting failed (e.g. faulty image file, port in use).
    Push "The image could not be loaded or the server could not be started (exit code $R0). Possible causes: incomplete or wrong image file (needed: orca-server-image-<version>.tar.gz), port in use or Docker not ready. See the log for details. The installation stays in place; after fixing it, load the image with $\"orca-server.ps1 load <path>$\" and run $\"Start server$\" from the Start menu."
    Call ShowError
  ${EndIf}

  ; 4. Read the address for the shortcuts from .env.
  StrCpy $OrcaUrl "http://localhost"
  Push "url"
  Call RunScriptCapture
  Pop $R0
  Pop $R1
  ${If} $R0 == 0
    ${TrimNewLines} "$R1" $R1
    ${If} $R1 != ""
      StrCpy $OrcaUrl "$R1"
    ${EndIf}
  ${EndIf}
  DetailPrint "Address: $OrcaUrl"

  ; 4b. Show the setup code of the initial setup (log and message); empty with an older .env without a code.
  Push "setup-code"
  Call RunScriptCapture
  Pop $R0
  Pop $R1
  ${If} $R0 == 0
    ${TrimNewLines} "$R1" $R1
    ${If} $R1 != ""
      DetailPrint "Setup code for the initial setup in the browser: $R1"
      MessageBox MB_OK|MB_ICONINFORMATION "Setup code for the initial setup in the browser:$\r$\n$\r$\n$R1$\r$\n$\r$\nThe code is required in the setup form. It is also stored in %ProgramData%\Orca Server\.env (ORCA_SETUP_TOKEN); $\"orca-server.ps1 setup-code$\" shows it again." /SD IDOK
    ${EndIf}
  ${EndIf}

  ; 5. Start menu
  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  ; Shortcuts of older (German) versions are removed so that an upgrade leaves no duplicates.
  Delete "$SMPROGRAMS\${APP_NAME}\hello-orca öffnen.url"
  Delete "$SMPROGRAMS\${APP_NAME}\Server-Status.url"
  Delete "$SMPROGRAMS\${APP_NAME}\Server starten.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\Server stoppen.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\Logs anzeigen.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\Deinstallieren.lnk"
  WriteINIStr "$SMPROGRAMS\${APP_NAME}\Open hello-orca.url" "InternetShortcut" "URL" "$OrcaUrl"
  WriteINIStr "$SMPROGRAMS\${APP_NAME}\Server status.url" "InternetShortcut" "URL" "$OrcaUrl/admin"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Start server.lnk" "$PsExe" '-NoProfile -ExecutionPolicy Bypass -NoExit -File "$Script" start' "$INSTDIR\icon.ico"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Stop server.lnk" "$PsExe" '-NoProfile -ExecutionPolicy Bypass -NoExit -File "$Script" stop' "$INSTDIR\icon.ico"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Show logs.lnk" "$PsExe" '-NoProfile -ExecutionPolicy Bypass -NoExit -File "$Script" logs' "$INSTDIR\icon.ico"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Uninstall.lnk" "$INSTDIR\Uninstall.exe"

  SectionGetSize ${SecMain} $R0
  WriteRegDWORD HKLM "${UNINST_KEY}" "EstimatedSize" $R0
  ${EnableX64FSRedirection}
SectionEnd

; ------------------------------------------------------------------ Uninstallation

Function un.onInit
  SetShellVarContext all
  SetRegView 64
FunctionEnd

Section "Uninstall"
  SetShellVarContext all
  ${DisableX64FSRedirection}
  SetRegView 64
  StrCpy $PsExe "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  StrCpy $DataDir "$APPDATA\${APP_NAME}"
  StrCpy $Script "$DataDir\orca-server.ps1"
  StrCpy $R8 0 ; 1 = delete the data

  ${If} ${FileExists} "$DataDir\.env"
    MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "Should the data be deleted as well (database, files, certificates)?$\r$\n$\r$\nThis cannot be undone. With $\"No$\" the data and the configuration (.env) are kept; a new installation takes them over." /SD IDNO IDNO keepData
    StrCpy $R8 1
    keepData:
    DetailPrint "Removing containers ..."
    ${If} ${FileExists} "$Script"
      ${If} $R8 == 1
        nsExec::ExecToLog '"$PsExe" -NoProfile -ExecutionPolicy Bypass -File "$Script" uninstall -Purge -Yes'
      ${Else}
        nsExec::ExecToLog '"$PsExe" -NoProfile -ExecutionPolicy Bypass -File "$Script" uninstall'
      ${EndIf}
      Pop $R0
      ${If} $R0 != 0
        MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "The containers could not be removed (is the Docker engine running?).$\r$\n$\r$\nRemove the files anyway? The containers and data then remain in Docker." /SD IDNO IDYES forceRemove
        DetailPrint "ERROR: containers not removed. Start the Docker engine and repeat the uninstallation."
        Abort "The containers could not be removed. Start the Docker engine and try again."
        forceRemove:
      ${EndIf}
    ${EndIf}
  ${EndIf}

  DetailPrint "Removing files and shortcuts ..."
  Delete "$SMPROGRAMS\${APP_NAME}\Open hello-orca.url"
  Delete "$SMPROGRAMS\${APP_NAME}\Server status.url"
  Delete "$SMPROGRAMS\${APP_NAME}\Start server.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\Stop server.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\Show logs.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\Uninstall.lnk"
  ; Shortcuts of older (German) versions
  Delete "$SMPROGRAMS\${APP_NAME}\hello-orca öffnen.url"
  Delete "$SMPROGRAMS\${APP_NAME}\Server-Status.url"
  Delete "$SMPROGRAMS\${APP_NAME}\Server starten.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\Server stoppen.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\Logs anzeigen.lnk"
  Delete "$SMPROGRAMS\${APP_NAME}\Deinstallieren.lnk"
  RMDir "$SMPROGRAMS\${APP_NAME}"

  ${If} $R8 == 1
    RMDir /r "$DataDir"
  ${Else}
    Delete "$DataDir\docker-compose.yml"
    Delete "$DataDir\Caddyfile"
    Delete "$DataDir\.env.example"
    Delete "$DataDir\orca-server.ps1"
    Delete "$DataDir\orca-host.ps1"
    Delete "$DataDir\VERSION"
    Delete "$DataDir\README.md"
    RMDir "$DataDir" ; only if empty: .env stays
  ${EndIf}

  Delete "$INSTDIR\icon.ico"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKLM "${UNINST_KEY}"
  ${EnableX64FSRedirection}
SectionEnd
