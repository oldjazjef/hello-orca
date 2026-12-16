# hello-orca Desktop

hello-orca Desktop is a Windows and macOS app (Electron; installer via NSIS on Windows, disk image on macOS) for signing in to a hello-orca server without opening the browser. The app is a thin, secure shell: it loads the server address in its own window. The user interface itself is served by the server (`apps/web`).

The app is available in English and German. This project is built with the help of AI.

## Why a thin shell

The hello-orca server, PostgreSQL and the runner containers stay in the Docker Compose stack (see the quick start in the [root README](../../README.md)). Embedding the database in the app would be heavy, and the runners need Docker anyway. The app therefore only contains the window, the settings and the offline view. Anyone without a server can set one up and start it with Docker from within the app (next section).

## Install

### Windows

1. In the GitHub repository open the latest release under **Releases**.
2. Download `Orca-Setup-<version>.exe` from _Assets_ and run it.
3. The app is not signed yet, so Windows SmartScreen shows **Windows protected your PC**. Click **More info** and then **Run anyway**.

### macOS

Requires macOS 12 (Monterey) or later; the disk image is universal (Apple silicon and Intel).

1. Download `Orca-<version>-universal.dmg` from _Assets_ of the latest release and open it.
2. Drag **hello-orca** into the **Applications** folder.
3. The app is not notarized by Apple yet, so macOS blocks the first start (“Apple could not verify …”). Open the app once and close the message, then go to **System Settings → Privacy & Security** and click **Open Anyway** next to the note about hello-orca (on macOS 14 or older: right-click the app → **Open** → **Open**). Alternatively in the Terminal: `xattr -dr com.apple.quarantine /Applications/hello-orca.app`.

The app follows the macOS conventions: it stays in the Dock when the last window is closed (a click on the icon opens it again) and has the usual app and **Window** menus. Data lives in `~/Library/Application Support/Orca Desktop`.

## Updates

The installed app looks for a new release shortly after the start, then every 6 hours; **hello-orca → Check for updates…** checks right away. Nothing is sent about you: the app only reads the public releases of `oldjazjef/hello-orca` on GitHub.

- **Windows:** the app downloads the new version in the background ([electron-updater](https://www.electron.build/auto-update), using `latest.yml` on the release) and offers a restart. Choosing **Later** installs it the next time you quit the app. Versions before the first release with this feature have to be updated once by hand.
- **macOS:** the app is not signed with an Apple Developer ID, and macOS only installs signed updates. The app therefore shows a notice with the download of the new DMG; replace the app in _Applications_ as for the first installation. With a Developer ID signature (see the signing secrets in `.github/workflows/_desktop.yml`) real auto-updates would be possible later (a `zip` target and `latest-mac.yml`).
- `ORCA_DESKTOP_UPDATES=off` in the environment switches the check off. Development runs (`pnpm start`) never check.

## Set up the server

On first start the app asks for the server address:

- Local Docker stack: `http://localhost`
- Your own server: `https://orca.example.com`

The app only keeps the origin of the address (scheme, host and port). Path, query and hash are discarded. `http://` and `https://` are allowed. Without a scheme, `http://` is added.

**Test connection** checks `GET /api/health` of the server. **Save and connect** stores the address in `config.json` in the user profile (on Windows `%APPDATA%\Orca Desktop\config.json`, on macOS `~/Library/Application Support/Orca Desktop/config.json`, during development `Orca Desktop (Entwicklung)`) and loads the server.

The address can be changed later in the menu under **hello-orca → Change server…**.

The environment variable `ORCA_SERVER_URL` takes precedence over the stored address if it is valid. This is handy for tests or a fixed installation.

If the server is not reachable, the app shows the offline view with the address and the technical reason. It offers the buttons **Try again** and **Change server**.

## Local server

Under **hello-orca → Local server…** (or in the offline view via **No server? Start a local server**) the app sets up the same Docker Compose stack as the server bundle (`deploy/server`, see there): server, PostgreSQL 17 and Caddy, project name `hello-orca`. This requires a Docker-compatible engine with Compose v2 and a running daemon (Docker Desktop, Rancher Desktop in dockerd mode, Docker Engine on Linux; on macOS also OrbStack or Colima). An app started from the Finder only gets a minimal `PATH`; on macOS the app therefore also looks for `docker` in the folders of these engines (`/usr/local/bin`, `/opt/homebrew/bin`, `~/.docker/bin`, `~/.orbstack/bin`, `~/.rd/bin`, see `src/local-server/docker-path.ts`). The server image is built for x86-64: on Apple silicon Docker runs it with Rosetta (Docker Desktop: **Settings → General → Use Rosetta for x86_64/amd64 emulation**; OrbStack does this by itself; Colima: `colima start --vz-rosetta`). The page checks this and reports errors; if the daemon does not respond, it shows the error text of `docker info` and the hint to choose the container engine dockerd (moby) in Rancher Desktop (in containerd mode there is no Docker daemon).

- **Install:** the app copies `docker-compose.yml`, `.env.example` and `Caddyfile` (as resources in the package, from `dist/server-bundle` during development) into the folder `server` in the user profile (on Windows `%APPDATA%\Orca Desktop\server`, on macOS `~/Library/Application Support/Orca Desktop/server`) and writes `.env` in the same format as `orca-server.ps1`: random database password with a matching `DATABASE_URL`, `ORCA_PUBLIC_URL`, `ORCA_TLS_MODE`, `ORCA_VERSION`, `ORCA_HTTP_PORT`, `ORCA_HTTPS_PORT`. The scripts of the bundle can manage the same folder. An existing `.env` is never regenerated (the password would no longer match the database); only the settings are adjusted.
- **Settings:** host name (default `localhost`), TLS (`off`, `internal`, `auto`; default `off` for local use), version of the server image (default: the app version, `latest` for development versions such as `0.0.0`; change it to update; set when an image file is loaded) and the ports (default 80 and 443; with a different HTTP port the address is e.g. `http://localhost:8080`). Changes take effect immediately on a running stack (`docker compose up -d`), otherwise on the next start.
- **Offline: load image:** normally the app pulls the server image itself (public on `ghcr.io`, no sign-in, amd64 and arm64). Without internet access the release file `orca-server-image-<version>.tar.gz` works instead: **Choose image file …** opens a file dialog (`*.tar.gz`, `*.tar`), **Load image** runs `docker load -i <file>`.
- **Start / stop / update:** `docker compose up -d` (the app first pulls missing images with `docker pull`: the server image of the set version from GHCR, PostgreSQL and Caddy from Docker Hub; if the server image cannot be pulled, the page points to the image file), `stop`, or **Update from an image file** (offline): the app loads it, sets the version from the image and restarts with `up -d`. The status of the three services (`docker compose ps --format json`) is refreshed every few seconds, and the logs (last 200 lines) can be followed live.
- **Remove:** **Remove containers** (`docker compose down`) keeps the data (volumes). **Delete containers and data …** also removes the volumes and asks for confirmation in a dialog first.
- **Connect to this server:** when the stack is healthy, the app sets its server address to the local server and loads it. The status page of the running server is opened by **hello-orca → Open server status** (`<address>/admin`).
- **Start with the app:** the option (off by default) starts the set-up stack when the app starts. It is stored in `local-server.json` in the user profile.

Docker is started without a shell, with argument lists (working folder = server folder). The page talks to the main process only over the channel `orca:local-server`; requests are validated there with Zod (`src/ipc.ts`), and so are the responses before they are sent.

## Languages

The app shows English or German depending on the system language (`app.getLocale()`): German if it starts with `de`, English otherwise. All user-visible texts (menus, dialogs, renderer pages, error messages) live in `src/i18n/`:

- `en.ts` is the source of all messages; `de.ts` is typed as `Messages`, so the compiler reports missing and extra keys.
- `t(key, params?)` translates a key (typed dot path, `{name}` placeholders). The renderer pages get the messages of the active language from the main process through the preload bridge (`getMessages`) and fill the elements marked with `data-i18n` (text), `data-i18n-placeholder` and `data-i18n-aria-label`; text in `backticks` is shown as code.
- `test/i18n.test.ts` checks that both languages have identical keys and placeholders and no empty strings.

To change or add a text, edit `en.ts` and `de.ts` together. To add a language, add a file typed as `Messages`, register it in `src/i18n/index.ts` and extend `resolveLanguage`.

## Security

- The page of the server runs without access to Node.js (`contextIsolation`, `sandbox`, no `nodeIntegration`).
- The app only loads the origin of the configured server. Other addresses open in the default browser if they use http or https. New windows of the app are not opened.
- Permissions (camera, microphone, location, etc.) are denied. Only notifications and writing to the clipboard are allowed.
- The IPC channels only accept calls from the app's own pages (settings, offline, local server). Inputs are validated with Zod.

## Development

Requirements: Node 22 and pnpm (see the root README).

```bash
pnpm install
pnpm --filter @orca/desktop start      # builds and starts the app from source
pnpm --filter @orca/desktop test       # unit tests (vitest)
pnpm --filter @orca/desktop typecheck
pnpm --filter @orca/desktop lint
```

The source code lives in `src/`. `src/local-server/` contains the management of the local server: `config.ts` (settings, version resolution), `env-file.ts` (read/write `.env`), `compose-status.ts` (evaluating `docker compose ps`), `runner.ts` (the `CommandRunner` interface, replaced in tests), `manager.ts` (operations) and `handler.ts` (requests from the page). `src/config.ts`, `src/navigation.ts` and `src/server-check.ts` are pure logic and covered by tests. `src/i18n/` holds the messages. `src/renderer/` contains the settings, offline and "Local server" pages as classic scripts; `scripts/copy-static.mjs` copies the HTML and CSS files to `dist/renderer` and the files of the server bundle (from `deploy/server` and `docker/Caddyfile`) to `dist/server-bundle`; the installer places them as `extraResources` under `resources/server`.

## Build the installer

The Windows installer is built on a Windows machine (or in the workflow):

```bash
pnpm --filter @orca/desktop package:win
```

The result is in `apps/desktop/release/Orca-Setup-0.0.0.exe`. The macOS disk image is built on a Mac (the universal merge and `hdiutil` only exist there):

```bash
CSC_IDENTITY_AUTO_DISCOVERY=false pnpm --filter @orca/desktop package:mac
```

The result is `apps/desktop/release/Orca-0.0.0-universal.dmg`, signed ad hoc (see "Signing"). On Linux an unpacked directory can be built to test the package:

```bash
pnpm --filter @orca/desktop exec electron-builder --config electron-builder.config.cjs --linux dir --publish never
```

The version is passed on the command line with `-c.extraMetadata.version=X.Y.Z`. Without it, `0.0.0` from `package.json` applies.

## Create a release

1. On GitHub under **Actions → Release → Run workflow**, start the workflow on `main`. It bumps the version (patch, minor or major) or takes an exact version. It creates the release with the tag `vX.Y.Z`.
2. The workflow `_desktop.yml` builds the installer on a Windows runner and the disk image on a macOS runner and attaches `Orca-Setup-X.Y.Z.exe` and `Orca-X.Y.Z-universal.dmg` to the release. The release notes include the SmartScreen and Gatekeeper hints.
3. Alternatively publish a release by hand (tag `vX.Y.Z` on `main`). The installer of an existing release can be rebuilt under **Actions → Desktop-Build → Run workflow** with the tag.

The workflow `desktop-check.yml` runs on a new version tag and by hand (**Actions → Desktop check → Run workflow**). It checks types, lint and tests, builds the Windows installer and the macOS disk image as artifacts, checks that the app is universal and validly signed, and runs the server installer test on macOS (bash 3.2).

## Signing (later)

The app is not signed yet. Certificates, passwords or keys never belong in the repository.

**Windows** requires a code-signing certificate. The repository secrets are `CSC_LINK` (the certificate, base64 or URL) and `CSC_KEY_PASSWORD`. In `_desktop.yml` remove the line `CSC_IDENTITY_AUTO_DISCOVERY: 'false'` and enable the two commented-out lines.

**macOS** without secrets: the app is signed ad hoc (`identity: "-"` in `electron-builder.config.cjs`). Apple silicon does not run code without any signature, and an ad-hoc signature lets users open the app after confirming Gatekeeper once (see "Install"). For a signature without warnings you need the Apple Developer Program (paid). Then set these repository secrets; the macOS job in `_desktop.yml` uses them automatically:

| Secret | Content |
|---|---|
| `MAC_CSC_LINK` | the **Developer ID Application** certificate with its private key as `.p12`, base64-encoded (`base64 -i cert.p12`) |
| `MAC_CSC_KEY_PASSWORD` | the password of the `.p12` |
| `APPLE_ID` | Apple ID of the developer account (for notarization) |
| `APPLE_APP_SPECIFIC_PASSWORD` | app-specific password of that Apple ID (appleid.apple.com → Sign-In and Security) |
| `APPLE_TEAM_ID` | the team ID (10 characters, developer.apple.com → Membership) |

With `MAC_CSC_LINK` the app is signed with the hardened runtime; with the three `APPLE_*` secrets as well it is notarized, and macOS opens it without a warning.
