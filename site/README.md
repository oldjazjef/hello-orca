# Project website

Static landing page for hello-orca, published with GitHub Pages by [`.github/workflows/pages.yml`](../.github/workflows/pages.yml)
(on a push to `main` that touches `site/`, `docs/screenshots/` or `assets/brand/`, or by hand).

| File | Purpose |
| --- | --- |
| `src/config.ts` | **Central settings**: repository and the app store links (Google Play, App Store). `null` shows the badge as "Coming soon". |
| `src/i18n.ts` | Texts in English (default) and German. German is typed against the English keys, so a missing key fails the build. |
| `src/main.ts` | Language switch (`?lang=de`, saved choice, browser language), store badges, download links from the latest GitHub release, screenshot lightbox. |
| `index.html`, `styles.css` | Page and styles; elements with `data-i18n="key"` get their text from `src/i18n.ts`. |
| `build.sh` | Compiles the TypeScript and assembles `site/dist` with the logo (`assets/brand/`) and screenshots (`docs/screenshots/`). |

Download buttons point to the files of the latest release (`Orca-Setup-*.exe`, `Orca-Server-Setup-*.exe`,
`orca-server-install.sh`, `Orca-*.apk`); if the GitHub API can't be reached, they open the release page.

Local preview:

```sh
site/build.sh
python3 -m http.server -d site/dist 8080   # then open http://localhost:8080
```

To add the store links, set `googlePlay` / `appStore` in `src/config.ts` and push to `main`.
