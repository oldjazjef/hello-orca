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
# systemctl: nur protokollieren. docker: protokollieren und «load», «image inspect» und «compose config --images» nachbilden;
# die Version eines geladenen Images steht im Dateinamen (orca-server-image-<version>.tar.gz).
cat > "$tmp/stub/systemctl" << 'STUB'
#!/bin/sh
echo "systemctl $*" >> "$STUBLOG"
exit 0
STUB
cat > "$tmp/stub/docker" << 'STUB'
#!/bin/sh
echo "docker $*" >> "$STUBLOG"
case "$1" in
  login) echo "FEHLER: docker login darf nicht aufgerufen werden" >> "$STUBLOG.fail" ;;
  load)
    v="$(basename "$3" | sed -n 's/^orca-server-image-\(.*\)\.tar\(\.gz\)\{0,1\}$/\1/p')"
    if [ -z "$v" ]; then echo "Loaded image: ghcr.io/test/orca-host:9.9.9"; exit 0; fi
    echo "ghcr.io/test/orca-server:$v" >> "$STUBLOG.images"
    echo "Loaded image: ghcr.io/test/orca-server:$v"
    ;;
  volume)
    # volume inspect: keine bestehende Datenbank (frische Installation)
    exit 1
    ;;
  image)
    # image inspect <name>: vorhanden, wenn zuvor geladen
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
chmod +x "$tmp/stub/docker" "$tmp/stub/systemctl"
export STUBLOG="$tmp/log" ORCA_INSTALL_DIR="$tmp/opt" ORCA_BIN_DIR="$tmp/bin" ORCA_SYSTEMD_DIR="$tmp/sd" ORCA_SKIP_ROOT_CHECK=1
export PATH="$tmp/stub:$PATH"

"$here/build.sh" "$bundle" "$version" "$tmp/install.sh"
installer="$tmp/install.sh"
mkdir "$tmp/dl"
img="$tmp/dl/orca-server-image-$version.tar.gz"
img2="$tmp/dl/orca-server-image-1.9.9.tar.gz"
echo "attrappe" > "$img"
echo "attrappe" > "$img2"
echo "attrappe" > "$tmp/dl/orca-host-images-$version.tar.gz"

echo "--- Neuinstallation mit --image-file"
bash "$installer" --yes --url orca.example.ch --tls auto --http-port 8080 --image-file "$img" < /dev/null
grep -q "^ORCA_VERSION=$version$" "$tmp/opt/.env" || fail "ORCA_VERSION"
grep -q "^ORCA_PUBLIC_URL=orca.example.ch$" "$tmp/opt/.env" || fail "ORCA_PUBLIC_URL"
grep -q "^ORCA_TLS_MODE=auto$" "$tmp/opt/.env" || fail "ORCA_TLS_MODE"
grep -q "^ORCA_HTTP_PORT=8080$" "$tmp/opt/.env" || fail "ORCA_HTTP_PORT"
grep -q "^docker load -i $img$" "$tmp/log" || fail "docker load mit der Image-Datei"
if grep -q "docker pull\|compose.* pull\|docker login" "$tmp/log"; then fail "Registry-Zugriff im Ablauf"; fi
[ ! -e "$tmp/log.fail" ] || fail "docker login aufgerufen"
grep -q "^    pull_policy: never$" "$tmp/opt/docker-compose.yml" || fail "pull_policy: never fehlt in der Compose-Datei"
grep -q "systemctl enable --now orca-server.service" "$tmp/log" || fail "systemctl enable"
grep -q "^Type=oneshot$" "$tmp/sd/orca-server.service" || fail "Unit"
grep -q "^RemainAfterExit=yes$" "$tmp/sd/orca-server.service" || fail "Unit RemainAfterExit"
grep -q "^Requires=docker.service$" "$tmp/sd/orca-server.service" || fail "Unit Requires"
[ "$(readlink "$tmp/bin/orca-server")" = "$tmp/opt/orca-server.sh" ] || fail "Symlink"
"$tmp/bin/orca-server" status | grep -q "Version: $version" || fail "orca-server über den Symlink"
pw_before="$(grep '^POSTGRES_PASSWORD=' "$tmp/opt/.env")"
grep -Eq "^ORCA_SETUP_TOKEN=[0-9a-f]{32,}$" "$tmp/opt/.env" || fail "Setup-Code fehlt oder ist zu kurz"
token_before="$(grep '^ORCA_SETUP_TOKEN=' "$tmp/opt/.env")"
"$tmp/bin/orca-server" setup-code | grep -q "${token_before#ORCA_SETUP_TOKEN=}" || fail "setup-code zeigt den Code nicht"

echo "--- Upgrade mit neuer Image-Datei (Version aus der Datei)"
bash "$installer" --yes --image-file "$img2" < /dev/null
grep -q "^ORCA_VERSION=1.9.9$" "$tmp/opt/.env" || fail "Upgrade: ORCA_VERSION"
grep -q "^ORCA_PUBLIC_URL=orca.example.ch$" "$tmp/opt/.env" || fail "Upgrade: .env geändert"
[ "$pw_before" = "$(grep '^POSTGRES_PASSWORD=' "$tmp/opt/.env")" ] || fail "Upgrade: Passwort geändert"
[ "$token_before" = "$(grep '^ORCA_SETUP_TOKEN=' "$tmp/opt/.env")" ] || fail "Upgrade: Setup-Code geändert"

echo "--- Skript: update <pfad>, load und start"
"$tmp/bin/orca-server" update "$img" > /dev/null
grep -q "^ORCA_VERSION=$version$" "$tmp/opt/.env" || fail "update <pfad>: ORCA_VERSION"
out="$("$tmp/bin/orca-server" load "$img2" 2>&1 || true)"
grep -q "Die Datei enthält Version 1.9.9, installiert (ORCA_VERSION) ist $version" <<< "$out" || fail "load: Versionskonflikt nicht gemeldet ($out)"
if "$tmp/bin/orca-server" update 2> /dev/null < /dev/null; then fail "update ohne Pfad im Ordner ohne Image-Datei akzeptiert"; fi
if "$tmp/bin/orca-server" load "$tmp/dl/orca-host-images-$version.tar.gz" 2> /dev/null; then fail "Host-Image-Datei als Server-Image akzeptiert"; fi
if "$tmp/bin/orca-server" load "$tmp/gibt-es-nicht.tar.gz" 2> /dev/null; then fail "fehlende Datei akzeptiert"; fi
: > "$tmp/log.images"
out="$("$tmp/bin/orca-server" start 2>&1 || true)"
grep -q "Das Server-Image ghcr.io/test/orca-server:$version fehlt" <<< "$out" || fail "start ohne Image: keine klare Meldung ($out)"
grep -q "orca-server.sh load <pfad>" <<< "$out" || fail "start ohne Image: kein Hinweis auf load"
if grep -q "up -d" <(tail -n 3 "$tmp/log"); then fail "start ohne Image rief compose up auf"; fi

echo "--- Automatische Erkennung neben dem Installer"
cp "$installer" "$tmp/dl/install.sh"
rm "$img2"
(cd "$tmp" && bash "$tmp/dl/install.sh" --yes < /dev/null)
grep -q "^ORCA_VERSION=$version$" "$tmp/opt/.env" || fail "Auto-Erkennung neben dem Installer"
rm "$tmp/dl/install.sh"

echo "attrappe" > "$img2"
echo "--- Ungültige Eingaben"
if bash "$installer" --yes --url 'a b' --image-file "$img" < /dev/null 2> /dev/null; then fail "Hostname mit Leerzeichen akzeptiert"; fi
if bash "$installer" --yes --http-port 70000 --image-file "$img" < /dev/null 2> /dev/null; then fail "Port 70000 akzeptiert"; fi
if bash "$installer" --yes --image-file "$tmp/gibt-es-nicht.tar.gz" < /dev/null 2> /dev/null; then fail "fehlende Image-Datei akzeptiert"; fi
if bash "$installer" --yes --image-file "$img" --version 4.5.6 < /dev/null 2> /dev/null; then fail "Versionskonflikt Datei/--version akzeptiert"; fi
if bash "$installer" --yes --ghcr-user bob < /dev/null 2> /dev/null; then fail "Option --ghcr-user existiert noch"; fi

echo "--- Deinstallation (Daten behalten)"
bash "$installer" --uninstall < /dev/null
[ ! -e "$tmp/sd/orca-server.service" ] || fail "Unit nicht entfernt"
[ ! -e "$tmp/bin/orca-server" ] || fail "Symlink nicht entfernt"
[ -f "$tmp/opt/.env" ] || fail ".env weg"
echo "--- Deinstallation (--purge)"
bash "$installer" --uninstall --purge --yes < /dev/null
[ ! -e "$tmp/opt" ] || fail "Ordner nicht gelöscht"
echo "Linux-Installer: alle Prüfungen bestanden."
