#!/usr/bin/env bash
# hello-orca server installer for Linux and macOS (a single file, the bundle is embedded as an archive).
#
#   curl -fsSL https://github.com/oldjazjef/hello-orca/releases/latest/download/orca-server-install.sh | sudo bash
#   curl -fsSL https://github.com/oldjazjef/hello-orca/releases/latest/download/orca-server-install.sh | bash   (macOS)
#   sudo bash orca-server-install.sh [options]     (Linux: systemd service orca-server.service)
#   bash orca-server-install.sh [options]          (macOS, without sudo: LaunchAgent, needs a running Docker engine)
#   Options after a pipe: ... | sudo bash -s -- --url orca.example.com --tls auto
#
#   --version <x.y.z>          version to install (default: the version of this installer)
#   --image-file <path>        offline only: image file orca-server-image-<version>.tar.gz from the release (docker load;
#                              also found next to the installer or in the current folder). Without it the image is
#                              pulled from GHCR (public, no sign-in).
#   --url <hostname>           public hostname (default: localhost)
#   --tls off|internal|auto    TLS mode (default: off)
#   --http-port <n>            HTTP port of Caddy (default: 80)
#   --https-port <n>           HTTPS port of Caddy (default: 443)
#   --no-start                 only set up, do not start the server
#   --yes                      no questions (Linux: Docker is installed if needed)
#   --uninstall [--purge]      Remove the server; with --purge also the data (database, files, certificates)
#
# Run as a file, the installer uses the bundle embedded in it; run through a pipe, it downloads the bundle of its version
# from the release. Running it again with a newer version is an upgrade: .env and data are kept (or: orca-server update).
#
# macOS: installs into ~/Library/Application Support/hello-orca-server, links orca-server into /usr/local/bin (or
# ~/.local/bin if that is not writable) and starts the server at login with the LaunchAgent ch.orca.server. Docker is
# not installed automatically: Docker Desktop, OrbStack, Rancher Desktop (dockerd) or Colima must be running.
# Overridable for tests only: ORCA_INSTALL_DIR, ORCA_BIN_DIR, ORCA_SYSTEMD_DIR, ORCA_LAUNCHD_DIR, ORCA_SKIP_ROOT_CHECK=1,
# ORCA_OS (Linux or Darwin, default: uname -s), ORCA_SKIP_LAUNCHCTL=1.
set -euo pipefail

ORCA_INSTALLER_VERSION="@VERSION@"
os="${ORCA_OS:-$(uname -s)}"
is_mac=0
if [ "$os" = Darwin ]; then is_mac=1; fi
if [ "$is_mac" -eq 1 ]; then
  install_dir="${ORCA_INSTALL_DIR:-$HOME/Library/Application Support/hello-orca-server}"
  if [ -n "${ORCA_BIN_DIR:-}" ]; then
    bin_dir="$ORCA_BIN_DIR"
  elif [ -d /usr/local/bin ] && [ -w /usr/local/bin ]; then
    bin_dir=/usr/local/bin
  else
    bin_dir="$HOME/.local/bin"
  fi
else
  install_dir="${ORCA_INSTALL_DIR:-/opt/orca-server}"
  bin_dir="${ORCA_BIN_DIR:-/usr/local/bin}"
fi
systemd_dir="${ORCA_SYSTEMD_DIR:-/etc/systemd/system}"
unit_name="orca-server.service"
launchd_dir="${ORCA_LAUNCHD_DIR:-$HOME/Library/LaunchAgents}"
agent_label="ch.orca.server"
agent_file="$launchd_dir/$agent_label.plist"

version="" url="" tls="" http_port="" https_port="" image_file=""
start_dir="$PWD"
self_dir="$(cd "$(dirname "$(readlink -f "$0" 2> /dev/null || echo "$0")")" && pwd)"
start=1 yes=0 uninstall=0 purge=0
release_base="${ORCA_RELEASE_BASE:-https://github.com/oldjazjef/hello-orca/releases}"

die() {
  echo "Error: $*" >&2
  exit 1
}

info() { echo "==> $*"; }

usage() {
  if [ -f "$0" ]; then
    sed -n '2,/^# Overridable for tests only/p' "$0" | sed '$d' | sed 's/^# \{0,1\}//'
  else
    echo "Options: --version <x.y.z> --url <hostname> --tls off|internal|auto --http-port <n> --https-port <n> --image-file <path> --no-start --yes --uninstall [--purge]"
  fi
}

# Questions go to the terminal (/dev/tty): stdin is the script itself when it runs through "curl ... | bash".
has_tty() { [ -z "${ORCA_NO_TTY:-}" ] && { : < /dev/tty; } 2> /dev/null; }
interactive() { [ "$yes" -eq 0 ] && has_tty; }

# Asks for a value (default in square brackets).
ask() {
  local prompt="$1" default="$2" answer
  read -r -p "$prompt [$default]: " answer < /dev/tty
  echo "${answer:-$default}"
}

confirm() {
  local answer
  [ "$yes" -eq 1 ] && return 0
  has_tty || return 1
  read -r -p "$1 [y/N]: " answer < /dev/tty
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
if [ "${ORCA_SKIP_ROOT_CHECK:-0}" != 1 ]; then
  if [ "$is_mac" -eq 1 ] && [ "$(id -u)" -eq 0 ]; then
    die "On macOS run the installer without sudo: Docker and the server belong to the signed-in user."
  fi
  if [ "$is_mac" -eq 0 ] && [ "$(id -u)" -ne 0 ]; then
    die "Root privileges required. Run it with sudo (\"... | sudo bash\" or \"sudo bash orca-server-install.sh\")."
  fi
fi

orca() { (cd "$install_dir" && ./orca-server.sh "$@"); }

# ---------------------------------------------------------------- Docker
docker_ok() {
  command -v docker > /dev/null 2>&1 && docker compose version > /dev/null 2>&1
}

ensure_docker() {
  if docker_ok; then return 0; fi
  if [ "$is_mac" -eq 1 ]; then
    die "No Docker-compatible engine with Compose v2 found. Install and start one of: Docker Desktop
(https://docs.docker.com/desktop/setup/install/mac-install/), OrbStack (https://orbstack.dev), Rancher Desktop with
dockerd (moby) or Colima (\"brew install colima docker docker-compose\", then \"colima start\"). Then run the installer again."
  fi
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
    if [ "$i" -eq 1 ] && [ "$is_mac" -eq 0 ] && command -v systemctl > /dev/null 2>&1; then systemctl start docker > /dev/null 2>&1 || true; fi
    sleep 2
  done
  err="$(printf '%s' "$err" | tr '\n' ' ' | cut -c1-400)"
  if [ "$is_mac" -eq 1 ]; then
    die "The Docker engine does not answer.${err:+ Error from \"docker info\": $err}
Hints: start Docker Desktop, OrbStack or Rancher Desktop (container engine dockerd/moby) and wait until it is ready,
or run \"colima start\". Then run the installer again."
  fi
  die "The Docker daemon does not answer.${err:+ Error from \"docker info\": $err}
Hints: \"systemctl status docker\" or \"sudo systemctl start docker\"; on \"permission denied\" add the user to the docker group (and sign in again); with rootless Docker or Podman set DOCKER_HOST to the socket."
}

# ---------------------------------------------------------------- Unpack the bundle
# base64 -d (GNU, macOS 13+); older macOS only knows -D.
decode_base64() {
  if printf 'YQ==' | base64 -d > /dev/null 2>&1; then base64 -d; else base64 -D; fi
}

# Version of the bundle to download: --version, else this installer's version, else the newest release.
bundle_version() {
  local v="${version:-}" url=""
  if [ -z "$v" ] && [ "$ORCA_INSTALLER_VERSION" != "@VERSION@" ]; then v="$ORCA_INSTALLER_VERSION"; fi
  if [ -z "$v" ] || [ "$v" = latest ]; then
    url="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "$release_base/latest" 2> /dev/null || true)"
    v="${url##*/tag/v}"
  fi
  [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "The version to install could not be determined; give it with --version <x.y.z>."
  echo "$v"
}

extract_bundle() {
  local tmp v
  tmp="$(mktemp -d)"
  if [ -f "$0" ] && grep -q '^__ORCA_PAYLOAD__$' "$0" 2> /dev/null; then
    sed '1,/^__ORCA_PAYLOAD__$/d' "$0" | decode_base64 | tar -xz -C "$tmp" || { rm -rf "${tmp:?}"; die "The embedded bundle is damaged."; }
  else
    # Through a pipe (or the bare source file): download the bundle of the release.
    command -v curl > /dev/null 2>&1 || { rm -rf "${tmp:?}"; die "curl is missing (needed to download the bundle)."; }
    v="$(bundle_version)"
    info "Downloading the bundle orca-server-$v.tar.gz"
    curl -fsSL --retry 3 "$release_base/download/v$v/orca-server-$v.tar.gz" | tar -xz -C "$tmp" --strip-components=1 \
      || { rm -rf "${tmp:?}"; die "Download of $release_base/download/v$v/orca-server-$v.tar.gz failed."; }
    [ -f "$tmp/orca-server.sh" ] || { rm -rf "${tmp:?}"; die "The downloaded bundle has an unexpected layout."; }
  fi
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

# Escapes &, < and > for a plist (XML) value.
xml_escape() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

# macOS: LaunchAgent that starts the server at login (orca-server.sh autostart waits for the Docker engine).
# launchd starts programs with a minimal PATH: the folder of docker and the usual engine folders are added.
write_launch_agent() {
  local docker_dir path_value
  docker_dir="$(dirname "$(command -v docker)")"
  path_value="$docker_dir:/usr/local/bin:/opt/homebrew/bin:$HOME/.docker/bin:$HOME/.orbstack/bin:$HOME/.rd/bin:/usr/bin:/bin:/usr/sbin:/sbin"
  mkdir -p "$launchd_dir"
  cat > "$agent_file" << EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$agent_label</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$(xml_escape "$install_dir/orca-server.sh")</string>
    <string>autostart</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$(xml_escape "$install_dir")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$(xml_escape "$path_value")</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$(xml_escape "$install_dir/autostart.log")</string>
  <key>StandardErrorPath</key>
  <string>$(xml_escape "$install_dir/autostart.log")</string>
</dict>
</plist>
EOF
}

launchctl_quiet() {
  if [ "${ORCA_SKIP_LAUNCHCTL:-0}" = 1 ] || ! command -v launchctl > /dev/null 2>&1; then return 0; fi
  launchctl "$@" > /dev/null 2>&1 || true
}

# ---------------------------------------------------------------- Uninstallation
do_uninstall() {
  [ -d "$install_dir" ] || die "No installation found in $install_dir."
  info "Removing the hello-orca server"
  if [ "$is_mac" -eq 1 ]; then
    launchctl_quiet bootout "gui/$(id -u)/$agent_label"
    rm -f "$agent_file"
  elif command -v systemctl > /dev/null 2>&1; then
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
  rm -f "${bin_dir:?}/orca-server"
  if [ "$is_mac" -eq 0 ]; then
    rm -f "${systemd_dir:?}/${unit_name:?}"
    if command -v systemctl > /dev/null 2>&1; then systemctl daemon-reload || true; fi
  fi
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
mkdir -p "$bin_dir"
if [ "$is_mac" -eq 0 ]; then mkdir -p "$systemd_dir"; fi
extract_bundle

info "Setting up the hello-orca server"
install_args=(install --url "$url" --tls "$tls" --http-port "$http_port" --https-port "$https_port")
if [ -n "$image_file" ]; then install_args+=(--image-file "$image_file"); fi
if [ -n "$version" ]; then install_args+=(--version "$version"); fi
if [ "$start" -eq 1 ]; then install_args+=(--start); fi
if [ "$fresh" -eq 0 ]; then echo "Existing installation: .env and data are kept (upgrade)."; fi
orca "${install_args[@]}"

ln -sfn "$install_dir/orca-server.sh" "$bin_dir/orca-server"
if [ "$is_mac" -eq 1 ]; then
  info "Setting up the LaunchAgent $agent_label (starts the server at login)"
  write_launch_agent
  # Reload: bootout ends an older registration; bootstrap registers the agent (RunAtLoad runs "autostart"; the
  # server is already up, so "compose up -d" changes nothing). With --no-start it is registered at the next login.
  launchctl_quiet bootout "gui/$(id -u)/$agent_label"
  if [ "$start" -eq 1 ]; then launchctl_quiet bootstrap "gui/$(id -u)" "$agent_file"; fi
else
  info "Setting up the systemd service $unit_name"
  write_unit
  if command -v systemctl > /dev/null 2>&1; then
    systemctl daemon-reload
    if [ "$start" -eq 1 ]; then systemctl enable --now "$unit_name"; else systemctl enable "$unit_name"; fi
  fi
fi

echo
info "Done. Manage with \"orca-server\" (start, stop, status, logs, update, uninstall)."
case ":$PATH:" in
  *":$bin_dir:"*) ;;
  *) echo "Note: $bin_dir is not in your PATH; call \"$bin_dir/orca-server\" or add the folder to PATH." ;;
esac
if [ "$start" -eq 0 ]; then
  if [ "$is_mac" -eq 1 ]; then echo "The server is not started yet: orca-server start"; else echo "The server is not started yet: sudo orca-server start"; fi
fi
# Setup code for the initial setup in the browser (only if .env contains one).
orca setup-code
exit 0
