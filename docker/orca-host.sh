#!/usr/bin/env bash
# Run orca-host on Linux or macOS as a container (any Docker-compatible engine: Docker Engine, Docker Desktop, OrbStack,
# Rancher Desktop with dockerd, Colima, Podman with the Docker socket). Same commands as orca-host.ps1 (Windows).
#
# One command (the web app shows it with the link under Hosts; pulls the images, joins and starts the daemon):
#   curl -fsSL https://raw.githubusercontent.com/oldjazjef/hello-orca/v<x.y.z>/docker/orca-host.sh | bash -s -- setup <link> --version <x.y.z>
#
#   ./orca-host.sh setup <link> [--version <x.y.z>]   pull the images, join and run (also to update: new link)
#   ./orca-host.sh join <link> [--security-opt seccomp=unconfined]   once: let the host join
#   ./orca-host.sh run                  start the daemon in the background (container "orca-host", restarts with Docker)
#   ./orca-host.sh status | logs | stop
#
# Options: --version <x.y.z|latest> (published images ghcr.io/oldjazjef/orca-{host,runner}:<version>, pulled without a
# sign-in), --image <name> / --runner-image <name> (other images, e.g. the local development build "orca-host"),
# --name <host name>, --network <compose network> (default hello-orca_default), --security-opt <opt> (repeatable).
#
# Why a container: the host talks to the MCP server in the runner over Unix sockets in /var/lib/orca-host, a folder that
# host and runners must see under the same path on the Docker daemon. The logins (~/.claude, ~/.codex, gh, git, ssh) are
# mounted read-only under the same paths as on this machine. Background: apps/host/README.md.
# macOS has not been tested yet (the folder /var/lib/orca-host lives in the engine's VM, as on Windows).
set -euo pipefail

die() {
  echo "Error: $*" >&2
  exit 1
}

command="${1:-}"
if [ $# -gt 0 ]; then shift; fi
# In the release bundle the default version is that of the bundle.
version="" # ORCA-BUNDLE-VERSION
link="" image="orca-host" runner_image="" name="$(hostname -s 2> /dev/null || hostname)" network="hello-orca_default"
image_set=0 runner_set=0
security_opts=()
while [ $# -gt 0 ]; do
  case "$1" in
    --version) version="${2:?--version needs a version}"; shift 2 ;;
    --image) image="${2:?--image needs a name}"; image_set=1; shift 2 ;;
    --runner-image) runner_image="${2:?--runner-image needs a name}"; runner_set=1; shift 2 ;;
    --name) name="${2:?--name needs a name}"; shift 2 ;;
    --network) network="${2:?--network needs a name}"; shift 2 ;;
    --security-opt) security_opts+=(--security-opt "${2:?--security-opt needs a value}"); shift 2 ;;
    -h | --help) command=help; shift ;;
    -*) die "Unknown option \"$1\"." ;;
    *)
      # "orca-host join <url>" copied completely also works.
      case "$1" in orca-host | join) [ "$command" = setup ] && { shift; continue; } ;; esac
      [ -z "$link" ] || die "Unexpected argument \"$1\"."
      link="$1"
      shift
      ;;
  esac
done

link="${link#orca-host join }"
if [ -n "$version" ]; then
  version="${version#v}"
  [ "$version" = latest ] || [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "Invalid version \"$version\" (expected: 1.2.3 or latest)."
  [ "$image_set" -eq 1 ] || image="ghcr.io/oldjazjef/orca-host:$version"
  [ "$runner_set" -eq 1 ] || runner_image="ghcr.io/oldjazjef/orca-runner:$version"
fi

usage() { sed -n '2,/^set -euo pipefail/p' "$0" 2> /dev/null | sed '$d' | sed 's/^# \{0,1\}//' || true; }

case "$command" in
  setup | join | run | status | logs | stop) ;;
  help | "") usage; [ "$command" = help ] && exit 0; exit 1 ;;
  *) die "Unknown command \"$command\" (setup, join, run, status, logs, stop)." ;;
esac

is_mac=0
if [ "${ORCA_OS:-$(uname -s)}" = Darwin ]; then is_mac=1; fi

command -v docker > /dev/null 2>&1 || die "Docker is missing. Install a Docker-compatible engine (https://docs.docker.com/engine/install/, on macOS e.g. Docker Desktop, OrbStack or Colima)."
if ! err="$(docker info 2>&1 > /dev/null)"; then
  die "The Docker engine does not answer: $(printf '%s' "$err" | tr '\n' ' ' | cut -c1-300)
Hints: start the engine; on \"permission denied\" add your user to the docker group (sudo usermod -aG docker \$USER, then sign in again)."
fi

config_dir=/var/lib/orca-host
home="${HOME:?HOME is not set}"

# The Docker socket as the daemon sees it, and the group that may use it.
socket=/var/run/docker.sock
case "${DOCKER_HOST:-}" in unix://*) socket="${DOCKER_HOST#unix://}" ;; esac
if [ "$is_mac" -eq 1 ]; then
  # Docker Desktop, OrbStack, Colima: inside the VM the socket is /var/run/docker.sock (root:root).
  socket=/var/run/docker.sock
  user=1000:1000
  socket_gid=0
else
  user="$(id -u):$(id -g)"
  socket_gid="$(stat -c %g "$socket" 2> /dev/null || echo 0)"
fi

gh_config="${GH_CONFIG_DIR:-$home/.config/gh}"

host_args() {
  local entry
  args=(--user "$user" --group-add "$socket_gid" -e "HOME=$home" -v "$socket:/var/run/docker.sock" -v "$config_dir:$config_dir")
  # Of these, orca-host passes only Claude/Codex (filtered) on to the runners, and .ssh, .git-credentials and the gh login
  # only to the git sidecar, never to the agent's container. orca-host reads .gitconfig only for user.name and user.email.
  for entry in .claude .claude.json .codex .gitconfig .git-credentials .ssh; do
    if [ -e "$home/$entry" ]; then args+=(-v "$home/$entry:$home/$entry:ro"); fi
  done
  if [ -d "$gh_config" ]; then args+=(-v "$gh_config:$gh_config:ro" -e "GH_CONFIG_DIR=$gh_config"); fi
  if docker network ls --format '{{.Name}}' | grep -qx "$network"; then args+=(--network "$network"); fi
}

check_gh_login() {
  if [ ! -f "$gh_config/hosts.yml" ]; then
    echo "Warning: no gh login found ($gh_config/hosts.yml). For private repositories and pull requests: gh auth login" >&2
  elif ! grep -q "oauth_token:" "$gh_config/hosts.yml"; then
    echo "Warning: gh keeps the token in the system keyring; runners cannot see it. Run once: gh auth login --insecure-storage" >&2
  fi
}

# Pulls a published image (name with a registry/owner part) if missing; local development images (orca-host) are left alone.
pull_published() {
  [ -n "$1" ] || return 0
  case "$1" in */*) ;; *) return 0 ;; esac
  # A versioned image that is already there (pulled before or loaded from the release file) is kept.
  case "$1" in *:latest) ;; *) docker image inspect "$1" > /dev/null 2>&1 && return 0 ;; esac
  echo "Pulling $1 ..."
  docker pull "$1" || die "$1 could not be pulled. Without internet access: docker load -i orca-host-images-<version>.tar.gz (from the release)."
}

# If the instance runs on this machine (Compose network present), the host container reaches it as http://server:3000.
convert_link() {
  local l="$1"
  if [[ "$l" =~ ^https?://(localhost|127\.0\.0\.1)(:[0-9]+)?/(.*)$ ]] && docker network ls --format '{{.Name}}' | grep -qx "$network"; then
    l="http://server:3000/${BASH_REMATCH[3]}"
    echo "The instance runs on this machine: using $l" >&2
  fi
  printf '%s' "$l"
}

do_join() {
  [ -n "$link" ] || die "Please give the join link (web: Workspace > Hosts > create the join command)."
  check_gh_login
  local target
  target="$(convert_link "$link")"
  # The folder belongs to root on the daemon's side; orca-host runs as $user.
  docker run --rm --entrypoint sh -v "$config_dir:/d" "$image" -c "chown ${user} /d"
  host_args
  local image_args=()
  if [ -n "$runner_image" ]; then image_args=(--image "$runner_image"); fi
  docker run --rm "${args[@]}" "$image" join "$target" --name "$name" ${image_args[@]+"${image_args[@]}"} ${security_opts[@]+"${security_opts[@]}"}
}

do_run() {
  if docker ps -a --format '{{.Names}}' | grep -qx orca-host; then docker rm -f orca-host > /dev/null; fi
  host_args
  docker run -d --name orca-host --restart unless-stopped "${args[@]}" "$image" run > /dev/null
}

case "$command" in
  setup)
    pull_published "$image"
    pull_published "$runner_image"
    do_join
    do_run
    echo
    echo "orca-host is running (container orca-host, restarts with Docker). Status: docker exec orca-host orca-host status"
    ;;
  join) do_join ;;
  run) check_gh_login; do_run; echo "orca-host is running (container orca-host)." ;;
  status) docker exec orca-host orca-host status ;;
  logs) docker logs -f orca-host ;;
  stop) docker rm -f orca-host ;;
esac
