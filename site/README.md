# Project website

Static landing page for hello-orca, published with GitHub Pages by [`.github/workflows/pages.yml`](../.github/workflows/pages.yml)
(on a push to `main` that touches `site/`, `docs/screenshots/` or `assets/brand/`, or by hand).

| File | Purpose |
| --- | --- |
| `src/config.ts` | **Central settings**: repository, app store links (Google Play, App Store; `null` shows "Coming soon") and the legal contact (`legal`; `null` shows a yellow placeholder on the legal pages, `''` leaves the line out). |
| `src/i18n.ts` | Texts in English (default) and German. German is typed against the English keys, so a missing key fails the build. |
| `src/main.ts` | Language switch (`?lang=de`, saved choice, browser language), store badges, download links from the latest GitHub release, screenshot lightbox. |
| `pages/*.html` | Home page, privacy policy, imprint, terms, support, account deletion, 404. Short texts use `data-i18n="key"`; legal texts are written out per language in `data-lang-only="en"` / `"de"` blocks. |
| `partials/*.html` | Shared head, header, footer, contact block; a page line `<!-- include: name -->` is replaced by the build. |
| `styles.css` | Styles. |
| `build.sh` | Compiles the TypeScript, resolves includes and assembles `site/dist` with logo (`assets/brand/`), screenshots (`docs/screenshots/`), `sitemap.xml` and `robots.txt` (`SITE_URL` sets the public address). |

Download buttons point to the files of the latest release (`Orca-Setup-*.exe`, `Orca-Server-Setup-*.exe`,
`orca-server-install.sh`, `Orca-*.apk`); if the GitHub API can't be reached, they open the release page.

Local preview:

```sh
site/build.sh
python3 -m http.server -d site/dist 8080   # then open http://localhost:8080
```

To add the store links, set `googlePlay` / `appStore` in `src/config.ts` and push to `main`.

Store URLs and the answers for the privacy forms of Google Play and the App Store: [docs/store-listing.md](../docs/store-listing.md).
