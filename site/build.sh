#!/usr/bin/env bash
# Builds the project website into site/dist: compiles src/*.ts and copies the page, styles, logo and screenshots.
# Usage: site/build.sh   (needs Node.js; TypeScript is fetched by npx if not installed)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(dirname "$here")"
out="$here/dist"
rm -rf "$out"
npx --yes -p typescript@5.9.3 tsc -p "$here/tsconfig.json"
mkdir -p "$out/assets/screenshots"
cp "$here/index.html" "$here/styles.css" "$out/"
cp "$root/assets/brand/orca-icon.svg" "$root/assets/brand/orca-icon-1024.png" "$out/assets/"
cp "$root"/docs/screenshots/*.png "$out/assets/screenshots/"
touch "$out/.nojekyll"
echo "Built $out"
