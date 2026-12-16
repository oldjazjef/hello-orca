#!/usr/bin/env bash
# hello-orca server installer for Linux (a single file, the bundle is embedded as an archive).
#
#   sudo bash orca-server-install.sh [options]
#
#   --image-file <path>        Image file orca-server-image-<version>.tar.gz from the release (loaded with docker load;
#                              if omitted: searched next to the installer and in the current folder, otherwise asked for)
#   --version <x.y.z>          expected version of the image (default: version of the image file or of this installer)
#   --url <hostname>           public hostname (default: localhost)
#   --tls off|internal|auto    TLS mode (default: off)
#   --http-port <n>            HTTP port of Caddy (default: 80)
#   --https-port <n>           HTTPS port of Caddy (default: 443)
#   --no-start                 only set up, do not start the server
#   --yes                      no questions (Docker is installed if needed)
#   --uninstall [--purge]      Remove the server; with --purge also the data (database, files, certificates)
#
# No registry login needed: the server image comes as a file from the release.
# Running it again with a newer version (and its image file) is an upgrade: .env and data are kept.
# Overridable for tests only: ORCA_INSTALL_DIR, ORCA_BIN_DIR, ORCA_SYSTEMD_DIR, ORCA_SKIP_ROOT_CHECK=1.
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
  echo "Error: $*" >&2
  exit 1
}

info() { echo "==> $*"; }

usage() {
  sed -n '2,/^# Overridable for tests only/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'
}

interactive() { [ "$yes" -eq 0 ] && [ -t 0 ]; }

# Asks for a value (default in square brackets).
ask() {
  local prompt="$1" default="$2" answer
  read -r -p "$prompt [$default]: " answer
  echo "${answer:-$default}"
}

confirm() {
  local answer
  [ "$yes" -eq 1 ] && return 0
  [ -t 0 ] || return 1
  read -r -p "$1 [y/N]: " answer
  [[ "$answer" =~ ^([jJyY]|[jJ][aA]|[yY][eE][sS])$ ]]
}

while [ $# -gt 0 ]; do
  case "$1" in
    --version) version="${2:?--version needs a version}"; shift 2 ;;
    --url) url="${2:?--url needs a hostname}"; shift 2 ;;
    --tls) tls="${2:?--tls needs off, internal or auto}"; shift 2 ;;
    --http-port) http_port="${2:?--http-port needs a port number}"; shift 2 ;;
    --https-port) https_port="${2:?--https-port needs a port number}"; shift 2 ;;
    --image-file) image_file="${2:?--image-file needs a path}"; shift 2 ;;
    --no-start) start=0; shift ;;
    --yes | -y) yes=1; shift ;;
    --uninstall) uninstall=1; shift ;;
    --purge) purge=1; shift ;;
    --help | -h) usage; exit 0 ;;
    *) die "Unknown option \"$1\". Help: --help" ;;
  esac
done

[ "$purge" -eq 0 ] || [ "$uninstall" -eq 1 ] || die "--purge belongs to --uninstall."
if [ "${ORCA_SKIP_ROOT_CHECK:-0}" != 1 ] && [ "$(id -u)" -ne 0 ]; then
  die "Root privileges required. Run: sudo bash $0"
fi

orca() { (cd "$install_dir" && ./orca-server.sh "$@"); }

# ---------------------------------------------------------------- Docker
docker_ok() {
  command -v docker > /dev/null 2>&1 && docker compose version > /dev/null 2>&1
}

ensure_docker() {
  if docker_ok; then return 0; fi
  info "No Docker-compatible engine with Compose v2 found."
  if ! confirm "Install Docker now with the official script from get.docker.com?"; then
    die "Docker is missing. Installation: https://docs.docker.com/engine/install/ (or install another Docker-compatible engine, or run again with --yes)."
  fi
  local tmp
  tmp="$(mktemp)"
  if command -v curl > /dev/null 2>&1; then
    curl -fsSL https://get.docker.com -o "$tmp" || die "Download from get.docker.com failed."
  elif command -v wget > /dev/null 2>&1; then
    wget -qO "$tmp" https://get.docker.com || die "Download from get.docker.com failed."
  else
    rm -f "$tmp"
    die "Neither curl nor wget found; please install Docker by hand."
  fi
  sh "$tmp" || { rm -f "$tmp"; die "The Docker installation failed."; }
  rm -f "$tmp"
  if command -v systemctl > /dev/null 2>&1; then systemctl enable --now docker || true; fi
  docker_ok || die "Docker is not available after the installation (Compose plugin missing?)."
}

ensure_daemon() {
  local i err=""
  for i in 1 2 3 4 5 6 7 8 9 10; do
    err="$(docker info 2>&1 > /dev/null)" && return 0
    if [ "$i" -eq 1 ] && command -v systemctl > /dev/null 2>&1; then systemctl start docker > /dev/null 2>&1 || true; fi
    sleep 2
  done
  err="$(printf '%s' "$err" | tr '\n' ' ' | cut -c1-400)"
  die "The Docker daemon does not answer.${err:+ Error from \"docker info\": $err}
Hints: \"systemctl status docker\" or \"sudo systemctl start docker\"; on \"permission denied\" add the user to the docker group (and sign in again); with rootless Docker or Podman set DOCKER_HOST to the socket."
}

# ---------------------------------------------------------------- Unpack the bundle
extract_bundle() {
  grep -q '^__ORCA_PAYLOAD__$' "$0" 2> /dev/null || die "This script contains no bundle (only the installer from the release works)."
  local tmp
  tmp="$(mktemp -d)"
  sed '1,/^__ORCA_PAYLOAD__$/d' "$0" | base64 -d | tar -xz -C "$tmp" || { rm -rf "${tmp:?}"; die "The embedded bundle is damaged."; }
  mkdir -p "$install_dir"
  # The archive does not contain .env: an existing .env and the volumes stay untouched.
  cp -a "$tmp"/. "$install_dir"/
  rm -rf "${tmp:?}"
  chmod +x "$install_dir/orca-server.sh"
}

write_unit() {
  local docker_bin
  docker_bin="$(command -v docker)"
  cat > "$systemd_dir/$unit_name" << EOF
[Unit]
Description=hello-orca server (Docker Compose)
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

# ---------------------------------------------------------------- Uninstallation
do_uninstall() {
  [ -d "$install_dir" ] || die "No installation found in $install_dir."
  info "Removing the hello-orca server"
  if command -v systemctl > /dev/null 2>&1; then
    systemctl disable "$unit_name" > /dev/null 2>&1 || true
    systemctl stop "$unit_name" > /dev/null 2>&1 || true
  fi
  if [ -f "$install_dir/.env" ]; then
    # After an earlier uninstall (keeping data) the script is missing: restore it from the embedded bundle.
    [ -x "$install_dir/orca-server.sh" ] || extract_bundle
    local args=(uninstall)
    if [ "$purge" -eq 1 ]; then
      args+=(--purge)
      if [ "$yes" -eq 1 ]; then args+=(--yes); fi
    fi
    orca "${args[@]}" || die "The containers could not be removed (is Docker running?). Nothing was deleted."
  fi
  rm -f "${systemd_dir:?}/${unit_name:?}" "${bin_dir:?}/orca-server"
  if command -v systemctl > /dev/null 2>&1; then systemctl daemon-reload || true; fi
  if [ "$purge" -eq 1 ]; then
    rm -rf "${install_dir:?}"
    info "Done: everything including data and configuration has been deleted."
  else
    # .env stays: it contains the database password, without which the kept volumes would be unusable.
    find "${install_dir:?}" -mindepth 1 -maxdepth 1 ! -name .env -exec rm -rf {} +
    info "Done. The data (Docker volumes) and $install_dir/.env are kept; a new installation takes them over."
  fi
}

if [ "$uninstall" -eq 1 ]; then
  do_uninstall
  exit 0
fi

# ---------------------------------------------------------------- Check the inputs
# Without --version the version of the image file applies; without a file the version of this installer (as orca-server.sh sets it).
version="${version#v}"
if [ -n "$version" ] && [ "$version" != latest ] && ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  die "Invalid version \"$version\" (expected: 1.2.3 or latest)."
fi

fresh=1
if [ -f "$install_dir/.env" ]; then fresh=0; fi

if [ "$fresh" -eq 1 ] && interactive; then
  echo "Setting up hello-orca server $ORCA_INSTALLER_VERSION (Enter accepts the default)."
  [ -n "$url" ] || url="$(ask "Public address (hostname)" localhost)"
  [ -n "$tls" ] || tls="$(ask "TLS mode (off, internal, auto)" off)"
  [ -n "$http_port" ] || http_port="$(ask "HTTP port" 80)"
  [ -n "$https_port" ] || https_port="$(ask "HTTPS port" 443)"
fi
# Image file: as given, otherwise search next to the installer or in the current folder, otherwise ask (interactive).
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
  echo "The server image is a file on the release (orca-server-image-$ORCA_INSTALLER_VERSION.tar.gz); no registry sign-in is needed."
  image_file="$(ask "Path of the image file (empty: skip if the image is already loaded)" "")"
fi
if [ -n "$image_file" ]; then
  case "$image_file" in /*) ;; *) image_file="$start_dir/$image_file" ;; esac
  [ -f "$image_file" ] || die "Image file \"$image_file\" not found."
fi
url="${url:-localhost}"
tls="${tls:-off}"
http_port="${http_port:-80}"
https_port="${https_port:-443}"
case "$tls" in off | auto | internal) ;; *) die "--tls must be off, internal or auto." ;; esac
[[ "$url" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] || die "Invalid hostname \"$url\"."
for p in "$http_port" "$https_port"; do
  [[ "$p" =~ ^[0-9]+$ ]] && [ "$p" -ge 1 ] && [ "$p" -le 65535 ] || die "Invalid port \"$p\" (1 to 65535)."
done

# ---------------------------------------------------------------- Flow
ensure_docker
ensure_daemon

info "Unpacking the bundle to $install_dir"
mkdir -p "$bin_dir" "$systemd_dir"
extract_bundle

info "Setting up the hello-orca server"
install_args=(install --url "$url" --tls "$tls" --http-port "$http_port" --https-port "$https_port")
if [ -n "$image_file" ]; then install_args+=(--image-file "$image_file"); fi
if [ -n "$version" ]; then install_args+=(--version "$version"); fi
if [ "$start" -eq 1 ]; then install_args+=(--start); fi
if [ "$fresh" -eq 0 ]; then echo "Existing installation: .env and data are kept (upgrade)."; fi
orca "${install_args[@]}"

info "Setting up the systemd service $unit_name"
write_unit
ln -sfn "$install_dir/orca-server.sh" "$bin_dir/orca-server"
if command -v systemctl > /dev/null 2>&1; then
  systemctl daemon-reload
  if [ "$start" -eq 1 ]; then systemctl enable --now "$unit_name"; else systemctl enable "$unit_name"; fi
fi

echo
info "Done. Manage with \"orca-server\" (start, stop, status, logs, update, uninstall)."
if [ "$start" -eq 0 ]; then echo "The server is not started yet: sudo orca-server start"; fi
# Setup code for the initial setup in the browser (only if .env contains one).
orca setup-code
exit 0
