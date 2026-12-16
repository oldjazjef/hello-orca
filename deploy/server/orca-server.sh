#!/usr/bin/env bash
# Manage the hello-orca server (Linux/macOS). Same commands as orca-server.ps1. Details: README.md.
#
#   ./orca-server.sh install [--image-file <path>] [--url <hostname>] [--tls off|auto|internal] [--http-port <n>]
#                            [--https-port <n>] [--version <x.y.z>] [--start] [--force]
#   ./orca-server.sh load <path>           (offline: load the image file orca-server-image-<version>.tar.gz)
#   ./orca-server.sh start | stop | status | logs [service]
#   ./orca-server.sh setup-code            (show the setup code for the initial setup in the browser)
#   ./orca-server.sh update [<x.y.z>]      (newest or given release: new bundle files, pull the image, restart)
#   ./orca-server.sh update <path>         (offline: load a new image file, set ORCA_VERSION from it, restart)
#   ./orca-server.sh uninstall [--purge] [--yes]
#   ./orca-server.sh autostart             (wait for the Docker engine, then start; used by the macOS LaunchAgent)
#
# The server image is pulled from GHCR (public, no sign-in). Offline, the image file from the release works too: give it
# with --image-file or <path>, or put orca-server-image-*.tar.gz next to the script or into the current folder.
set -euo pipefail

# readlink -f: also work in the right folder via the symlink /usr/local/bin/orca-server (installer). macOS before 12.3
# has no readlink -f; there the (absolute) target of the symlink is read directly.
self="${BASH_SOURCE[0]}"
if resolved="$(readlink -f "$self" 2> /dev/null)" && [ -n "$resolved" ]; then
  self="$resolved"
elif [ -L "$self" ]; then
  self="$(readlink "$self")"
fi
dir="$(cd "$(dirname "$self")" && pwd)"
start_dir="$PWD"
cd "$dir"

# The bundle's version is in VERSION (written when the release is built).
bundle_version="$(tr -d '[:space:]' < VERSION 2> /dev/null || true)"
bundle_version="${bundle_version:-latest}"

die() {
  echo "Error: $*" >&2
  exit 1
}

# Where releases are downloaded from (overridable for tests).
release_base="${ORCA_RELEASE_BASE:-https://github.com/oldjazjef/hello-orca/releases}"
release_api="${ORCA_RELEASE_API:-https://api.github.com/repos/oldjazjef/hello-orca/releases/latest}"

# Downloads a URL into a file (curl or wget).
download() {
  if command -v curl > /dev/null 2>&1; then
    curl -fsSL --retry 3 -o "$2" "$1"
  elif command -v wget > /dev/null 2>&1; then
    wget -q -O "$2" "$1"
  else
    die "Neither curl nor wget found."
  fi
}

# Version of the newest release (1.2.3), from the redirect of /releases/latest (no API limit) or the API.
latest_version() {
  local url="" v
  if command -v curl > /dev/null 2>&1; then
    url="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "$release_base/latest" 2> /dev/null || true)"
  fi
  v="${url##*/tag/v}"
  if ! [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    local tmp
    tmp="$(mktemp)"
    download "$release_api" "$tmp" 2> /dev/null || true
    v="$(sed -n 's/.*"tag_name": *"v\{0,1\}\([0-9][0-9.]*\)".*/\1/p' "$tmp" | head -n 1)"
    rm -f "$tmp"
  fi
  [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "The newest version could not be determined ($release_base/latest). Give it: update <x.y.z>."
  echo "$v"
}

compose() { docker compose --env-file .env "$@"; }

is_mac() { [ "$(uname -s)" = Darwin ]; }

check_docker() {
  if is_mac; then
    command -v docker > /dev/null 2>&1 || die "Docker is missing. Install and start Docker Desktop, OrbStack, Rancher Desktop (dockerd) or Colima (\"brew install colima docker docker-compose\")."
  fi
  command -v docker > /dev/null 2>&1 || die "Docker is missing. Installation: https://docs.docker.com/engine/install/ (or another Docker-compatible engine, e.g. Podman with Docker compatibility)."
  docker compose version > /dev/null 2>&1 || die "\"docker compose\" (Compose v2) is missing. Update Docker or install the Compose plugin."
  local err
  if ! err="$(docker info 2>&1 > /dev/null)"; then
    err="$(printf '%s' "$err" | tr '\n' ' ' | cut -c1-400)"
    if is_mac; then
      die "The Docker engine does not answer.${err:+ Error from \"docker info\": $err}
Hints: start Docker Desktop, OrbStack or Rancher Desktop (container engine dockerd/moby) and wait until it is ready, or run \"colima start\"."
    fi
    die "The Docker daemon does not answer.${err:+ Error from \"docker info\": $err}
Hints: start the daemon (\"sudo systemctl start docker\"); on \"permission denied\" add the user to the docker group (\"sudo usermod -aG docker \$USER\", then sign in again); with rootless Docker or Podman check that DOCKER_HOST points to the socket (e.g. \"systemctl --user start podman.socket\")."
  fi
}

need_env() { [ -f .env ] || die ".env is missing. Run \"./orca-server.sh install\" first."; }

# Sets KEY=VALUE in .env (replaces an existing or commented-out line, otherwise appends).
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
    # Not "tr < /dev/urandom | head": tr ends there with SIGPIPE, and with pipefail the script aborts (exit 141).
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
    die "Invalid version \"$1\" (expected: 1.2.3 or latest)."
  fi
}

check_port() {
  [[ "$2" =~ ^[0-9]+$ ]] && [ "$2" -ge 1 ] && [ "$2" -le 65535 ] || die "$1 must be a port number from 1 to 65535."
}

# Newest image file orca-server-image-*.tar(.gz) next to the script or in the folder it was called from.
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

# Print the absolute path of the file (relative to the calling folder); error if it is missing.
resolve_image_file() {
  local file="$1"
  case "$file" in /*) ;; *) file="$start_dir/$file" ;; esac
  [ -f "$file" ] || die "Image file \"$1\" not found. Download the file orca-server-image-<version>.tar.gz from the release."
  echo "$file"
}

# Loads the image file (docker load, .tar or .tar.gz) and sets loaded_version to the version of the orca-server image.
loaded_version=""
load_image_file() {
  local file out ref
  file="$(resolve_image_file "$1")"
  echo "Loading image file $file (this can take a few minutes) ..."
  out="$(mktemp)"
  if ! docker load -i "$file" 2>&1 | tee "$out"; then
    rm -f "$out"
    die "\"docker load\" failed. Is the file completely downloaded and a Docker image (orca-server-image-<version>.tar.gz)?"
  fi
  ref="$(sed -n 's/^Loaded image: *//p' "$out" | grep -E '(^|/)orca-server:' | tail -n 1 || true)"
  rm -f "$out"
  [ -n "$ref" ] || die "The file contains no orca-server image. What is needed is orca-server-image-<version>.tar.gz (orca-host-images-<version>.tar.gz belongs on the host machines)."
  loaded_version="${ref##*:}"
  [[ "$loaded_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "The image has the version \"$loaded_version\" (expected: 1.2.3)."
  echo "Loaded: $ref (version $loaded_version)"
}

# Name of the server image according to the compose file and .env.
expected_image() { compose config --images 2> /dev/null | grep -E '(^|/)orca-server:' | head -n 1 || true; }

# Gives an existing database the password from .env. Postgres takes over POSTGRES_PASSWORD only on the very first
# start of an empty volume. If the volume <project>_pg-data already exists (earlier start via docker compose from the
# repository, earlier installation without .env, install --force), the new password no longer matches and the server cannot
# sign in. Therefore: stop the containers that use the volume and set the password in Postgres' single-user mode.
# The data stays unchanged.
set_existing_db_password() {
  local pw="$1" project volume user pg_image running out
  project="$(compose config 2> /dev/null | sed -n 's/^name: *//p' | head -n 1)"
  volume="${project:-hello-orca}_pg-data"
  docker volume inspect "$volume" > /dev/null 2>&1 || return 0
  user="$(get_env POSTGRES_USER)"
  [[ "$user" =~ ^[a-z_][a-z0-9_]*$ ]] || die "POSTGRES_USER \"$user\" in .env is invalid."
  pg_image="$(compose config --images 2> /dev/null | grep -E '(^|/)postgres:' | head -n 1 || true)"
  echo "Existing database found (volume $volume). It gets the password from .env; the data is kept."
  running="$(docker ps -q --filter "volume=$volume")"
  # shellcheck disable=SC2086 # several container IDs
  [ -z "$running" ] || docker stop $running > /dev/null
  [ -n "$pw" ] || die "POSTGRES_PASSWORD is missing in .env."
  if ! out="$(printf 'ALTER USER "%s" WITH PASSWORD '\''%s'\'';\n' "$user" "${pw//\'/\'\'}" \
    | docker run --rm -i --user postgres -v "$volume:/var/lib/postgresql/data" "${pg_image:-postgres:17}" \
      postgres --single -D /var/lib/postgresql/data postgres 2>&1)" || [[ "$out" == *"ERROR:"* ]]; then
    die "The password of the existing database could not be set: $(printf '%s' "$out" | tr '\n' ' ' | cut -c1-300)"
  fi
}

# Makes sure the server image is there: pulls it from GHCR if missing (no sign-in), with a clear message if that fails.
require_image() {
  local image
  image="$(expected_image)"
  [ -n "$image" ] || die "The compose file could not be read (is ORCA_VERSION set in .env?)."
  docker image inspect "$image" > /dev/null 2>&1 && return 0
  echo "Pulling $image ..."
  docker pull "$image" \
    || die "The server image $image could not be pulled. Without internet access load the image file with \"./orca-server.sh load <path>\" (orca-server-image-$(get_env ORCA_VERSION).tar.gz from the release)."
}

# Replaces the bundle files (compose file, scripts, README, ...) with those of release <version>; .env stays.
# Files are moved into place (new inode), so this running script is not overwritten while bash still reads it.
refresh_bundle() {
  local version="$1" tmp name f
  tmp="$(mktemp -d)"
  name="orca-server-$version"
  echo "Downloading $name.tar.gz ..."
  download "$release_base/download/v$version/$name.tar.gz" "$tmp/bundle.tar.gz" || { rm -rf "${tmp:?}"; die "Download of $release_base/download/v$version/$name.tar.gz failed."; }
  mkdir "$tmp/x"
  tar -xzf "$tmp/bundle.tar.gz" -C "$tmp/x" || { rm -rf "${tmp:?}"; die "The bundle $name.tar.gz is damaged."; }
  [ -f "$tmp/x/$name/orca-server.sh" ] || { rm -rf "${tmp:?}"; die "The bundle $name.tar.gz has an unexpected layout."; }
  rm -f "$tmp/x/$name/.env"
  for f in "$tmp/x/$name"/* "$tmp/x/$name"/.env.example; do
    [ -e "$f" ] || continue
    rm -rf "${dir:?}/$(basename "$f").new"
    cp -a "$f" "$dir/$(basename "$f").new"
    mv -f "$dir/$(basename "$f").new" "$dir/$(basename "$f")"
  done
  rm -rf "${tmp:?}"
}

cmd_load() {
  [ $# -eq 1 ] || die "Usage: ./orca-server.sh load <path to the file orca-server-image-<version>.tar.gz>"
  check_docker
  load_image_file "$1"
  if [ -f .env ]; then
    local want
    want="$(get_env ORCA_VERSION)"
    if [ "$want" != "$loaded_version" ]; then
      die "The file contains version $loaded_version, the installed one (ORCA_VERSION) is $want. To switch to the new version: \"./orca-server.sh update <path>\"; otherwise load the file for $want."
    fi
    require_image
  fi
  echo "Image loaded. Continue with \"./orca-server.sh start\" (or install)."
}

cmd_install() {
  local url=localhost tls=off force=0 http_port=80 https_port=443 start=0 version="" image_file=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --url) url="${2:?--url needs a hostname}"; shift 2 ;;
      --tls) tls="${2:?--tls needs off, auto or internal}"; shift 2 ;;
      --http-port) http_port="${2:?--http-port needs a port number}"; shift 2 ;;
      --https-port) https_port="${2:?--https-port needs a port number}"; shift 2 ;;
      --version) version="$(normalize_version "${2:?--version needs a version}")"; shift 2 ;;
      --image-file) image_file="${2:?--image-file needs a path}"; shift 2 ;;
      --start) start=1; shift ;;
      --force) force=1; shift ;;
      *) die "Unknown option \"$1\" for install." ;;
    esac
  done
  case "$tls" in off | auto | internal) ;; *) die "--tls must be off, auto or internal." ;; esac
  url="${url#http://}"
  url="${url#https://}"
  url="${url%%/*}"
  [ -n "$url" ] || die "--url must not be empty."
  [[ "$url" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "Invalid hostname \"$url\"."
  check_port --http-port "$http_port"
  check_port --https-port "$https_port"

  check_docker
  if [ -z "$image_file" ]; then image_file="$(find_image_file || true)"; fi
  if [ -n "$image_file" ]; then
    load_image_file "$image_file"
    if [ -n "$version" ] && [ "$version" != "$loaded_version" ]; then
      die "The image file contains version $loaded_version, but $version was requested."
    fi
    version="$loaded_version"
  fi
  [ -n "$version" ] || version="$bundle_version"
  if [ "$version" = latest ]; then version="$(latest_version)"; fi
  if [ -f .env ] && [ "$force" -eq 0 ]; then
    echo ".env already exists and stays unchanged, only ORCA_VERSION is set (recreate it with --force; that changes the database password)."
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
    # Setup code: protects the initial setup until the first admin is created (the server requires it in the setup form).
    set_env ORCA_SETUP_TOKEN "$(random_password)"
    set_env DATABASE_URL "postgres://$(get_env POSTGRES_USER):$pw@postgres:5432/$(get_env POSTGRES_DB)"
    echo ".env created (version $version, address $url, TLS $tls)."
  fi
  # Also with an existing .env: heals a database whose password does not match .env (e.g. after an earlier
  # run that created a new .env next to an old database). Without an existing database nothing happens.
  set_existing_db_password "$(get_env POSTGRES_PASSWORD)"
  require_image
  if [ "$start" -eq 1 ]; then
    compose up -d --wait
    echo
    echo "hello-orca is running: $(public_url)  (status for the instance admin: $(public_url)/admin)"
    show_setup_code
  else
    echo
    echo "Start: ./orca-server.sh start"
    show_setup_code
  fi
}

cmd_start() {
  check_docker
  need_env
  require_image
  compose up -d --wait
  echo
  echo "hello-orca is running: $(public_url)  (status for the instance admin: $(public_url)/admin)"
  show_setup_code
}

# Shows the setup code for the initial setup in the browser (only if .env contains one).
show_setup_code() {
  local code
  code="$(get_env ORCA_SETUP_TOKEN)"
  [ -n "$code" ] || return 0
  echo
  echo "Setup code for the initial setup in the browser (required in the setup form; stored in .env as ORCA_SETUP_TOKEN):"
  echo "  $code"
}

# Start at login (macOS LaunchAgent): the Docker engine often starts at the same time, so wait for it (up to 10 minutes).
cmd_autostart() {
  need_env
  local i
  echo "$(date '+%Y-%m-%d %H:%M:%S') autostart: waiting for the Docker engine"
  for i in $(seq 1 60); do
    if docker info > /dev/null 2>&1; then
      require_image
      compose up -d
      echo "$(date '+%Y-%m-%d %H:%M:%S') autostart: hello-orca started ($(public_url))"
      return 0
    fi
    sleep 10
  done
  die "The Docker engine did not answer within 10 minutes; the server was not started. Start it with \"orca-server start\"."
}

cmd_stop() {
  check_docker
  need_env
  compose stop
}

cmd_status() {
  check_docker
  need_env
  echo "Version: $(get_env ORCA_VERSION)   Address: $(public_url)"
  compose ps
}

cmd_logs() {
  check_docker
  need_env
  compose logs -f --tail 200 "$@"
}

cmd_update() {
  [ $# -le 1 ] || die "Usage: ./orca-server.sh update [<x.y.z> | <path to the image file>]"
  check_docker
  need_env
  local arg="${1:-}" version previous
  previous="$(get_env ORCA_VERSION)"
  if [ -n "$arg" ] && ! [[ "${arg#v}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { [ -z "$arg" ] && [ -n "$(find_image_file || true)" ]; }; then
    # Offline: image file given or lying next to the script.
    load_image_file "${arg:-$(find_image_file)}"
    version="$loaded_version"
  else
    if [ -n "$arg" ]; then version="${arg#v}"; else version="$(latest_version)"; fi
    if [ "$version" = "$previous" ] && [ -z "$arg" ]; then
      echo "Already on the newest version $version."
      return 0
    fi
    # Pull first: without the image nothing changes (bundle files and ORCA_VERSION stay).
    local image
    image="$(expected_image)"
    [ -n "$image" ] || die "The compose file could not be read (is ORCA_VERSION set in .env?)."
    image="${image%:*}:$version"
    if ! docker image inspect "$image" > /dev/null 2>&1; then
      echo "Pulling $image ..."
      docker pull "$image" || die "The image $image could not be pulled; ORCA_VERSION stays $previous. Offline: update <path to orca-server-image-$version.tar.gz>."
    fi
    refresh_bundle "$version"
  fi
  set_env ORCA_VERSION "$version"
  echo "ORCA_VERSION=$version"
  require_image
  compose up -d --wait
  echo "Updated to $version."
}

cmd_uninstall() {
  local purge=0 yes=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --purge) purge=1 ;;
      --yes) yes=1 ;;
      *) die "Unknown option \"$1\" for uninstall." ;;
    esac
    shift
  done
  check_docker
  need_env
  if [ "$purge" -eq 1 ]; then
    if [ "$yes" -eq 0 ]; then
      read -r -p "Delete all data (database, files, certificates) irreversibly? Type \"yes\": " answer
      [ "$answer" = yes ] || die "Aborted."
    fi
    compose down --volumes
    echo "Containers and volumes have been deleted."
  else
    compose down
    echo "Containers have been removed, the data (volumes) is kept. To delete the data too: --purge."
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
  autostart) cmd_autostart ;;
  *)
    sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
    [ -z "$command" ] || exit 1
    ;;
esac
