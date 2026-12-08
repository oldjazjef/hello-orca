# hello-orca-Logo

Ein Orca, zum «O» gebogen: Rückenflosse oben, Augenfleck und heller Bauch beim Kopf, Schwanzflosse unten.

| Datei | Zweck |
| --- | --- |
| `orca-icon.svg` | App-Icon mit abgerundetem Hintergrund (Favicon, Desktop, Web-Header) |
| `orca-icon-square.svg` | Vollflächig ohne Rundung, für Plattformen, die selbst maskieren (iOS, maskable Web-Icons) |
| `orca-mark.svg` | Nur das Zeichen, transparenter Hintergrund, für helle Flächen |
| `orca-icon-1024.png` | Raster-Vorlage 1024 px |

Farben: Verlauf `#3fc1d6` → `#1572a1`, Orca `#0f1720`, Sattelfleck `#c9d6df`, Weiss `#ffffff`.

Abgeleitet daraus:

- Web: `apps/web/public/favicon.svg`, `favicon.ico` (16/32/48), `apple-touch-icon.png`
- Desktop: `apps/desktop/build/icon.ico` (16–256) und `icon.png` (512), in `electron-builder.config.cjs` als `win.icon`
- Flutter: Android-`mipmap-*`, iOS-`AppIcon.appiconset` (ohne Alpha), macOS-`AppIcon.appiconset`, Windows-`app_icon.ico`, Web-Icons

Neu rendern geht mit jedem SVG-Renderer (z. B. Chromium/Playwright oder Inkscape) in den bestehenden Grössen; iOS-Icons danach ohne Alphakanal speichern.
