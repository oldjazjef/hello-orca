#!/usr/bin/env bash
# hello-orca-Server-Installer für Linux (eine einzige Datei, das Bundle ist als Archiv eingebettet).
#
#   sudo bash orca-server-install.sh [Optionen]
#
#   --image-file <pfad>        Image-Datei orca-server-image-<version>.tar.gz aus dem Release (wird mit docker load
#                              geladen; ohne Angabe: Suche neben dem Installer und im aktuellen Ordner, sonst Abfrage)
#   --version <x.y.z>          erwartete Version des Images (Standard: Version der Image-Datei bzw. dieses Installers)
#   --url <hostname>           öffentlicher Hostname (Standard: localhost)
#   --tls off|internal|auto    TLS-Modus (Standard: off)
#   --http-port <n>            HTTP-Port von Caddy (Standard: 80)
#   --https-port <n>           HTTPS-Port von Caddy (Standard: 443)
#   --no-start                 nur einrichten, den Server nicht starten
#   --yes                      keine Rückfragen (Docker wird bei Bedarf installiert)
#   --uninstall [--purge]      Server entfernen; mit --purge auch die Daten (Datenbank, Dateien, Zertifikate)
#
# Kein Registry-Login nötig: Das Server-Image kommt als Datei aus dem Release.
# Ein erneuter Aufruf mit einer neueren Version (und deren Image-Datei) ist ein Upgrade: .env und Daten bleiben erhalten.
# Nur für Tests überschreibbar: ORCA_INSTALL_DIR, ORCA_BIN_DIR, ORCA_SYSTEMD_DIR, ORCA_SKIP_ROOT_CHECK=1.
set -euo pipefail

ORCA_INSTALLER_VERSION="@VERSION@"
install_dir="${ORCA_INSTALL_DIR:-/opt/orca-server}"
bin_dir="${ORCA_BIN_DIR:-/usr/local/bin}"
systemd_dir="${ORCA_SYSTEMD_DIR:-/etc/systemd/system}"
unit_name="orca-server.service"

version="" url="" tls="" http_port="" https_port="" image_file=""
start_dir="$PWD"
self_dir="$(cd "$(dirname "$(readlink -f "$0" 2> /dev/null || echo "$0")")" && pwd)"
start=1 yes=0 uninstall=0 purge=0

die() {
  echo "Fehler: $*" >&2
  exit 1
}

info() { echo "==> $*"; }

usage() {
  sed -n '2,/^# Nur für Tests/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'
}

interactive() { [ "$yes" -eq 0 ] && [ -t 0 ]; }

# Fragt nach einem Wert (Vorgabe in eckigen Klammern).
ask() {
  local prompt="$1" default="$2" answer
  read -r -p "$prompt [$default]: " answer
  echo "${answer:-$default}"
}

confirm() {
  local answer
  [ "$yes" -eq 1 ] && return 0
  [ -t 0 ] || return 1
  read -r -p "$1 [j/N]: " answer
  [[ "$answer" =~ ^([jJyY]|[jJ][aA]|[yY][eE][sS])$ ]]
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version) version="${2:?--version braucht eine Version}"; shift 2 ;;
    --url) url="${2:?--url braucht einen Hostnamen}"; shift 2 ;;
    --tls) tls="${2:?--tls braucht off, internal oder auto}"; shift 2 ;;
    --http-port) http_port="${2:?--http-port braucht eine Portnummer}"; shift 2 ;;
    --https-port) https_port="${2:?--https-port braucht eine Portnummer}"; shift 2 ;;
    --image-file) image_file="${2:?--image-file braucht einen Pfad}"; shift 2 ;;
    --no-start) start=0; shift ;;
    --yes | -y) yes=1; shift ;;
    --uninstall) uninstall=1; shift ;;
    --purge) purge=1; shift ;;
    --help | -h) usage; exit 0 ;;
    *) die "Unbekannte Option «$1». Hilfe: --help" ;;
  esac
done

[ "$purge" -eq 0 ] || [ "$uninstall" -eq 1 ] || die "--purge gehört zu --uninstall."
if [ "${ORCA_SKIP_ROOT_CHECK:-0}" != 1 ] && [ "$(id -u)" -ne 0 ]; then
  die "Root-Rechte nötig. Aufruf: sudo bash $0"
fi

orca() { (cd "$install_dir" && ./orca-server.sh "$@"); }

# ---------------------------------------------------------------- Docker
docker_ok() {
  command -v docker > /dev/null 2>&1 && docker compose version > /dev/null 2>&1
}

ensure_docker() {
  if docker_ok; then return 0; fi
  info "Keine Docker-kompatible Engine mit Compose v2 gefunden."
  if ! confirm "Docker jetzt mit dem offiziellen Skript von get.docker.com installieren?"; then
    die "Docker fehlt. Installation: https://docs.docker.com/engine/install/ (oder eine andere Docker-kompatible Engine installieren bzw. erneut mit --yes aufrufen)."
  fi
  local tmp
  tmp="$(mktemp)"
  if command -v curl > /dev/null 2>&1; then
    curl -fsSL https://get.docker.com -o "$tmp" || die "Download von get.docker.com fehlgeschlagen."
  elif command -v wget > /dev/null 2>&1; then
    wget -qO "$tmp" https://get.docker.com || die "Download von get.docker.com fehlgeschlagen."
  else
    rm -f "$tmp"
    die "Weder curl noch wget gefunden; Docker bitte von Hand installieren."
  fi
  sh "$tmp" || { rm -f "$tmp"; die "Die Docker-Installation ist fehlgeschlagen."; }
  rm -f "$tmp"
  if command -v systemctl > /dev/null 2>&1; then systemctl enable --now docker || true; fi
  docker_ok || die "Docker ist nach der Installation nicht verfügbar (Compose-Plugin fehlt?)."
}

ensure_daemon() {
  local i err=""
  for i in 1 2 3 4 5 6 7 8 9 10; do
    err="$(docker info 2>&1 > /dev/null)" && return 0
    if [ "$i" -eq 1 ] && command -v systemctl > /dev/null 2>&1; then systemctl start docker > /dev/null 2>&1 || true; fi
    sleep 2
  done
  err="$(printf '%s' "$err" | tr '\n' ' ' | cut -c1-400)"
  die "Der Docker-Daemon antwortet nicht.${err:+ Fehler von «docker info»: $err}
Hinweise: «systemctl status docker» bzw. «sudo systemctl start docker»; bei «permission denied» Benutzer zur Gruppe docker hinzufügen (und neu anmelden); bei rootless Docker oder Podman DOCKER_HOST auf den Socket setzen."
}

# ---------------------------------------------------------------- Bundle auspacken
extract_bundle() {
  grep -q '^__ORCA_PAYLOAD__$' "$0" 2> /dev/null || die "Dieses Skript enthält kein Bundle (nur der Installer aus dem Release funktioniert)."
  local tmp
  tmp="$(mktemp -d)"
  sed '1,/^__ORCA_PAYLOAD__$/d' "$0" | base64 -d | tar -xz -C "$tmp" || { rm -rf "${tmp:?}"; die "Das eingebettete Bundle ist beschädigt."; }
  mkdir -p "$install_dir"
  # Das Archiv enthält .env nicht: eine bestehende .env und die Volumes bleiben unberührt.
  cp -a "$tmp"/. "$install_dir"/
  rm -rf "${tmp:?}"
  chmod +x "$install_dir/orca-server.sh"
}

write_unit() {
  local docker_bin
  docker_bin="$(command -v docker)"
  cat > "$systemd_dir/$unit_name" << EOF
[Unit]
Description=hello-orca-Server (Docker Compose)
Requires=docker.service
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
WorkingDirectory=$install_dir
ExecStart=$docker_bin compose --env-file .env up -d
ExecStop=$docker_bin compose --env-file .env stop
TimeoutStartSec=600
TimeoutStopSec=120

[Install]
WantedBy=multi-user.target
EOF
}

# ---------------------------------------------------------------- Deinstallation
do_uninstall() {
  [ -d "$install_dir" ] || die "Keine Installation in $install_dir gefunden."
  info "hello-orca-Server wird entfernt"
  if command -v systemctl > /dev/null 2>&1; then
    systemctl disable "$unit_name" > /dev/null 2>&1 || true
    systemctl stop "$unit_name" > /dev/null 2>&1 || true
  fi
  if [ -f "$install_dir/.env" ]; then
    # Nach einer früheren Deinstallation (Daten behalten) fehlt das Skript: aus dem eingebetteten Bundle wiederherstellen.
    [ -x "$install_dir/orca-server.sh" ] || extract_bundle
    local args=(uninstall)
    if [ "$purge" -eq 1 ]; then
      args+=(--purge)
      if [ "$yes" -eq 1 ]; then args+=(--yes); fi
    fi
    orca "${args[@]}" || die "Die Container konnten nicht entfernt werden (läuft Docker?). Es wurde nichts gelöscht."
  fi
  rm -f "${systemd_dir:?}/${unit_name:?}" "${bin_dir:?}/orca-server"
  if command -v systemctl > /dev/null 2>&1; then systemctl daemon-reload || true; fi
  if [ "$purge" -eq 1 ]; then
    rm -rf "${install_dir:?}"
    info "Fertig: alles inklusive Daten und Konfiguration ist gelöscht."
  else
    # .env bleibt: es enthält das Datenbank-Passwort, ohne das die behaltenen Volumes unbrauchbar wären.
    find "${install_dir:?}" -mindepth 1 -maxdepth 1 ! -name .env -exec rm -rf {} +
    info "Fertig. Die Daten (Docker-Volumes) und $install_dir/.env bleiben erhalten; eine neue Installation übernimmt sie."
  fi
}

if [ "$uninstall" -eq 1 ]; then
  do_uninstall
  exit 0
fi

# ---------------------------------------------------------------- Eingaben prüfen
# Ohne --version gilt die Version der Image-Datei; ohne Datei die Version dieses Installers (so setzt es orca-server.sh).
version="${version#v}"
if [ -n "$version" ] && [ "$version" != latest ] && ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  die "Ungültige Version «$version» (erwartet: 1.2.3 oder latest)."
fi

fresh=1
if [ -f "$install_dir/.env" ]; then fresh=0; fi

if [ "$fresh" -eq 1 ] && interactive; then
  echo "hello-orca-Server $ORCA_INSTALLER_VERSION einrichten (Enter übernimmt die Vorgabe)."
  [ -n "$url" ] || url="$(ask "Öffentliche Adresse (Hostname)" localhost)"
  [ -n "$tls" ] || tls="$(ask "TLS-Modus (off, internal, auto)" off)"
  [ -n "$http_port" ] || http_port="$(ask "HTTP-Port" 80)"
  [ -n "$https_port" ] || https_port="$(ask "HTTPS-Port" 443)"
fi
# Image-Datei: angegeben, sonst neben dem Installer bzw. im aktuellen Ordner suchen, sonst (interaktiv) fragen.
if [ -z "$image_file" ]; then
  for d in "$self_dir" "$start_dir"; do
    found="$(find "$d" -maxdepth 1 -type f \( -name 'orca-server-image-*.tar.gz' -o -name 'orca-server-image-*.tar' \) 2> /dev/null | sort -V | tail -n 1)"
    if [ -n "$found" ]; then
      image_file="$found"
      break
    fi
  done
fi
if [ -z "$image_file" ] && interactive; then
  echo "Das Server-Image liegt als Datei im Release (orca-server-image-$ORCA_INSTALLER_VERSION.tar.gz), eine Registry-Anmeldung ist nicht nötig."
  image_file="$(ask "Pfad der Image-Datei (leer: überspringen, falls das Image schon geladen ist)" "")"
fi
if [ -n "$image_file" ]; then
  case "$image_file" in /*) ;; *) image_file="$start_dir/$image_file" ;; esac
  [ -f "$image_file" ] || die "Image-Datei «$image_file» nicht gefunden."
fi
url="${url:-localhost}"
tls="${tls:-off}"
http_port="${http_port:-80}"
https_port="${https_port:-443}"
case "$tls" in off | auto | internal) ;; *) die "--tls muss off, internal oder auto sein." ;; esac
[[ "$url" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "Ungültiger Hostname «$url»."
for p in "$http_port" "$https_port"; do
  [[ "$p" =~ ^[0-9]+$ ]] && [ "$p" -ge 1 ] && [ "$p" -le 65535 ] || die "Ungültiger Port «$p» (1 bis 65535)."
done

# ---------------------------------------------------------------- Ablauf
ensure_docker
ensure_daemon

info "Bundle nach $install_dir auspacken"
mkdir -p "$bin_dir" "$systemd_dir"
extract_bundle

info "hello-orca-Server einrichten"
install_args=(install --url "$url" --tls "$tls" --http-port "$http_port" --https-port "$https_port")
if [ -n "$image_file" ]; then install_args+=(--image-file "$image_file"); fi
if [ -n "$version" ]; then install_args+=(--version "$version"); fi
if [ "$start" -eq 1 ]; then install_args+=(--start); fi
if [ "$fresh" -eq 0 ]; then echo "Bestehende Installation: .env und Daten bleiben erhalten (Upgrade)."; fi
orca "${install_args[@]}"

info "Systemd-Dienst $unit_name einrichten"
write_unit
ln -sfn "$install_dir/orca-server.sh" "$bin_dir/orca-server"
if command -v systemctl > /dev/null 2>&1; then
  systemctl daemon-reload
  if [ "$start" -eq 1 ]; then systemctl enable --now "$unit_name"; else systemctl enable "$unit_name"; fi
fi

echo
info "Fertig. Verwaltung mit «orca-server» (start, stop, status, logs, update, uninstall)."
if [ "$start" -eq 0 ]; then echo "Der Server ist noch nicht gestartet: sudo orca-server start"; fi
# Setup-Code für die Ersteinrichtung im Browser (nur, wenn .env einen enthält).
orca setup-code
exit 0
