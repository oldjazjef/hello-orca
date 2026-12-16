# hello-orca logo

An orca bent into an "O": dorsal fin on top, eye patch and light belly near the head, tail fin at the bottom.

| File | Purpose |
| --- | --- |
| `orca-icon.svg` | App icon with rounded background (favicon, desktop, web header) |
| `orca-icon-square.svg` | Full-bleed without rounding, for platforms that mask themselves (iOS, maskable web icons) |
| `orca-mark.svg` | The mark only, transparent background, for light surfaces |
| `orca-icon-1024.png` | Raster master, 1024 px |

Colors: gradient `#3fc1d6` → `#1572a1`, orca `#0f1720`, saddle patch `#c9d6df`, white `#ffffff`.

Derived from it:

- Web: `apps/web/public/favicon.svg`, `favicon.ico` (16/32/48), `apple-touch-icon.png`
- Desktop: `apps/desktop/build/icon.ico` (16–256) and `icon.png` (512), in `electron-builder.config.cjs` as `win.icon`
- Flutter: Android `mipmap-*`, iOS `AppIcon.appiconset` (without alpha), macOS `AppIcon.appiconset`, Windows `app_icon.ico`, web icons

Re-rendering works with any SVG renderer (e.g. Chromium/Playwright or Inkscape) at the existing sizes; save iOS icons afterwards without an alpha channel.
