# hello-orca Desktop

hello-orca Desktop is a Windows app (Electron, NSIS installer) for signing in to a hello-orca server without opening the browser. The app is a thin, secure shell: it loads the server's address in its own window. The UI itself is served by the server (`apps/web`).

## Why a thin shell

The hello-orca server, PostgreSQL, and the runner containers stay in the Docker Compose stack (see [Quick start](../../README.md#quick-start)). Building the database into the app would be heavy, and the runners need Docker anyway. The app therefore contains only the window, the settings, and the offline view. If you have no server, you can set it up and start it with Docker from within the app (next section).

## Installing

1. In the GitHub repository, open the latest release under **Releases**.
2. Download `Orca-Setup-<version>.exe` under _Assets_ and run it.
3. The app is not signed yet. Windows SmartScreen therefore shows **Windows protected your PC**. Click **More info** and then **Run anyway**.

There is no automatic update yet. A new release has to be installed by hand. The automatic update (electron-updater) can read private GitHub releases only with a token; that is a later step.

## Setting up the server

On first start, the app asks for the server address:

- Local Docker stack: `http://localhost`
- Own server: `https://orca.example.com`

The app keeps only the origin of the address (scheme, host, and port). Path, query, and hash are discarded. `http://` and `https://` are allowed. Without a scheme, `http://` is added.

With **Test connection**, the app checks the server's `GET /api/health`. With **Save and connect**, the address is saved to `config.json` in the user profile (on Windows `%APPDATA%\Orca Desktop\config.json`, during development `Orca Desktop (Development)`) and the server is loaded.

The address can be changed later in the menu under **hello-orca → Change server...**.

The environment variable `ORCA_SERVER_URL` takes precedence over the saved address, provided it is valid. This is handy for tests or for a fixed installation.

If the server is unreachable, the app shows the offline view with the address and the technical reason. There are the buttons **Try again** and **Change server**.

## Local server

Under **hello-orca → Local server...** (or in the offline view via **No server? Start a local server**), the app sets up the same Docker Compose stack as the server bundle (`deploy/server`, see there): server, PostgreSQL 17, and Caddy, project name `hello-orca`. This requires a Docker-compatible engine with Compose v2 and a running daemon (Docker Desktop, Rancher Desktop in dockerd mode, Docker Engine on Linux); the page checks this and reports errors, and if the daemon does not respond, it shows the error text of `docker info` and the hint to choose the dockerd (moby) container engine in Rancher Desktop (in containerd mode there is no Docker daemon).

- **Install:** The app copies `docker-compose.yml`, `.env.example`, and `Caddyfile` (as resources in the package, in development from `dist/server-bundle`) to the `server` folder in the user profile (on Windows `%APPDATA%\Orca Desktop\server`) and writes `.env` in the same format as `orca-server.ps1`: random database password with matching `DATABASE_URL`, `ORCA_PUBLIC_URL`, `ORCA_TLS_MODE`, `ORCA_VERSION`, `ORCA_HTTP_PORT`, `ORCA_HTTPS_PORT`. The bundle's scripts can manage the same folder. An existing `.env` is never regenerated (the password would otherwise no longer match the database); only the settings are adjusted.
- **Settings:** Hostname (default `localhost`), TLS (`off`, `internal`, `auto`; default `off` for local), version of the server image (adopted when loading an image file; default: the app's version, for development versions such as `0.0.0` it is `latest`), and the ports (default 80 and 443; with a different HTTP port the address is e.g. `http://localhost:8080`). Changes take effect immediately on a running stack (`docker compose up -d`), otherwise at the next start.
- **Load image:** The server image comes as a file from the release (`orca-server-image-<version>.tar.gz`); there is no registry sign-in. **Choose image file...** opens a file dialog (`*.tar.gz`, `*.tar`), **Load image** runs `docker load -i <file>`. Download the file by hand; the app downloads nothing itself.
- **Start / Stop / Update:** `docker compose up -d` (the app first pulls missing public images such as PostgreSQL and Caddy with `docker pull`; never the server image: if it is missing, the page reports that the image file has to be loaded), `stop`, and **Update** = choose a new image file: the app loads it, sets the version from the image, and restarts with `up -d`. The status of the three services (`docker compose ps --format json`) is refreshed every few seconds; the logs (last 200 lines) can be followed live.
- **Remove:** **Remove containers** (`docker compose down`) keeps the data (volumes). **Delete containers and data...** also removes the volumes and asks in a dialog first.
- **Connect to this server:** If the stack is healthy, the app sets its server address to the local server and loads it. **hello-orca → Open server status** (`<address>/admin`) opens the running server's status page.
- **Start with the app:** The option (default off) starts the set-up stack when the app starts. It is stored in `local-server.json` in the user profile.

Docker is started without a shell, using argument lists (working directory = server folder). The page talks to the main process only over the channel `orca:local-server`; requests are validated there with Zod (`src/ipc.ts`), as are the responses before sending.

## Security

- The server's page runs without access to Node.js (`contextIsolation`, `sandbox`, no `nodeIntegration`).
- The app loads only the origin of the configured server. Other addresses open in the default browser, provided they use http or https. New windows of the app are not opened.
- Permissions (camera, microphone, location, etc.) are denied. Only notifications and writing to the clipboard are allowed.
- The IPC channels accept calls only from the app's own pages (Settings, Offline, Local server). Inputs are validated with Zod.

## Development

Requirements: Node 22 and pnpm (see the root README).

```bash
pnpm install
pnpm --filter @orca/desktop start      # builds and starts the app from source
pnpm --filter @orca/desktop test       # unit tests (vitest)
pnpm --filter @orca/desktop typecheck
pnpm --filter @orca/desktop lint
```

The source is in `src/`. `src/local-server/` contains the local server management: `config.ts` (settings, version resolution), `env-file.ts` (read/write `.env`), `compose-status.ts` (evaluating `docker compose ps`), `runner.ts` (the `CommandRunner` interface, replaced in tests), `manager.ts` (flows), and `handler.ts` (requests from the page). `src/config.ts`, `src/navigation.ts`, and `src/server-check.ts` are pure logic and covered by tests. `src/renderer/` contains the settings, offline, and "Local server" pages as classic scripts; `scripts/copy-static.mjs` copies the HTML and CSS files to `dist/renderer` and the server bundle's files (from `deploy/server` and `docker/Caddyfile`) to `dist/server-bundle`; the installer places them as `extraResources` under `resources/server`.

## Building the installer

The Windows installer is built on a Windows machine (or in the workflow):

```bash
pnpm --filter @orca/desktop package:win
```

The result is in `apps/desktop/release/Orca-Setup-0.0.0.exe`. On Linux, an unpacked directory can be built to test the package:

```bash
pnpm --filter @orca/desktop exec electron-builder --config electron-builder.config.cjs --linux dir --publish never
```

The version is passed on the call via `-c.extraMetadata.version=X.Y.Z`. Without it, `0.0.0` from `package.json` applies.

## Creating a release

1. On GitHub, under **Actions → Release → Run workflow**, start the workflow on `main`. It bumps the version (patch, minor, or major) or takes an exact version. It creates the release with the tag `vX.Y.Z`.
2. The workflow `_desktop.yml` builds the installer on a Windows runner and attaches `Orca-Setup-X.Y.Z.exe` to the release. The release notes include the SmartScreen note.
3. Alternatively, publish a release by hand (tag `vX.Y.Z` on `main`). The installer of an existing release can be rebuilt with the tag under **Actions → Desktop build → Run workflow**.

The workflow `desktop-check.yml` runs on every pull request that changes this folder. It checks types, lint, and tests and builds the installer as an artifact.

## Signing (later)

The app is not signed yet. That requires a code-signing certificate. The secrets in the repository are `CSC_LINK` (the certificate, base64 or URL) and `CSC_KEY_PASSWORD`. In `_desktop.yml`, remove the line `CSC_IDENTITY_AUTO_DISCOVERY: 'false'` and enable the two commented-out lines. Certificates, passwords, or keys never belong in the repository.
