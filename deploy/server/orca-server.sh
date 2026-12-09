#!/usr/bin/env bash
# hello-orca-Server verwalten (Linux/macOS). Gleiche Befehle wie orca-server.ps1. Details: README.md.
#
#   ./orca-server.sh install [--image-file <pfad>] [--url <hostname>] [--tls off|auto|internal] [--http-port <n>]
#                            [--https-port <n>] [--version <x.y.z>] [--start] [--force]
#   ./orca-server.sh load <pfad>           (Image-Datei orca-server-image-<version>.tar.gz laden: docker load)
#   ./orca-server.sh start | stop | status | logs [dienst]
#   ./orca-server.sh setup-code            (Setup-Code für die Ersteinrichtung im Browser anzeigen)
#   ./orca-server.sh update [<pfad>]       (neue Image-Datei laden, ORCA_VERSION daraus setzen, neu starten)
#   ./orca-server.sh uninstall [--purge] [--yes]
#
# Das Server-Image kommt als Datei aus dem Release (kein Registry-Login nötig). Ohne --image-file bzw. <pfad> sucht
# das Skript orca-server-image-*.tar.gz neben sich und im aktuellen Ordner.
set -euo pipefail

# readlink -f: auch über den Symlink /usr/local/bin/orca-server (Linux-Installer) im richtigen Ordner arbeiten.
self="$(readlink -f "${BASH_SOURCE[0]}" 2> /dev/null || echo "${BASH_SOURCE[0]}")"
dir="$(cd "$(dirname "$self")" && pwd)"
start_dir="$PWD"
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
  command -v docker > /dev/null 2>&1 || die "Docker fehlt. Installation: https://docs.docker.com/engine/install/ (oder eine andere Docker-kompatible Engine, z. B. Podman mit Docker-Kompatibilität)."
  docker compose version > /dev/null 2>&1 || die "«docker compose» (Compose v2) fehlt. Docker aktualisieren oder das Compose-Plugin installieren."
  local err
  if ! err="$(docker info 2>&1 > /dev/null)"; then
    err="$(printf '%s' "$err" | tr '\n' ' ' | cut -c1-400)"
    die "Der Docker-Daemon antwortet nicht.${err:+ Fehler von «docker info»: $err}
Hinweise: Daemon starten («sudo systemctl start docker»); bei «permission denied» den Benutzer zur Gruppe docker hinzufügen («sudo usermod -aG docker \$USER», danach neu anmelden); bei rootless Docker bzw. Podman prüfen, dass DOCKER_HOST auf den Socket zeigt (z. B. «systemctl --user start podman.socket»)."
  fi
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
    # Nicht «tr < /dev/urandom | head»: tr endet dort mit SIGPIPE, und mit pipefail bricht das Skript ab (Exit 141).
    od -An -tx1 -N24 /dev/urandom | tr -d ' \n'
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

# Neueste Image-Datei orca-server-image-*.tar(.gz) neben dem Skript oder im Ordner, aus dem es aufgerufen wurde.
find_image_file() {
  local d f best=""
  for d in "$dir" "$start_dir"; do
    while IFS= read -r f; do
      [ -n "$f" ] && best="$f"
    done < <(find "$d" -maxdepth 1 -type f \( -name 'orca-server-image-*.tar.gz' -o -name 'orca-server-image-*.tar' \) 2> /dev/null | sort -V)
    if [ -n "$best" ]; then
      echo "$best"
      return 0
    fi
  done
  return 1
}

# Absoluten Pfad der Datei (relativ zum Aufrufordner) ausgeben; Fehler, wenn sie fehlt.
resolve_image_file() {
  local file="$1"
  case "$file" in /*) ;; *) file="$start_dir/$file" ;; esac
  [ -f "$file" ] || die "Image-Datei «$1» nicht gefunden. Die Datei orca-server-image-<version>.tar.gz aus dem Release herunterladen."
  echo "$file"
}

# Lädt die Image-Datei (docker load, .tar oder .tar.gz) und setzt loaded_version auf die Version des orca-server-Images.
loaded_version=""
load_image_file() {
  local file out ref
  file="$(resolve_image_file "$1")"
  echo "Lade Image-Datei $file (das kann einige Minuten dauern) ..."
  out="$(mktemp)"
  if ! docker load -i "$file" 2>&1 | tee "$out"; then
    rm -f "$out"
    die "«docker load» ist fehlgeschlagen. Ist die Datei vollständig heruntergeladen und ein Docker-Image (orca-server-image-<version>.tar.gz)?"
  fi
  ref="$(sed -n 's/^Loaded image: *//p' "$out" | grep -E '(^|/)orca-server:' | tail -n 1 || true)"
  rm -f "$out"
  [ -n "$ref" ] || die "Die Datei enthält kein orca-server-Image. Benötigt wird orca-server-image-<version>.tar.gz (orca-host-images-<version>.tar.gz gehört auf die Host-Maschinen)."
  loaded_version="${ref##*:}"
  [[ "$loaded_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "Das Image trägt die Version «$loaded_version» (erwartet: 1.2.3)."
  echo "Geladen: $ref (Version $loaded_version)"
}

# Name des Server-Images laut Compose-Datei und .env.
expected_image() { compose config --images 2> /dev/null | grep -E '(^|/)orca-server:' | head -n 1 || true; }

# Gibt einer bestehenden Datenbank das Passwort aus .env. Postgres übernimmt POSTGRES_PASSWORD nur beim allerersten
# Start eines leeren Volumes. Gibt es das Volume <projekt>_pg-data schon (früherer Start per docker compose aus dem
# Repository, frühere Installation ohne .env, install --force), passt das neue Passwort nicht mehr und der Server kann
# sich nicht anmelden. Darum: Container stoppen, die das Volume nutzen, und das Passwort im Einzelbenutzermodus von
# Postgres setzen. Die Daten bleiben unverändert.
set_existing_db_password() {
  local pw="$1" project volume user pg_image running out
  project="$(compose config 2> /dev/null | sed -n 's/^name: *//p' | head -n 1)"
  volume="${project:-hello-orca}_pg-data"
  docker volume inspect "$volume" > /dev/null 2>&1 || return 0
  user="$(get_env POSTGRES_USER)"
  [[ "$user" =~ ^[a-z_][a-z0-9_]*$ ]] || die "POSTGRES_USER «$user» in .env ist ungültig."
  pg_image="$(compose config --images 2> /dev/null | grep -E '(^|/)postgres:' | head -n 1 || true)"
  echo "Bestehende Datenbank gefunden (Volume $volume). Sie bekommt das Passwort aus .env; die Daten bleiben erhalten."
  running="$(docker ps -q --filter "volume=$volume")"
  # shellcheck disable=SC2086 # mehrere Container-IDs
  [ -z "$running" ] || docker stop $running > /dev/null
  [ -n "$pw" ] || die "POSTGRES_PASSWORD fehlt in .env."
  if ! out="$(printf 'ALTER USER "%s" WITH PASSWORD '\''%s'\'';\n' "$user" "${pw//\'/\'\'}" \
    | docker run --rm -i --user postgres -v "$volume:/var/lib/postgresql/data" "${pg_image:-postgres:17}" \
      postgres --single -D /var/lib/postgresql/data postgres 2>&1)" || [[ "$out" == *"ERROR:"* ]]; then
    die "Das Passwort der bestehenden Datenbank konnte nicht gesetzt werden: $(printf '%s' "$out" | tr '\n' ' ' | cut -c1-300)"
  fi
}

# Bricht mit klarer Meldung ab, wenn das Server-Image nicht geladen ist.
require_image() {
  local image
  image="$(expected_image)"
  [ -n "$image" ] || die "Die Compose-Datei konnte nicht gelesen werden (ORCA_VERSION in .env gesetzt?)."
  docker image inspect "$image" > /dev/null 2>&1 \
    || die "Das Server-Image $image fehlt. Image-Datei mit «./orca-server.sh load <pfad>» laden (orca-server-image-$(get_env ORCA_VERSION).tar.gz aus dem Release)."
}

cmd_load() {
  [ $# -eq 1 ] || die "Aufruf: ./orca-server.sh load <pfad zur Datei orca-server-image-<version>.tar.gz>"
  check_docker
  load_image_file "$1"
  if [ -f .env ]; then
    local want
    want="$(get_env ORCA_VERSION)"
    if [ "$want" != "$loaded_version" ]; then
      die "Die Datei enthält Version $loaded_version, installiert (ORCA_VERSION) ist $want. Auf die neue Version wechseln: «./orca-server.sh update <pfad>»; sonst die Datei für $want laden."
    fi
    require_image
  fi
  echo "Image geladen. Weiter mit «./orca-server.sh start» (bzw. install)."
}

cmd_install() {
  local url=localhost tls=off force=0 http_port=80 https_port=443 start=0 version="" image_file=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --url) url="${2:?--url braucht einen Hostnamen}"; shift 2 ;;
      --tls) tls="${2:?--tls braucht off, auto oder internal}"; shift 2 ;;
      --http-port) http_port="${2:?--http-port braucht eine Portnummer}"; shift 2 ;;
      --https-port) https_port="${2:?--https-port braucht eine Portnummer}"; shift 2 ;;
      --version) version="$(normalize_version "${2:?--version braucht eine Version}")"; shift 2 ;;
      --image-file) image_file="${2:?--image-file braucht einen Pfad}"; shift 2 ;;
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
  if [ -z "$image_file" ]; then image_file="$(find_image_file || true)"; fi
  if [ -n "$image_file" ]; then
    load_image_file "$image_file"
    if [ -n "$version" ] && [ "$version" != "$loaded_version" ]; then
      die "Die Image-Datei enthält Version $loaded_version, angefordert ist $version."
    fi
    version="$loaded_version"
  else
    echo "Keine Image-Datei angegeben oder gefunden (orca-server-image-*.tar.gz); es wird ein bereits geladenes Image verwendet."
  fi
  [ -n "$version" ] || version="$bundle_version"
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
    # Setup-Code: schützt die Ersteinrichtung, bis der erste Admin angelegt ist (der Server verlangt ihn im Setup-Formular).
    set_env ORCA_SETUP_TOKEN "$(random_password)"
    set_env DATABASE_URL "postgres://$(get_env POSTGRES_USER):$pw@postgres:5432/$(get_env POSTGRES_DB)"
    echo ".env erstellt (Version $version, Adresse $url, TLS $tls)."
  fi
  # Auch bei bestehender .env: heilt eine Datenbank, deren Passwort nicht zu .env passt (z. B. nach einem früheren
  # Lauf, der eine neue .env neben einer alten Datenbank angelegt hat). Ohne bestehende Datenbank passiert nichts.
  set_existing_db_password "$(get_env POSTGRES_PASSWORD)"
  if [ "$start" -eq 1 ]; then
    require_image
    compose up -d --wait
    echo
    echo "hello-orca läuft: $(public_url)  (Status für den Instanz-Admin: $(public_url)/admin)"
    show_setup_code
  else
    if [ -z "$image_file" ]; then
      echo
      echo "Noch kein Server-Image geladen? Datei orca-server-image-$version.tar.gz aus dem Release laden:"
      echo "  ./orca-server.sh load <pfad>"
    fi
    echo
    echo "Starten: ./orca-server.sh start"
    show_setup_code
  fi
}

cmd_start() {
  check_docker
  need_env
  require_image
  compose up -d --wait
  echo
  echo "hello-orca läuft: $(public_url)  (Status für den Instanz-Admin: $(public_url)/admin)"
  show_setup_code
}

# Zeigt den Setup-Code für die Ersteinrichtung im Browser (nur wenn .env einen enthält).
show_setup_code() {
  local code
  code="$(get_env ORCA_SETUP_TOKEN)"
  [ -n "$code" ] || return 0
  echo
  echo "Setup-Code für die Ersteinrichtung im Browser (wird im Setup-Formular verlangt; steht in .env als ORCA_SETUP_TOKEN):"
  echo "  $code"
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
  [ $# -le 1 ] || die "Aufruf: ./orca-server.sh update [<pfad zur Image-Datei>]"
  check_docker
  need_env
  local file="${1:-}"
  if [ -z "$file" ]; then file="$(find_image_file || true)"; fi
  [ -n "$file" ] || die "Image-Datei fehlt. Aufruf: ./orca-server.sh update <pfad zur Datei orca-server-image-<version>.tar.gz> (aus dem Release)."
  load_image_file "$file"
  set_env ORCA_VERSION "$loaded_version"
  echo "ORCA_VERSION=$loaded_version"
  require_image
  compose up -d --wait
  echo "Aktualisiert auf $loaded_version."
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
  load) cmd_load "$@" ;;
  install) cmd_install "$@" ;;
  start) cmd_start ;;
  setup-code) need_env; show_setup_code ;;
  stop) cmd_stop ;;
  status) cmd_status ;;
  logs) cmd_logs "$@" ;;
  update) cmd_update "$@" ;;
  uninstall) cmd_uninstall "$@" ;;
  *)
    sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'
    [ -z "$command" ] || exit 1
    ;;
esac
