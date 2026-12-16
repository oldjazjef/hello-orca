#!/usr/bin/env bash
# Builds orca-server-install.sh: the installer with an embedded bundle (base64-encoded tar.gz after __ORCA_PAYLOAD__).
#
#   build.sh <bundle-folder> <version> <output-file>
#
# <bundle-folder> is the fully assembled content (docker-compose.yml, Caddyfile, orca-server.sh, ...);
# it is archived without the folder name. The version (1.2.3) is written into the installer.
set -euo pipefail

bundle="${1:?Bundle folder missing}"
version="${2:?Version missing}"
out="${3:?Output file missing}"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "Invalid version: $version" >&2; exit 1; }
[ -f "$bundle/orca-server.sh" ] || { echo "No bundle in $bundle" >&2; exit 1; }
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

{
  sed "s/^ORCA_INSTALLER_VERSION=\"@VERSION@\"$/ORCA_INSTALLER_VERSION=\"$version\"/" "$here/orca-server-install.sh"
  echo "__ORCA_PAYLOAD__"
  tar -czf - -C "$bundle" --exclude=.env . | base64
} > "$out"
grep -q "^ORCA_INSTALLER_VERSION=\"$version\"$" "$out" || { echo "Version not entered." >&2; exit 1; }
chmod +x "$out"
