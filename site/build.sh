#!/usr/bin/env bash
# Builds the project website into site/dist: compiles src/*.ts, resolves the <!-- include: name --> lines of
# pages/*.html with partials/<name>.html, copies styles, logo and screenshots, and writes sitemap.xml and robots.txt.
# Usage: site/build.sh   (needs Node.js; TypeScript is fetched by npx if not installed)
# SITE_URL: public address of the site, default https://oldjazjef.github.io/hello-orca/
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(dirname "$here")"
out="$here/dist"
site_url="${SITE_URL:-https://oldjazjef.github.io/hello-orca/}"
site_url="${site_url%/}/"
base_path="/${site_url#*://*/}"

rm -rf "$out"
npx --yes -p typescript@5.9.3 tsc -p "$here/tsconfig.json"
mkdir -p "$out/assets/screenshots"

for page in "$here"/pages/*.html; do
  name="$(basename "$page")"
  while IFS= read -r line || [[ -n "$line" ]]; do
    if [[ "$line" =~ ^[[:space:]]*\<\!--\ include:\ ([a-z-]+)\ --\>[[:space:]]*$ ]]; then
      partial="$here/partials/${BASH_REMATCH[1]}.html"
      [[ -f "$partial" ]] || { echo "$name: unknown include ${BASH_REMATCH[1]}" >&2; exit 1; }
      cat "$partial"
    else
      printf '%s\n' "${line//\{\{BASE_PATH\}\}/$base_path}"
    fi
  done < "$page" > "$out/$name"
done

cp "$here/styles.css" "$out/"
cp "$root/assets/brand/orca-icon.svg" "$root/assets/brand/orca-icon-1024.png" "$out/assets/"
cp "$root"/docs/screenshots/*.png "$out/assets/screenshots/"
touch "$out/.nojekyll"

# Sitemap: every page except 404, with the German version (?lang=de) as alternate.
{
  echo '<?xml version="1.0" encoding="UTF-8"?>'
  echo '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">'
  for page in "$here"/pages/*.html; do
    name="$(basename "$page")"
    [[ "$name" == 404.html ]] && continue
    path="$name"; [[ "$name" == index.html ]] && path=""
    loc="$site_url$path"
    echo "  <url>"
    echo "    <loc>$loc</loc>"
    echo "    <lastmod>$(git -C "$root" log -1 --format=%cs -- "$page" 2>/dev/null || date +%F)</lastmod>"
    echo "    <xhtml:link rel=\"alternate\" hreflang=\"en\" href=\"$loc\"/>"
    echo "    <xhtml:link rel=\"alternate\" hreflang=\"de\" href=\"$loc?lang=de\"/>"
    echo "  </url>"
  done
  echo '</urlset>'
} > "$out/sitemap.xml"
sed -i 's#<lastmod></lastmod>#<lastmod>'"$(date +%F)"'</lastmod>#' "$out/sitemap.xml"

printf 'User-agent: *\nAllow: /\n\nSitemap: %ssitemap.xml\n' "$site_url" > "$out/robots.txt"
echo "Built $out"
