#!/usr/bin/env bash
# Orca-Server verwalten (Linux/macOS). Gleiche Befehle wie orca-server.ps1. Details: README.md.
#
#   ./orca-server.sh install [--url <hostname>] [--tls off|auto|internal] [--http-port <n>] [--https-port <n>]
#                            [--version <x.y.z|latest>] [--start] [--force]
#   ./orca-server.sh login --user <github-benutzer>   (Token: Umgebungsvariable ORCA_GHCR_TOKEN, Standardeingabe oder Abfrage)
#   ./orca-server.sh start | stop | status | logs [dienst]
#   ./orca-server.sh update [version]      (ohne Angabe: latest)
#   ./orca-server.sh uninstall [--purge] [--yes]
set -euo pipefail

# readlink -f: auch über den Symlink /usr/local/bin/orca-server (Linux-Installer) im richtigen Ordner arbeiten.
self="$(readlink -f "${BASH_SOURCE[0]}" 2> /dev/null || echo "${BASH_SOURCE[0]}")"
dir="$(cd "$(dirname "$self")" && pwd)"
cd "$dir"

# Die Version des Bundles steht in VERSION (beim Bauen des Releases geschrieben).
bundle_version="$(tr -d '[:space:]' < VERSION 2> /dev/null || true)"
bundle_version="${bundle_version:-latest}"

die() {
  echo "Fehler: $*" >&2
  exit 1
}

compose() { docker compose --env-file .env "$@"; }

check_docker() {
  command -v docker > /dev/null 2>&1 || die "Docker fehlt. Installation: https://docs.docker.com/engine/install/"
  docker compose version > /dev/null 2>&1 || die "«docker compose» (Compose v2) fehlt. Docker aktualisieren oder das Compose-Plugin installieren."
  docker info > /dev/null 2>&1 || die "Der Docker-Daemon antwortet nicht (läuft Docker, hast du Rechte auf den Socket?)."
}

need_env() { [ -f .env ] || die ".env fehlt. Zuerst «./orca-server.sh install» ausführen."; }

# Setzt KEY=VALUE in .env (ersetzt eine vorhandene oder auskommentierte Zeile, sonst anhängen).
set_env() {
  local key="$1" value="$2" tmp
  tmp="$(mktemp "$dir/.env.XXXXXX")"
  K="$key" V="$value" awk '
    BEGIN { k = ENVIRON["K"]; v = ENVIRON["V"]; done = 0 }
    index($0, k "=") == 1 || index($0, "# " k "=") == 1 { if (!done) { print k "=" v; done = 1 }; next }
    { print }
    END { if (!done) print k "=" v }
  ' .env > "$tmp"
  chmod 600 "$tmp"
  mv "$tmp" .env
}

get_env() { sed -n "s/^$1=//p" .env | tail -n 1; }

random_password() {
  if command -v openssl > /dev/null 2>&1; then
    openssl rand -hex 24
  else
    LC_ALL=C tr -dc 'a-f0-9' < /dev/urandom | head -c 48
  fi
}

public_url() {
  local host scheme
  host="$(get_env ORCA_PUBLIC_URL)"
  if [ "$(get_env ORCA_TLS_MODE)" = off ]; then scheme=http; else scheme=https; fi
  local port
  if [ "$scheme" = http ]; then port="$(get_env ORCA_HTTP_PORT)"; [ "${port:-80}" = 80 ] && port=; else port="$(get_env ORCA_HTTPS_PORT)"; [ "${port:-443}" = 443 ] && port=; fi
  echo "$scheme://${host:-localhost}${port:+:$port}"
}

normalize_version() {
  local v="${1#v}"
  if [ "$v" = latest ] || [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "$v"
  else
    die "Ungültige Version «$1» (erwartet: 1.2.3 oder latest)."
  fi
}

check_port() {
  [[ "$2" =~ ^[0-9]+$ ]] && [ "$2" -ge 1 ] && [ "$2" -le 65535 ] || die "$1 muss eine Portnummer von 1 bis 65535 sein."
}

cmd_login() {
  local user=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --user) user="${2:?--user braucht einen GitHub-Benutzer}"; shift 2 ;;
      *) die "Unbekannte Option «$1» für login." ;;
    esac
  done
  [[ "$user" =~ ^[A-Za-z0-9][A-Za-z0-9-]*$ ]] || die "--user fehlt oder ist kein gültiger GitHub-Benutzername."
  check_docker
  # Das Token nie als Argument: Umgebungsvariable, Standardeingabe oder verdeckte Abfrage.
  local token="${ORCA_GHCR_TOKEN:-}"
  unset ORCA_GHCR_TOKEN
  if [ -z "$token" ]; then
    if [ -t 0 ]; then
      read -r -s -p "GitHub-Token (read:packages): " token
      echo
    else
      IFS= read -r token || true
    fi
  fi
  [ -n "$token" ] || die "Kein Token angegeben."
  printf '%s\n' "$token" | docker login ghcr.io -u "$user" --password-stdin \
    || die "Anmeldung bei ghcr.io fehlgeschlagen. Token (read:packages) und Benutzername prüfen."
}

cmd_install() {
  local url=localhost tls=off force=0 http_port=80 https_port=443 start=0 version="$bundle_version"
  while [ $# -gt 0 ]; do
    case "$1" in
      --url) url="${2:?--url braucht einen Hostnamen}"; shift 2 ;;
      --tls) tls="${2:?--tls braucht off, auto oder internal}"; shift 2 ;;
      --http-port) http_port="${2:?--http-port braucht eine Portnummer}"; shift 2 ;;
      --https-port) https_port="${2:?--https-port braucht eine Portnummer}"; shift 2 ;;
      --version) version="$(normalize_version "${2:?--version braucht eine Version}")"; shift 2 ;;
      --start) start=1; shift ;;
      --force) force=1; shift ;;
      *) die "Unbekannte Option «$1» für install." ;;
    esac
  done
  case "$tls" in off | auto | internal) ;; *) die "--tls muss off, auto oder internal sein." ;; esac
  url="${url#http://}"
  url="${url#https://}"
  url="${url%%/*}"
  [ -n "$url" ] || die "--url darf nicht leer sein."
  [[ "$url" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "Ungültiger Hostname «$url»."
  check_port --http-port "$http_port"
  check_port --https-port "$https_port"

  check_docker
  if [ -f .env ] && [ "$force" -eq 0 ]; then
    echo ".env besteht bereits und bleibt unverändert, nur ORCA_VERSION wird gesetzt (neu erzeugen mit --force; das ändert das Datenbank-Passwort)."
    set_env ORCA_VERSION "$version"
  else
    local pw
    pw="$(random_password)"
    cp .env.example .env
    chmod 600 .env
    set_env ORCA_VERSION "$version"
    set_env ORCA_PUBLIC_URL "$url"
    set_env ORCA_TLS_MODE "$tls"
    set_env ORCA_HTTP_PORT "$http_port"
    set_env ORCA_HTTPS_PORT "$https_port"
    set_env POSTGRES_PASSWORD "$pw"
    set_env DATABASE_URL "postgres://$(get_env POSTGRES_USER):$pw@postgres:5432/$(get_env POSTGRES_DB)"
    echo ".env erstellt (Version $version, Adresse $url, TLS $tls)."
  fi
  if [ "$start" -eq 0 ]; then cat << 'EOT'

Die Images liegen in einer privaten GitHub-Container-Registry. Einmalig anmelden, mit einem Personal Access Token
(classic) mit Berechtigung read:packages:
  echo <TOKEN> | docker login ghcr.io -u <github-benutzer> --password-stdin

Danach: ./orca-server.sh start
EOT
  fi
  if [ "$start" -eq 1 ]; then
    compose pull
    compose up -d --wait
    echo
    echo "Orca läuft: $(public_url)  (Status für den Instanz-Admin: $(public_url)/admin)"
  fi
}

cmd_start() {
  check_docker
  need_env
  compose up -d --wait
  echo
  echo "Orca läuft: $(public_url)  (Status für den Instanz-Admin: $(public_url)/admin)"
}

cmd_stop() {
  check_docker
  need_env
  compose stop
}

cmd_status() {
  check_docker
  need_env
  echo "Version: $(get_env ORCA_VERSION)   Adresse: $(public_url)"
  compose ps
}

cmd_logs() {
  check_docker
  need_env
  compose logs -f --tail 200 "$@"
}

cmd_update() {
  check_docker
  need_env
  local version
  version="$(normalize_version "${1:-latest}")"
  set_env ORCA_VERSION "$version"
  echo "ORCA_VERSION=$version"
  compose pull
  compose up -d --wait
  echo "Aktualisiert auf $version."
}

cmd_uninstall() {
  local purge=0 yes=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --purge) purge=1 ;;
      --yes) yes=1 ;;
      *) die "Unbekannte Option «$1» für uninstall." ;;
    esac
    shift
  done
  check_docker
  need_env
  if [ "$purge" -eq 1 ]; then
    if [ "$yes" -eq 0 ]; then
      read -r -p "Alle Daten (Datenbank, Dateien, Zertifikate) unwiderruflich löschen? Tippe «ja»: " answer
      [ "$answer" = ja ] || die "Abgebrochen."
    fi
    compose down --volumes
    echo "Container und Volumes sind gelöscht."
  else
    compose down
    echo "Container sind entfernt, die Daten (Volumes) bleiben erhalten. Auch die Daten löschen: --purge."
  fi
}

command="${1:-}"
if [ $# -gt 0 ]; then shift; fi
case "$command" in
  login) cmd_login "$@" ;;
  install) cmd_install "$@" ;;
  start) cmd_start ;;
  stop) cmd_stop ;;
  status) cmd_status ;;
  logs) cmd_logs "$@" ;;
  update) cmd_update "$@" ;;
  uninstall) cmd_uninstall "$@" ;;
  *)
    sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'
    [ -z "$command" ] || exit 1
    ;;
esac
