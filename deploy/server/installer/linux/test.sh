#!/usr/bin/env bash
# Test of the installer (Linux and macOS mode) with docker, systemctl and launchctl stubs in a temp folder (does not
# change the system). Runs on Linux and on macOS (bash 3.2).
#
#   test.sh <bundle-folder> [version]
set -euo pipefail

bundle="${1:?Bundle folder missing}"
version="${2:-1.2.3}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "${tmp:?}"' EXIT

fail() {
  echo "FAILURE: $*" >&2
  exit 1
}

mkdir "$tmp/stub"
# systemctl: only log. docker: log and imitate "load", "image inspect" and "compose config --images";
# the version of a loaded image is in the file name (orca-server-image-<version>.tar.gz).
cat > "$tmp/stub/systemctl" << 'STUB'
#!/bin/sh
echo "systemctl $*" >> "$STUBLOG"
exit 0
STUB
cat > "$tmp/stub/launchctl" << 'STUB'
#!/bin/sh
echo "launchctl $*" >> "$STUBLOG"
exit 0
STUB
cat > "$tmp/stub/docker" << 'STUB'
#!/bin/sh
echo "docker $*" >> "$STUBLOG"
case "$1" in
  login) echo "FAILURE: docker login must not be called" >> "$STUBLOG.fail" ;;
  load)
    v="$(basename "$3" | sed -n 's/^orca-server-image-\(.*\)\.tar\(\.gz\)\{0,1\}$/\1/p')"
    if [ -z "$v" ]; then echo "Loaded image: ghcr.io/test/orca-host:9.9.9"; exit 0; fi
    echo "ghcr.io/test/orca-server:$v" >> "$STUBLOG.images"
    echo "Loaded image: ghcr.io/test/orca-server:$v"
    ;;
  volume)
    # volume inspect: no existing database (fresh installation)
    exit 1
    ;;
  image)
    # image inspect <name>: present if loaded before
    grep -qxF "$3" "$STUBLOG.images" 2> /dev/null || exit 1
    ;;
  compose)
    case "$*" in
      *"config --images"*)
        v="$(sed -n 's/^ORCA_VERSION=//p' .env | tail -n 1)"
        echo "ghcr.io/test/orca-server:$v"
        echo "postgres:17"
        echo "caddy:2"
        ;;
    esac
    ;;
esac
exit 0
STUB
chmod +x "$tmp/stub/docker" "$tmp/stub/systemctl" "$tmp/stub/launchctl"
export STUBLOG="$tmp/log" ORCA_INSTALL_DIR="$tmp/opt" ORCA_BIN_DIR="$tmp/bin" ORCA_SYSTEMD_DIR="$tmp/sd" ORCA_SKIP_ROOT_CHECK=1
# The first part tests the Linux mode, also when the test runs on a Mac.
export ORCA_OS=Linux
export PATH="$tmp/stub:$PATH"

"$here/build.sh" "$bundle" "$version" "$tmp/install.sh"
installer="$tmp/install.sh"
mkdir "$tmp/dl"
img="$tmp/dl/orca-server-image-$version.tar.gz"
img2="$tmp/dl/orca-server-image-1.9.9.tar.gz"
echo "stub" > "$img"
echo "stub" > "$img2"
echo "stub" > "$tmp/dl/orca-host-images-$version.tar.gz"

echo "--- Fresh installation with --image-file"
bash "$installer" --yes --url orca.example.com --tls auto --http-port 8080 --image-file "$img" < /dev/null
grep -q "^ORCA_VERSION=$version$" "$tmp/opt/.env" || fail "ORCA_VERSION"
grep -q "^ORCA_PUBLIC_URL=orca.example.com$" "$tmp/opt/.env" || fail "ORCA_PUBLIC_URL"
grep -q "^ORCA_TLS_MODE=auto$" "$tmp/opt/.env" || fail "ORCA_TLS_MODE"
grep -q "^ORCA_HTTP_PORT=8080$" "$tmp/opt/.env" || fail "ORCA_HTTP_PORT"
grep -q "^docker load -i $img$" "$tmp/log" || fail "docker load with the image file"
if grep -q "docker pull\|compose.* pull\|docker login" "$tmp/log"; then fail "Registry access in the flow"; fi
[ ! -e "$tmp/log.fail" ] || fail "docker login called"
grep -q "^    pull_policy: never$" "$tmp/opt/docker-compose.yml" || fail "pull_policy: never missing in the compose file"
grep -q "systemctl enable --now orca-server.service" "$tmp/log" || fail "systemctl enable"
grep -q "^Type=oneshot$" "$tmp/sd/orca-server.service" || fail "Unit"
grep -q "^RemainAfterExit=yes$" "$tmp/sd/orca-server.service" || fail "Unit RemainAfterExit"
grep -q "^Requires=docker.service$" "$tmp/sd/orca-server.service" || fail "Unit Requires"
[ "$(readlink "$tmp/bin/orca-server")" = "$tmp/opt/orca-server.sh" ] || fail "Symlink"
"$tmp/bin/orca-server" status | grep -q "Version: $version" || fail "orca-server via the symlink"
pw_before="$(grep '^POSTGRES_PASSWORD=' "$tmp/opt/.env")"
grep -Eq "^ORCA_SETUP_TOKEN=[0-9a-f]{32,}$" "$tmp/opt/.env" || fail "Setup code missing or too short"
token_before="$(grep '^ORCA_SETUP_TOKEN=' "$tmp/opt/.env")"
"$tmp/bin/orca-server" setup-code | grep -q "${token_before#ORCA_SETUP_TOKEN=}" || fail "setup-code does not show the code"

echo "--- Upgrade with a new image file (version from the file)"
bash "$installer" --yes --image-file "$img2" < /dev/null
grep -q "^ORCA_VERSION=1.9.9$" "$tmp/opt/.env" || fail "Upgrade: ORCA_VERSION"
grep -q "^ORCA_PUBLIC_URL=orca.example.com$" "$tmp/opt/.env" || fail "Upgrade: .env changed"
[ "$pw_before" = "$(grep '^POSTGRES_PASSWORD=' "$tmp/opt/.env")" ] || fail "Upgrade: password changed"
[ "$token_before" = "$(grep '^ORCA_SETUP_TOKEN=' "$tmp/opt/.env")" ] || fail "Upgrade: setup code changed"

echo "--- Script: update <path>, load and start"
"$tmp/bin/orca-server" update "$img" > /dev/null
grep -q "^ORCA_VERSION=$version$" "$tmp/opt/.env" || fail "update <path>: ORCA_VERSION"
out="$("$tmp/bin/orca-server" load "$img2" 2>&1 || true)"
grep -q "The file contains version 1.9.9, the installed one (ORCA_VERSION) is $version" <<< "$out" || fail "load: version conflict not reported ($out)"
if "$tmp/bin/orca-server" update 2> /dev/null < /dev/null; then fail "update without a path accepted in a folder without an image file"; fi
if "$tmp/bin/orca-server" load "$tmp/dl/orca-host-images-$version.tar.gz" 2> /dev/null; then fail "host image file accepted as a server image"; fi
if "$tmp/bin/orca-server" load "$tmp/does-not-exist.tar.gz" 2> /dev/null; then fail "missing file accepted"; fi
: > "$tmp/log.images"
out="$("$tmp/bin/orca-server" start 2>&1 || true)"
grep -q "The server image ghcr.io/test/orca-server:$version is missing" <<< "$out" || fail "start without an image: no clear message ($out)"
grep -q "orca-server.sh load <path>" <<< "$out" || fail "start without an image: no hint about load"
if grep -q "up -d" <(tail -n 3 "$tmp/log"); then fail "start without an image called compose up"; fi

echo "--- Automatic detection next to the installer"
cp "$installer" "$tmp/dl/install.sh"
rm "$img2"
(cd "$tmp" && bash "$tmp/dl/install.sh" --yes < /dev/null)
grep -q "^ORCA_VERSION=$version$" "$tmp/opt/.env" || fail "Auto-detection next to the installer"
rm "$tmp/dl/install.sh"

echo "stub" > "$img2"
echo "--- Invalid inputs"
if bash "$installer" --yes --url 'a b' --image-file "$img" < /dev/null 2> /dev/null; then fail "hostname with a space accepted"; fi
if bash "$installer" --yes --http-port 70000 --image-file "$img" < /dev/null 2> /dev/null; then fail "Port 70000 akzeptiert"; fi
if bash "$installer" --yes --image-file "$tmp/does-not-exist.tar.gz" < /dev/null 2> /dev/null; then fail "missing image file accepted"; fi
if bash "$installer" --yes --image-file "$img" --version 4.5.6 < /dev/null 2> /dev/null; then fail "version conflict file/--version accepted"; fi
if bash "$installer" --yes --ghcr-user bob < /dev/null 2> /dev/null; then fail "option --ghcr-user still exists"; fi

echo "--- Uninstall (keep data)"
bash "$installer" --uninstall < /dev/null
[ ! -e "$tmp/sd/orca-server.service" ] || fail "unit not removed"
[ ! -e "$tmp/bin/orca-server" ] || fail "symlink not removed"
[ -f "$tmp/opt/.env" ] || fail ".env gone"
echo "--- Uninstall (--purge)"
bash "$installer" --uninstall --purge --yes < /dev/null
[ ! -e "$tmp/opt" ] || fail "folder not deleted"

echo "--- macOS mode: install (folder with a space), LaunchAgent, autostart, uninstall"
mac_dir="$tmp/Library/Application Support/hello-orca-server"
export ORCA_OS=Darwin ORCA_INSTALL_DIR="$mac_dir" ORCA_BIN_DIR="$tmp/macbin" ORCA_LAUNCHD_DIR="$tmp/LaunchAgents" ORCA_SYSTEMD_DIR="$tmp/sd-mac"
: > "$tmp/log"
bash "$installer" --yes --image-file "$img" < /dev/null
plist="$tmp/LaunchAgents/ch.orca.server.plist"
[ -f "$plist" ] || fail "macOS: LaunchAgent missing"
grep -q "<string>$mac_dir/orca-server.sh</string>" "$plist" || fail "macOS: LaunchAgent does not point to orca-server.sh"
grep -q "<string>autostart</string>" "$plist" || fail "macOS: LaunchAgent without autostart"
grep -q "<key>RunAtLoad</key>" "$plist" || fail "macOS: LaunchAgent without RunAtLoad"
if command -v plutil > /dev/null 2>&1; then plutil -lint "$plist" || fail "macOS: plist invalid"; fi
grep -q "^launchctl bootstrap gui/$(id -u) $plist$" "$tmp/log" || fail "macOS: launchctl bootstrap missing"
[ ! -e "$tmp/sd-mac" ] || fail "macOS: systemd folder created"
if grep -q "^systemctl" "$tmp/log"; then fail "macOS: systemctl called"; fi
grep -q "^ORCA_VERSION=$version$" "$mac_dir/.env" || fail "macOS: ORCA_VERSION"
[ "$(readlink "$tmp/macbin/orca-server")" = "$mac_dir/orca-server.sh" ] || fail "macOS: symlink"
"$tmp/macbin/orca-server" status | grep -q "Version: $version" || fail "macOS: orca-server via the symlink"
: > "$tmp/log"
"$tmp/macbin/orca-server" autostart || fail "macOS: autostart failed"
grep -q "compose --env-file .env up -d" "$tmp/log" || fail "macOS: autostart did not start the stack"
bash "$installer" --uninstall < /dev/null
[ ! -e "$plist" ] || fail "macOS: LaunchAgent not removed"
grep -q "^launchctl bootout gui/$(id -u)/ch.orca.server$" "$tmp/log" || fail "macOS: launchctl bootout missing"
[ ! -e "$tmp/macbin/orca-server" ] || fail "macOS: symlink not removed"
[ -f "$mac_dir/.env" ] || fail "macOS: .env gone"
bash "$installer" --uninstall --purge --yes < /dev/null
[ ! -e "$mac_dir" ] || fail "macOS: folder not deleted"

echo "Installer (Linux and macOS mode): all checks passed."
