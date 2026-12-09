; Orca-Server-Setup: NSIS-Installer für den hello-orca-Server unter Windows (Docker Desktop, Rancher Desktop mit dockerd oder andere Docker-Engine).
;
; Bauen (Linux oder Windows, NSIS 3):
;   makensis -WX -DVERSION=1.2.3 -DBUNDLE_DIR=<bundle-ordner> [-DOUT_FILE=Orca-Server-Setup-1.2.3.exe] orca-server.nsi
; BUNDLE_DIR ist das zusammengestellte Server-Bundle (docker-compose.yml, Caddyfile, .env.example, orca-server.ps1,
; orca-host.ps1, VERSION, README.md). Die Datei muss UTF-8 mit BOM sein (Umlaute).
;
; Ablauf: Dateien nach %ProgramData%\Orca Server -> Docker prüfen (bei Bedarf mit winget installieren und auf den
; Daemon warten) -> orca-server.ps1 install -ImageFile <pfad> -Start (lädt das Image mit docker load, richtet ein,
; startet) -> Startmenü. Die Logik steckt in orca-server.ps1, hier ist nur Oberfläche.
;
; Kein Registry-Login: Die Image-Datei orca-server-image-<version>.tar.gz aus dem Release wird im Setup per
; Dateiauswahl angegeben (vorbelegt, wenn sie neben Setup.exe liegt; $EXEDIR).
; Upgrade: neueres Setup ausführen und die neue Image-Datei wählen; .env und Daten bleiben erhalten.
;
; Ordner: $PROGRAMFILES64\Orca Server (Uninstaller, Icon) und %ProgramData%\Orca Server (Bundle und .env).
; Stille Installation (/S): /IMAGE=<pfad> /URL= /TLS=off|internal|auto /HTTPPORT= /HTTPSPORT= /NOSTART
; (ohne /IMAGE wird orca-server-image-*.tar.gz neben Setup.exe gesucht).

Unicode true
!ifndef VERSION
  !error "VERSION fehlt (makensis -DVERSION=1.2.3)"
!endif
!ifndef BUNDLE_DIR
  !error "BUNDLE_DIR fehlt (makensis -DBUNDLE_DIR=<bundle-ordner>)"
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
BrandingText "hello-orca Server ${VERSION}"

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1031 "ProductName" "${APP_NAME}"
VIAddVersionKey /LANG=1031 "CompanyName" "hello-orca"
VIAddVersionKey /LANG=1031 "FileDescription" "hello-orca-Server Setup"
VIAddVersionKey /LANG=1031 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1031 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1031 "LegalCopyright" "hello-orca"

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
!define MUI_WELCOMEPAGE_TITLE "hello-orca Server ${VERSION} einrichten"
!define MUI_WELCOMEPAGE_TEXT "Dieser Assistent richtet den hello-orca-Server (Server, PostgreSQL und Caddy) mit einer Docker-Engine ein (Docker Desktop oder Rancher Desktop mit dockerd).$\r$\n$\r$\nEr prüft Docker, fragt Adresse und die Image-Datei des Servers ab (orca-server-image-<version>.tar.gz aus dem Release, kein Registry-Login nötig), legt die Dateien an und startet den Server.$\r$\n$\r$\nBei einer bestehenden Installation bleiben Konfiguration (.env) und Daten erhalten; für ein Upgrade die neue Image-Datei wählen.$\r$\n$\r$\nWindows SmartScreen kann vor dem unsignierten Setup warnen: Weitere Informationen, dann Trotzdem ausführen."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "hello-orca im Browser öffnen"
!define MUI_FINISHPAGE_RUN_FUNCTION OpenOrca
!define MUI_FINISHPAGE_TEXT "Die Dateien liegen in %ProgramData%\Orca Server. Die Container starten mit der Docker-Engine neu (restart: unless-stopped); die Engine (Docker Desktop bzw. Rancher Desktop) sollte dazu bei der Anmeldung automatisch starten.$\r$\n$\r$\nStartmenü: Orca Server."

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

!insertmacro MUI_LANGUAGE "German"

; ------------------------------------------------------------------ Hilfsfunktionen

; Prüft, ob der Text nur Zeichen der Erlaubt-Liste enthält (und nicht leer ist). Ergebnis auf dem Stack: 1 oder 0.
; Aufruf: Push <erlaubt> / Push <text> / Call IsSafe / Pop $0
Function IsSafe
  Exch $R0 ; Text
  Exch
  Exch $R1 ; erlaubte Zeichen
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

; Führt orca-server.ps1 mit den Argumenten vom Stack aus, Ausgabe im Protokoll. Exit-Code auf dem Stack.
Function RunScriptLog
  Exch $R0
  nsExec::ExecToLog '"$PsExe" -NoProfile -ExecutionPolicy Bypass -File "$Script" $R0'
  Pop $R0
  Exch $R0
FunctionEnd

; Wie RunScriptLog, aber die Ausgabe landet auf dem Stack (Exit-Code oben, darunter die Ausgabe).
Function RunScriptCapture
  Exch $R0
  nsExec::ExecToStack '"$PsExe" -NoProfile -ExecutionPolicy Bypass -File "$Script" $R0'
  Pop $R0 ; Exit-Code
  Exch    ; Stack: gesicherter $R0, Ausgabe
  Exch $R0
FunctionEnd

Function OpenOrca
  ExecShell "open" "$OrcaUrl"
FunctionEnd

Function ShowError
  Exch $R0
  DetailPrint "FEHLER: $R0"
  MessageBox MB_OK|MB_ICONSTOP "$R0" /SD IDOK
  Pop $R0
FunctionEnd

; ------------------------------------------------------------------ Initialisierung

Function .onInit
  SetShellVarContext all
  ${If} ${RunningX64}
    SetRegView 64
  ${Else}
    MessageBox MB_OK|MB_ICONSTOP "hello-orca Server braucht ein 64-Bit-Windows (Docker-Engines laufen nur dort)." /SD IDOK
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
  ; Kommandozeile (vor allem für /S)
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
  ; Ohne /IMAGE: Image-Datei neben Setup.exe suchen (die höchste Version, falls mehrere).
  ${If} $ImageFile == ""
    Call FindImageNextToSetup
  ${EndIf}
  ; Stille Installation: dieselben Prüfungen wie die Seiten.
  ${If} ${Silent}
    Call ValidateConfig
    Call ValidateImage
  ${EndIf}
FunctionEnd

; ------------------------------------------------------------------ Seite: Konfiguration

Function ConfigPageCreate
  ${If} $Existing == 1
    Abort ; Upgrade: bestehende .env bleibt, keine Fragen
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "Konfiguration" "Adresse, TLS und Ports des Servers."
  nsDialogs::Create 1018
  Pop $R0
  ${If} $R0 == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 10u "Öffentliche Adresse (nur Hostname, ohne https://; lokal: localhost):"
  Pop $R0
  ${NSD_CreateText} 0 11u 100% 12u "$Url"
  Pop $UrlCtl
  ${NSD_CreateLabel} 0 29u 100% 10u "TLS-Modus:"
  Pop $R0
  ${NSD_CreateDropList} 0 40u 100% 60u ""
  Pop $TlsCtl
  ${NSD_CB_AddString} $TlsCtl "off: nur HTTP (lokal oder hinter einem Reverse-Proxy)"
  ${NSD_CB_AddString} $TlsCtl "internal: selbstsigniertes Zertifikat (Caddy-eigene CA)"
  ${NSD_CB_AddString} $TlsCtl "auto: Let's Encrypt (öffentlicher Hostname, Port 80 und 443 nötig)"
  ${If} $Tls == "internal"
    SendMessage $TlsCtl ${CB_SETCURSEL} 1 0
  ${ElseIf} $Tls == "auto"
    SendMessage $TlsCtl ${CB_SETCURSEL} 2 0
  ${Else}
    SendMessage $TlsCtl ${CB_SETCURSEL} 0 0
  ${EndIf}
  ${NSD_CreateLabel} 0 62u 48% 10u "HTTP-Port:"
  Pop $R0
  ${NSD_CreateNumber} 0 73u 48% 12u "$HttpPort"
  Pop $HttpCtl
  ${NSD_CreateLabel} 52% 62u 48% 10u "HTTPS-Port:"
  Pop $R0
  ${NSD_CreateNumber} 52% 73u 48% 12u "$HttpsPort"
  Pop $HttpsCtl
  ${NSD_CreateLabel} 0 92u 100% 30u "Bei einem anderen HTTP-Port lautet die Adresse http://<hostname>:<port>. Let's Encrypt (auto) braucht die Ports 80 und 443. Die Einstellungen stehen später in .env und lassen sich dort ändern."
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

; Prüft $Url, $HttpPort, $HttpsPort und $Tls. Bei einem Fehler Meldung und Abort (die Seite bleibt, bzw. das stille Setup endet).
Function ValidateConfig
  ${If} $Existing == 1
    Return
  ${EndIf}
  Push "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-"
  Push $Url
  Call IsSafe
  Pop $R0
  ${If} $R0 != 1
    MessageBox MB_OK|MB_ICONEXCLAMATION "Die Adresse darf nur Buchstaben, Ziffern, Punkt und Bindestrich enthalten (kein https://, kein Pfad) und nicht leer sein." /SD IDOK
    Abort
  ${EndIf}
  ${If} $HttpPort == ""
  ${OrIf} $HttpPort < 1
  ${OrIf} $HttpPort > 65535
    MessageBox MB_OK|MB_ICONEXCLAMATION "Der HTTP-Port muss zwischen 1 und 65535 liegen." /SD IDOK
    Abort
  ${EndIf}
  ${If} $HttpsPort == ""
  ${OrIf} $HttpsPort < 1
  ${OrIf} $HttpsPort > 65535
    MessageBox MB_OK|MB_ICONEXCLAMATION "Der HTTPS-Port muss zwischen 1 und 65535 liegen." /SD IDOK
    Abort
  ${EndIf}
  ${If} $Tls != "off"
  ${AndIf} $Tls != "internal"
  ${AndIf} $Tls != "auto"
    MessageBox MB_OK|MB_ICONEXCLAMATION "Ungültiger TLS-Modus «$Tls» (off, internal oder auto)." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

; ------------------------------------------------------------------ Seite: Image-Datei und Start

; Sucht $EXEDIR\orca-server-image-*.tar.gz und setzt $ImageFile auf den letzten Treffer (leer, wenn keiner).
Function FindImageNextToSetup
  FindFirst $R1 $R2 "$EXEDIR\orca-server-image-*.tar.gz"
  ${DoWhile} $R2 != ""
    StrCpy $ImageFile "$EXEDIR\$R2"
    FindNext $R1 $R2
  ${Loop}
  FindClose $R1
FunctionEnd

Function ImagePageCreate
  !insertmacro MUI_HEADER_TEXT "Image-Datei und Start" "Das Server-Image kommt als Datei aus dem Release."
  nsDialogs::Create 1018
  Pop $R0
  ${If} $R0 == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 36u "Das Docker-Image des Servers liegt als Datei am Release (orca-server-image-<version>.tar.gz). Eine Anmeldung bei einer Registry ist nicht nötig: Datei von Hand herunterladen und hier auswählen. Das Setup lädt sie mit «docker load». Bei einem Upgrade die Datei der neuen Version wählen."
  Pop $R0
  ${NSD_CreateLabel} 0 40u 100% 10u "Image-Datei (.tar.gz oder .tar):"
  Pop $R0
  ${NSD_CreateFileRequest} 0 51u 75% 12u "$ImageFile"
  Pop $ImageCtl
  ${NSD_CreateBrowseButton} 77% 50u 23% 14u "Durchsuchen ..."
  Pop $R0
  ${NSD_OnClick} $R0 ImageBrowse
  ${NSD_CreateCheckbox} 0 76u 100% 12u "Server nach der Installation starten"
  Pop $StartCtl
  ${If} $StartAfter == 1
    ${NSD_Check} $StartCtl
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function ImageBrowse
  ${NSD_GetText} $ImageCtl $R1
  nsDialogs::SelectFileDialog open "$R1" "Docker-Image (*.tar.gz;*.tar)|*.tar.gz;*.tar|Alle Dateien (*.*)|*.*"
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

; Prüft $ImageFile: leer ist nur erlaubt, wenn der Server nicht gestartet wird (dann bleibt ein schon geladenes Image
; nutzbar); sonst muss die Datei existieren und auf .tar oder .tar.gz enden, ohne Anführungszeichen im Pfad.
Function ValidateImage
  ${If} $ImageFile == ""
    ${If} $StartAfter == 1
      MessageBox MB_OK|MB_ICONEXCLAMATION "Bitte die Image-Datei des Servers wählen (orca-server-image-<version>.tar.gz aus dem Release). Ohne Image lässt sich der Server nicht starten; alternativ «Server nach der Installation starten» abwählen und das Image später mit orca-server.ps1 load <pfad> laden." /SD IDOK
      Abort
    ${EndIf}
    Return
  ${EndIf}
  ${IfNot} ${FileExists} "$ImageFile"
    MessageBox MB_OK|MB_ICONEXCLAMATION "Die Image-Datei wurde nicht gefunden:$\r$\n$ImageFile" /SD IDOK
    Abort
  ${EndIf}
  StrCpy $R2 $ImageFile "" -7
  StrCpy $R3 $ImageFile "" -4
  ${If} $R2 != ".tar.gz"
  ${AndIf} $R3 != ".tar"
    MessageBox MB_OK|MB_ICONEXCLAMATION "Die Datei muss auf .tar.gz oder .tar enden (Docker-Image aus dem Release)." /SD IDOK
    Abort
  ${EndIf}
  ; Anführungszeichen im Pfad würden die Kommandozeile für PowerShell aufbrechen (Windows-Pfade enthalten sie nie).
  Push $ImageFile
  Call ContainsQuote
  Pop $R0
  ${If} $R0 == 1
    MessageBox MB_OK|MB_ICONEXCLAMATION "Der Pfad enthält ein Anführungszeichen." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

; Enthält der Text ein Anführungszeichen? Aufruf: Push <text> / Call ContainsQuote / Pop $0 (1 oder 0)
Function ContainsQuote
  Exch $R0 ; Text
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

; Exit-Code von «orca-server.ps1 check» (0 bereit, 10 keine Engine, 11 Compose fehlt, 12 Daemon antwortet nicht,
; 13 Rancher Desktop im containerd-Modus bzw. Engine ohne Docker-CLI) in $R0, die Ausgabe (Engine, Kontext, Fehler
; von «docker info») in $DockerOut.
Function DockerState
  Push "check"
  Call RunScriptCapture
  Pop $R0
  Pop $R1
  ${TrimNewLines} "$R1" $R1
  StrCpy $DockerOut "$R1" 450
FunctionEnd

; Hinweise zum Beheben, passend zur Engine ($EngineName), in $R2. Jeder Text bleibt kurz (NSIS-Strings: 1024 Zeichen).
Function DockerHints
  ${If} $EngineName == "Rancher Desktop"
    StrCpy $R2 "Rancher Desktop: Preferences > Container Engine > dockerd (moby) wählen und warten, bis Rancher Desktop bereit ist. Benutzer ohne Rechte auf die Pipe: Rancher Desktop nicht als Administrator starten."
  ${ElseIf} $EngineName == "Docker Desktop"
    StrCpy $R2 "Docker Desktop: Lizenz akzeptieren, warten bis «Engine running» erscheint; sonst «wsl --update» ausführen oder neu starten. Keine Rechte: Benutzer in die Gruppe docker-users aufnehmen und neu anmelden."
  ${Else}
    StrCpy $R2 "Rancher Desktop: Container Engine dockerd (moby) wählen und bis zur Bereitschaft warten. Docker Desktop: Lizenz akzeptieren, «Engine running» abwarten, «wsl --update» oder Neustart. Keine Rechte: Gruppe docker-users."
  ${EndIf}
FunctionEnd

; Wartet bis zu 5 Minuten, bis «check» 0 liefert. Ergebnis in $R0 (0 bereit, sonst Exit-Code des letzten «check»).
Function WaitForDocker
  StrCpy $R9 0
  waitLoop:
    IntOp $R9 $R9 + 1
    DetailPrint "Warte auf $EngineName ($R9/60) ..."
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
  StrCpy $EngineName "Docker-Engine"
  checkAgain:
  DetailPrint "Docker-Engine prüfen ..."
  Call DockerState
  ${If} $R0 == 0
    DetailPrint "Docker ist bereit."
    DetailPrint "$DockerOut"
    Return
  ${EndIf}
  DetailPrint "$DockerOut"
  ${If} $R0 == 11
    StrCpy $R3 "Compose v2 («docker compose») fehlt.$\r$\n$\r$\n$DockerOut$\r$\n$\r$\nBitte die Engine (Docker Desktop bzw. Rancher Desktop) aktualisieren und das Setup erneut ausführen."
    Push $R3
    Call ShowError
    Abort
  ${EndIf}
  ${If} $R0 == 13
    StrCpy $R3 "Die Engine ist nicht als Docker nutzbar."
    Goto failDialog
  ${EndIf}
  ${If} $R0 == 10
    ; Docker Desktop nur anbieten, wenn weder Rancher Desktop noch Podman gefunden wurden (sonst wäre es 13).
    DetailPrint "Keine Docker-kompatible Engine gefunden."
    MessageBox MB_YESNOCANCEL|MB_ICONQUESTION "Es wurde keine Docker-kompatible Engine gefunden (Docker Desktop, Rancher Desktop mit dockerd).$\r$\n$\r$\nJa: Docker Desktop jetzt mit winget installieren$\r$\nNein: Download-Seite öffnen (alternativ Rancher Desktop mit Container Engine dockerd)$\r$\nAbbrechen: Setup beenden" /SD IDYES IDYES installDocker IDNO openPage
    Abort
    openPage:
      ExecShell "open" "${DOCKER_URL}"
      Push "Docker Desktop oder Rancher Desktop (Container Engine: dockerd) installieren und starten, danach dieses Setup erneut ausführen."
      Call ShowError
      Abort
    installDocker:
      StrCpy $EngineName "Docker Desktop"
      DetailPrint "winget install -e --id Docker.DockerDesktop"
      nsExec::ExecToLog '"$SYSDIR\cmd.exe" /C winget install -e --id Docker.DockerDesktop --accept-package-agreements --accept-source-agreements'
      Pop $R0
      ${If} $R0 != 0
        ExecShell "open" "${DOCKER_URL}"
        Push "Die Installation mit winget ist fehlgeschlagen (Exit-Code $R0; winget vorhanden?). Docker Desktop von Hand installieren (Download-Seite geöffnet), starten und das Setup erneut ausführen."
        Call ShowError
        Abort
      ${EndIf}
  ${EndIf}
  ; Engine installiert, Daemon antwortet nicht: Engine starten (Rancher Desktop bevorzugt, Docker Desktop nur wenn
  ; Rancher fehlt) und warten.
  Push "engine-start"
  Call RunScriptCapture
  Pop $R0
  Pop $R1
  ${TrimNewLines} "$R1" $R1
  ${If} $R1 != ""
    StrCpy $EngineName "$R1"
  ${EndIf}
  DetailPrint "$EngineName wird gestartet ..."
  Call WaitForDocker
  ${If} $R0 == 0
    DetailPrint "Docker ist bereit ($EngineName)."
    Return
  ${EndIf}
  ${If} $R0 == 13
    StrCpy $R3 "Die Engine ist nicht als Docker nutzbar."
  ${Else}
    StrCpy $R3 "$EngineName antwortet nach 5 Minuten noch nicht."
  ${EndIf}
  failDialog:
  Call DockerHints
  DetailPrint "FEHLER: $R3 $DockerOut"
  MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$R3$\r$\n$\r$\n$DockerOut$\r$\n$\r$\n$R2$\r$\n$\r$\nWiederholen: erneut prüfen. Abbrechen: Setup beenden." /SD IDCANCEL IDRETRY checkAgain
  DetailPrint "Abgebrochen: keine nutzbare Docker-Engine."
  Abort "Keine nutzbare Docker-Engine."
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
    Push "Windows PowerShell wurde nicht gefunden."
    Call ShowError
    Abort
  ${EndIf}

  ; 1. Dateien. Zuerst, weil «orca-server.ps1 check» schon das Skript braucht. Eine bestehende .env gehört nicht dazu.
  DetailPrint "Dateien nach $DataDir kopieren ..."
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

  ; 3. Einrichten (und starten). «install -ImageFile» lädt zuerst die Image-Datei (docker load) und setzt ORCA_VERSION
  ; auf die Version des Images; bei einer bestehenden .env bleiben Konfiguration und Daten erhalten (Upgrade).
  DetailPrint "hello-orca-Server einrichten ..."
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
      Push "Die Einrichtung ist fehlgeschlagen (Exit-Code $R0), die Konfiguration konnte nicht angelegt werden. Ist die Image-Datei vollständig heruntergeladen? Details im Protokoll."
      Call ShowError
      Abort
    ${EndIf}
    ; .env besteht, aber Laden oder Starten ist gescheitert (z. B. fehlerhafte Image-Datei, Port belegt).
    Push "Das Image konnte nicht geladen oder der Server nicht gestartet werden (Exit-Code $R0). Mögliche Ursachen: unvollständige oder falsche Image-Datei (benötigt: orca-server-image-<version>.tar.gz), Port belegt oder Docker nicht bereit. Details im Protokoll. Die Installation bleibt bestehen; nach der Korrektur das Image mit «orca-server.ps1 load <pfad>» laden und «Server starten» im Startmenü ausführen."
    Call ShowError
  ${EndIf}

  ; 4. Adresse für die Verknüpfungen aus .env lesen.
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
  DetailPrint "Adresse: $OrcaUrl"

  ; 4b. Setup-Code der Ersteinrichtung anzeigen (Protokoll und Meldung); leer bei einer älteren .env ohne Code.
  Push "setup-code"
  Call RunScriptCapture
  Pop $R0
  Pop $R1
  ${If} $R0 == 0
    ${TrimNewLines} "$R1" $R1
    ${If} $R1 != ""
      DetailPrint "Setup-Code für die Ersteinrichtung im Browser: $R1"
      MessageBox MB_OK|MB_ICONINFORMATION "Setup-Code für die Ersteinrichtung im Browser:$\r$\n$\r$\n$R1$\r$\n$\r$\nDer Code wird im Setup-Formular verlangt. Er steht auch in %ProgramData%\Orca Server\.env (ORCA_SETUP_TOKEN); im Startmenü zeigt «orca-server.ps1 setup-code» ihn erneut an." /SD IDOK
    ${EndIf}
  ${EndIf}

  ; 5. Startmenü
  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  Delete "$SMPROGRAMS\${APP_NAME}\hello-orca öffnen.url" ; Verknüpfung älterer Versionen (vor der Umbenennung in hello-orca)
  WriteINIStr "$SMPROGRAMS\${APP_NAME}\hello-orca öffnen.url" "InternetShortcut" "URL" "$OrcaUrl"
  WriteINIStr "$SMPROGRAMS\${APP_NAME}\Server-Status.url" "InternetShortcut" "URL" "$OrcaUrl/admin"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Server starten.lnk" "$PsExe" '-NoProfile -ExecutionPolicy Bypass -NoExit -File "$Script" start' "$INSTDIR\icon.ico"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Server stoppen.lnk" "$PsExe" '-NoProfile -ExecutionPolicy Bypass -NoExit -File "$Script" stop' "$INSTDIR\icon.ico"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Logs anzeigen.lnk" "$PsExe" '-NoProfile -ExecutionPolicy Bypass -NoExit -File "$Script" logs' "$INSTDIR\icon.ico"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Deinstallieren.lnk" "$INSTDIR\Uninstall.exe"

  SectionGetSize ${SecMain} $R0
  WriteRegDWORD HKLM "${UNINST_KEY}" "EstimatedSize" $R0
  ${EnableX64FSRedirection}
SectionEnd

; ------------------------------------------------------------------ Deinstallation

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
  StrCpy $R8 0 ; 1 = Daten löschen

  ${If} ${FileExists} "$DataDir\.env"
    MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "Sollen auch die Daten gelöscht werden (Datenbank, Dateien, Zertifikate)?$\r$\n$\r$\nDas lässt sich nicht rückgängig machen. Bei «Nein» bleiben die Daten und die Konfiguration (.env) erhalten; eine neue Installation übernimmt sie." /SD IDNO IDNO keepData
    StrCpy $R8 1
    keepData:
    DetailPrint "Container entfernen ..."
    ${If} ${FileExists} "$Script"
      ${If} $R8 == 1
        nsExec::ExecToLog '"$PsExe" -NoProfile -ExecutionPolicy Bypass -File "$Script" uninstall -Purge -Yes'
      ${Else}
        nsExec::ExecToLog '"$PsExe" -NoProfile -ExecutionPolicy Bypass -File "$Script" uninstall'
      ${EndIf}
      Pop $R0
      ${If} $R0 != 0
        MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "Die Container konnten nicht entfernt werden (läuft die Docker-Engine?).$\r$\n$\r$\nDateien trotzdem entfernen? Container und Daten bleiben dann in Docker bestehen." /SD IDNO IDYES forceRemove
        DetailPrint "FEHLER: Container nicht entfernt. Docker-Engine starten und die Deinstallation wiederholen."
        Abort "Die Container konnten nicht entfernt werden. Docker-Engine starten und erneut versuchen."
        forceRemove:
      ${EndIf}
    ${EndIf}
  ${EndIf}

  DetailPrint "Dateien und Verknüpfungen entfernen ..."
  Delete "$SMPROGRAMS\${APP_NAME}\hello-orca öffnen.url"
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
    RMDir "$DataDir" ; nur wenn leer: .env bleibt
  ${EndIf}

  Delete "$INSTDIR\icon.ico"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKLM "${UNINST_KEY}"
  ${EnableX64FSRedirection}
SectionEnd
