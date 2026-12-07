#!/usr/bin/env bash
# Test des Linux-Installers mit Docker- und systemctl-Attrappen in einem Temp-Ordner (ändert das System nicht).
#
#   test.sh <bundle-ordner> [version]
set -euo pipefail

bundle="${1:?Bundle-Ordner fehlt}"
version="${2:-1.2.3}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "${tmp:?}"' EXIT

fail() {
  echo "FEHLER: $*" >&2
  exit 1
}

mkdir "$tmp/stub"
for cmd in docker systemctl; do
  cat > "$tmp/stub/$cmd" << 'STUB'
#!/bin/sh
echo "$(basename "$0") $*" >> "$STUBLOG"
if [ "$(basename "$0")" = docker ] && [ "$1" = login ]; then echo "stdin-token=$(cat)" >> "$STUBLOG"; fi
exit 0
STUB
  chmod +x "$tmp/stub/$cmd"
done
export STUBLOG="$tmp/log" ORCA_INSTALL_DIR="$tmp/opt" ORCA_BIN_DIR="$tmp/bin" ORCA_SYSTEMD_DIR="$tmp/sd" ORCA_SKIP_ROOT_CHECK=1
export PATH="$tmp/stub:$PATH"

"$here/build.sh" "$bundle" "$version" "$tmp/install.sh"
installer="$tmp/install.sh"

echo "--- Neuinstallation"
ORCA_GHCR_TOKEN=geheim123 bash "$installer" --yes --url orca.example.ch --tls auto --http-port 8080 --ghcr-user alice < /dev/null
grep -q "^ORCA_VERSION=$version$" "$tmp/opt/.env" || fail "ORCA_VERSION"
grep -q "^ORCA_PUBLIC_URL=orca.example.ch$" "$tmp/opt/.env" || fail "ORCA_PUBLIC_URL"
grep -q "^ORCA_TLS_MODE=auto$" "$tmp/opt/.env" || fail "ORCA_TLS_MODE"
grep -q "^ORCA_HTTP_PORT=8080$" "$tmp/opt/.env" || fail "ORCA_HTTP_PORT"
grep -q "^stdin-token=geheim123$" "$tmp/log" || fail "Token kam nicht über die Standardeingabe"
grep -q "docker login ghcr.io -u alice --password-stdin" "$tmp/log" || fail "docker login"
if grep -rq geheim123 "$tmp/opt" "$tmp/sd"; then fail "Token liegt auf der Platte"; fi
if grep -q "geheim123" <(grep -v '^stdin-token=' "$tmp/log"); then fail "Token in einer Kommandozeile"; fi
grep -q "systemctl enable --now orca-server.service" "$tmp/log" || fail "systemctl enable"
grep -q "^Type=oneshot$" "$tmp/sd/orca-server.service" || fail "Unit"
grep -q "^RemainAfterExit=yes$" "$tmp/sd/orca-server.service" || fail "Unit RemainAfterExit"
grep -q "^Requires=docker.service$" "$tmp/sd/orca-server.service" || fail "Unit Requires"
[ "$(readlink "$tmp/bin/orca-server")" = "$tmp/opt/orca-server.sh" ] || fail "Symlink"
"$tmp/bin/orca-server" status | grep -q "Version: $version" || fail "orca-server über den Symlink"
pw_before="$(grep '^POSTGRES_PASSWORD=' "$tmp/opt/.env")"

echo "--- Upgrade"
bash "$installer" --yes --version 1.9.9 < /dev/null
grep -q "^ORCA_VERSION=1.9.9$" "$tmp/opt/.env" || fail "Upgrade: ORCA_VERSION"
grep -q "^ORCA_PUBLIC_URL=orca.example.ch$" "$tmp/opt/.env" || fail "Upgrade: .env geändert"
[ "$pw_before" = "$(grep '^POSTGRES_PASSWORD=' "$tmp/opt/.env")" ] || fail "Upgrade: Passwort geändert"

echo "--- Ungültige Eingaben"
if bash "$installer" --yes --url 'a b' < /dev/null 2> /dev/null; then fail "Hostname mit Leerzeichen akzeptiert"; fi
if bash "$installer" --yes --http-port 70000 < /dev/null 2> /dev/null; then fail "Port 70000 akzeptiert"; fi
if bash "$installer" --yes --ghcr-user bob < /dev/null 2> /dev/null; then fail "Benutzer ohne Token akzeptiert"; fi

echo "--- Deinstallation (Daten behalten)"
bash "$installer" --uninstall < /dev/null
[ ! -e "$tmp/sd/orca-server.service" ] || fail "Unit nicht entfernt"
[ ! -e "$tmp/bin/orca-server" ] || fail "Symlink nicht entfernt"
[ -f "$tmp/opt/.env" ] || fail ".env weg"
echo "--- Deinstallation (--purge)"
bash "$installer" --uninstall --purge --yes < /dev/null
[ ! -e "$tmp/opt" ] || fail "Ordner nicht gelöscht"
echo "Linux-Installer: alle Prüfungen bestanden."
