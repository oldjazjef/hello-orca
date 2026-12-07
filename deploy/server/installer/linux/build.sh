#!/usr/bin/env bash
# Baut orca-server-install.sh: der Installer mit eingebettetem Bundle (base64-kodiertes tar.gz hinter __ORCA_PAYLOAD__).
#
#   build.sh <bundle-ordner> <version> <ausgabedatei>
#
# <bundle-ordner> ist der fertig zusammengestellte Inhalt (docker-compose.yml, Caddyfile, orca-server.sh, ...);
# er wird ohne den Ordnernamen archiviert. Die Version (1.2.3) wird in den Installer geschrieben.
set -euo pipefail

bundle="${1:?Bundle-Ordner fehlt}"
version="${2:?Version fehlt}"
out="${3:?Ausgabedatei fehlt}"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Ungültige Version: $version" >&2; exit 1; }
[ -f "$bundle/orca-server.sh" ] || { echo "Kein Bundle in $bundle" >&2; exit 1; }
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

{
  sed "s/^ORCA_INSTALLER_VERSION=\"@VERSION@\"$/ORCA_INSTALLER_VERSION=\"$version\"/" "$here/orca-server-install.sh"
  echo "__ORCA_PAYLOAD__"
  tar -czf - -C "$bundle" --exclude=.env . | base64
} > "$out"
grep -q "^ORCA_INSTALLER_VERSION=\"$version\"$" "$out" || { echo "Version nicht eingetragen." >&2; exit 1; }
chmod +x "$out"
