# hello-orca server from the release

This bundle starts a hello-orca server (server, PostgreSQL 17, Caddy) from a Docker image that is attached to the release as a file, without a repository checkout and without a registry login. Each release includes, under _Assets_ of the GitHub release, the image file `orca-server-image-<version>.tar.gz`, the installers (recommended, see below), and the bundle as `orca-server-<version>.zip` or `.tar.gz` for manual installation. For host machines there is additionally `orca-host-images-<version>.tar.gz`. The file `VERSION` names the bundle's version.

## Installers (recommended)

The installers set everything up: check Docker, place files, create `.env`, load the image file (`docker load`), and start the server. Neither a GitHub account nor a token is needed: **download the file `orca-server-image-<version>.tar.gz` from the release beforehand** (ideally next to the installer) and point the installer to it (see "Image file"). PostgreSQL (`postgres:17`) and Caddy (`caddy:2`) are public Docker Hub images that Docker pulls itself on first start.

**Setup code (all installation methods):** `install` generates `ORCA_SETUP_TOKEN` randomly in `.env` and shows the code at the end (also `orca-server setup-code`). The setup form in the browser requires it so that the first visitor to a freshly reachable instance does not become admin.

### Windows: `Orca-Server-Setup-<version>.exe`

The setup is not signed yet: Windows SmartScreen warns on start, **More info** → **Run anyway**. It needs administrator rights (UAC prompt).

1. **Docker:** The setup checks whether a Docker-compatible engine with Compose v2 responds (Docker Desktop, Rancher Desktop in dockerd mode; the Docker CLI is searched in PATH and at known locations, e.g. `%USERPROFILE%\.rd\bin`). Only if no engine at all is found (not even Rancher Desktop or Podman), it offers to install Docker Desktop with `winget install -e --id Docker.DockerDesktop` (or to open the download page). If the daemon does not respond, the setup starts the installed engine (Rancher Desktop takes precedence; Docker Desktop is never started if only Rancher Desktop is installed) and waits up to five minutes. If that does not work or Rancher Desktop runs in containerd mode, a dialog appears with the reason, the error text of `docker info`, and hints; **Retry** checks again, **Cancel** ends the setup (with `/S` without a dialog, with a message in the log).
2. **Configuration:** Public address (default `localhost`), TLS mode (`off`, `internal`, `auto`), HTTP and HTTPS port (80 / 443).
3. **Image file and start:** File selection for `orca-server-image-<version>.tar.gz` (prefilled if the file sits next to `Setup.exe`) and the choice "Start the server after installation". Without the file, the server cannot be started.
4. The setup runs `orca-server.ps1 install -ImageFile <path> -Start`: it loads the image (`docker load`), sets up, and starts (the output is in the setup's log). Then it creates the Start menu entries and shows the **setup code** for the initial setup in the browser (log and message; later again with `orca-server.ps1 setup-code`).

Where things are:

| Location | Contents |
|---|---|
| `C:\Program Files\Orca Server` | Uninstaller and icon |
| `C:\ProgramData\Orca Server` | Bundle (`docker-compose.yml`, `Caddyfile`, `.env.example`, `orca-server.ps1`, `orca-host.ps1`, `VERSION`, `README.md`) and `.env` with the configuration |

`.env` and bundle are deliberately kept together in `ProgramData`: the scripts and Compose expect them in the same folder, and the Start menu entries run without administrator rights. Normal users may read the folder (and thus also the database password in `.env`) but not change it; `update` and `install` therefore need a PowerShell as administrator. Whoever may operate the Docker engine (for Docker Desktop, the group `docker-users`) has access to all containers anyway.

Start menu, folder **Orca Server**: _Open hello-orca_ (the server's address), _Server status_ (`<URL>/admin`), _Start server_, _Stop server_, _Show logs_, and _Uninstall_.

**Autostart:** The containers have `restart: unless-stopped` and therefore start with the Docker engine. For that, the engine must start at sign-in (Docker Desktop: **Settings → General → Start Docker Desktop when you sign in**; Rancher Desktop: **Preferences → Application → Behavior → Automatically start at login**); the setup does not change this setting.

**Upgrade:** Run a newer setup over an existing installation. The configuration page is skipped: `.env` and all data are preserved. On the "Image file" page, choose the new version's file; the setup loads it, sets `ORCA_VERSION` to its version, updates the files, and restarts.

**Uninstall:** Via _Apps & Features_ (entry "Orca Server" with version) or the Start menu. The uninstaller removes the containers (`orca-server.ps1 uninstall`) and asks whether the data (database, files, certificates) should also be deleted; the default is "No". With "No", `.env` also stays in the folder `ProgramData\Orca Server` (it contains the database password); a later installation picks up both.

**Silent installation** (for administrators): `Orca-Server-Setup-<version>.exe /S /IMAGE=C:\Downloads\orca-server-image-<version>.tar.gz /URL=orca.example.com /TLS=auto /HTTPPORT=80 /HTTPSPORT=443` (optionally `/NOSTART`). Without `/IMAGE=`, the setup looks for `orca-server-image-*.tar.gz` next to `Setup.exe`. Without `/D=`, it installs to `C:\Program Files\Orca Server`.

The host (`orca-host.ps1`) is included in the setup but is not set up; see "Host on Windows".

### Linux: `orca-server-install.sh`

A single file with the bundle embedded (no access to the repository needed). Download the image file `orca-server-image-<version>.tar.gz` beforehand. Run as root:

```bash
sudo bash orca-server-install.sh                                 # interactive, with prompts (also for the path of the image file)
sudo bash orca-server-install.sh --yes --image-file ./orca-server-image-<version>.tar.gz \
  --url orca.example.com --tls auto                                 # without prompts
```

| Option | Meaning |
|---|---|
| `--image-file <path>` | Image file `orca-server-image-<version>.tar.gz`; if omitted, the installer looks for it next to itself and in the current folder, otherwise it asks (interactively) for the path |
| `--version <x.y.z>` | expected version (default: the image file's version); if it does not match the file, the installer aborts |
| `--url`, `--tls`, `--http-port`, `--https-port` | as for `orca-server.sh install` (default: `localhost`, `off`, 80, 443) |
| `--no-start` | set up only, do not start |
| `--yes` | no prompts; Docker is installed if needed |
| `--uninstall [--purge]` | remove; `--purge` also deletes the data |

Flow: If Docker (with Compose v2) is missing, the installer installs it with the official script from `get.docker.com` (after a prompt or with `--yes`). It unpacks the bundle to `/opt/orca-server`, runs `orca-server.sh install --image-file <path> --start` (loads the image with `docker load`), creates the systemd service `orca-server.service` (`Type=oneshot`, `RemainAfterExit`, `After`/`Requires=docker.service`; `up -d` on start, `stop` on stop), enables it, and links `/usr/local/bin/orca-server` to `orca-server.sh`. After that, `sudo orca-server status` is enough (also `start`, `stop`, `logs`, `update`).

Running it again (e.g. with the installer of a newer release and its image file) is an upgrade: `.env` and volumes stay, files and `ORCA_VERSION` are updated, the new image is loaded, and the stack is restarted. `--uninstall` removes containers, service, and symlink as well as the files in `/opt/orca-server`; `.env` and the volumes stay; `--uninstall --purge` deletes everything (with a prompt, `--yes` skips it).

### macOS: `orca-server-install.sh`

The easiest way on a Mac is the desktop app (`Orca-<version>-universal.dmg`, **hello-orca → Local server...**, see "From the desktop app"). For a server without the app, the same `orca-server-install.sh` as on Linux works on macOS. Run it **without `sudo`**: on a Mac, Docker and the server belong to the signed-in user.

```bash
bash orca-server-install.sh --image-file ~/Downloads/orca-server-image-<version>.tar.gz
```

Requirements: macOS 12 or later and a running Docker engine with Compose v2: [Docker Desktop](https://docs.docker.com/desktop/setup/install/mac-install/), [OrbStack](https://orbstack.dev), Rancher Desktop (container engine **dockerd (moby)**) or Colima (`brew install colima docker docker-compose`, then `colima start`). The installer does not install Docker on macOS. The server image is built for x86-64; on Apple silicon Docker runs it with Rosetta (Docker Desktop: **Settings → General → Use Rosetta for x86_64/amd64 emulation**; OrbStack does this by itself; Colima: `colima start --vz-rosetta`).

Differences from Linux: the files go to `~/Library/Application Support/hello-orca-server`, `orca-server` is linked into `/usr/local/bin` (or `~/.local/bin` if that folder is not writable), and instead of a systemd service there is the LaunchAgent `~/Library/LaunchAgents/ch.orca.server.plist`. It runs `orca-server.sh autostart` at login: that waits up to ten minutes for the Docker engine and then starts the stack (log: `autostart.log` in the installation folder). Let the Docker engine start at login too (Docker Desktop: **Settings → General → Start Docker Desktop when you sign in**). Commands without `sudo`: `orca-server status`, `start`, `stop`, `logs`, `update`. `--uninstall [--purge]` works as on Linux and also removes the LaunchAgent.

Use either the desktop app or the installer on one Mac, not both: they use the same Compose project name `hello-orca` and would share containers and volumes.

## Requirements

- Docker with Compose v2 (`docker compose version`). Any Docker-compatible engine is supported: on Windows Docker Desktop or Rancher Desktop (container engine **dockerd (moby)**, not containerd), Podman Desktop with Docker compatibility; on Linux Docker Engine with the Compose plugin (or Podman with the Docker socket); on macOS Docker Desktop, OrbStack, Rancher Desktop (dockerd) or Colima.
- Ports 80 and 443 are free (or moved to other ports in `.env` with `ORCA_HTTP_PORT` / `ORCA_HTTPS_PORT`, see below).
- The release's image file `orca-server-image-<version>.tar.gz` (see next section). A GitHub account or token is not needed.

## Image file

The server image is attached to the release as a file: `orca-server-image-<version>.tar.gz` (`docker save`, gzip; contains `ghcr.io/<owner>/orca-server:<version>`). It is downloaded by hand (browser, `gh release download`, or `curl`) and loaded with `docker load`. No registry login is needed, and the Compose file never pulls the server image from a registry (`pull_policy: never`); if it is missing, `start` says so clearly. Unpacking is not necessary; `docker load` reads `.tar.gz` and `.tar`.

```bash
./orca-server.sh load ./orca-server-image-1.2.3.tar.gz      # load only
./orca-server.sh install --image-file ./orca-server-image-1.2.3.tar.gz   # load and set up
```

Where the scripts are not given the file, they look for `orca-server-image-*.tar.gz` next to the script and in the current folder (with several, the highest version wins).

## Manual installation (ZIP)

The installers do the same automatically; here are the steps by hand. Unpack the bundle and run in the unpacked folder:

```bash
./orca-server.sh install --image-file ./orca-server-image-1.2.3.tar.gz                                   # local, HTTP only
./orca-server.sh install --image-file ./orca-server-image-1.2.3.tar.gz --url orca.example.com --tls auto  # public, with Let's Encrypt
./orca-server.sh start
```

On Windows (PowerShell, Docker Desktop or Rancher Desktop with dockerd):

```powershell
.\orca-server.ps1 install -ImageFile .\orca-server-image-1.2.3.tar.gz
.\orca-server.ps1 install -ImageFile .\orca-server-image-1.2.3.tar.gz -Url orca.example.com -Tls auto
.\orca-server.ps1 start
```

`install` checks Docker and Compose, creates `.env` from `.env.example` (with a random database password, a matching `DATABASE_URL`, and the bundle's version), and loads the image file in the process (see above). Parameters:

| Bash | PowerShell | Default | Meaning |
|---|---|---|---|
| `--url <hostname>` | `-Url` | `localhost` | Public hostname (without `https://`) |
| `--tls <mode>` | `-Tls` | `off` | `off`: HTTP only on port 80 (local or behind a reverse proxy), `auto`: Let's Encrypt (public hostname required), `internal`: self-signed certificate |
| `--http-port <n>` / `--https-port <n>` | `-HttpPort` / `-HttpsPort` | `80` / `443` | Caddy's host ports (`ORCA_HTTP_PORT`, `ORCA_HTTPS_PORT`) |
| `--image-file <path>` | `-ImageFile` | search next to the script and in the current folder | Image file loaded before setup; `ORCA_VERSION` is set from it |
| `--version <v>` | `-Version` | version of the image file (without a file: of the bundle) | expected version (`ORCA_VERSION`); must match the file |
| `--start` | `-Start` | | Start after setup (the server image must be loaded) |
| `--force` | `-Force` | | Regenerate an existing `.env` (changes the database password: the existing database would then be unreachable) |

An existing `.env` stays unchanged without `--force` (only `ORCA_VERSION` is set). Further settings (e.g. `ORCA_ADMIN_EMAIL`) are commented in `.env`. Caddy's host ports can be changed with `ORCA_HTTP_PORT` and `ORCA_HTTPS_PORT` (default 80 and 443); the address is then e.g. `http://localhost:8080`.

After the start, a setup wizard in the browser guides you through the initial setup (`http://localhost`, or the chosen address). The status page for the instance admin is reachable at `<URL>/admin`.

## From the desktop app

The desktop app (`apps/desktop`) can set up and manage the same stack itself: **hello-orca → Local server...**. There, load the server image with **Choose image file** and **Load image** from `orca-server-image-<version>.tar.gz`. It places the files (`docker-compose.yml`, `.env.example`, `Caddyfile`) in its data folder (on Windows `%APPDATA%\Orca Desktop\server`, on macOS `~/Library/Application Support/Orca Desktop/server`), creates `.env` in the same format as `orca-server.ps1`, and starts, stops, and updates the stack with `docker compose`. The script `orca-server.ps1`/`.sh` can be applied to this folder (copy the script there), and vice versa. The project name `hello-orca` applies: two installations on one machine share containers and volumes. See `apps/desktop/README.md`.

## Commands

The commands are the same in both scripts:

| Command | Effect |
|---|---|
| `install` | Set up, see above |
| `load <path>` | Load the image file (`docker load`) and check that the image matches `ORCA_VERSION` (otherwise an error message with both versions), see above |
| `check`, `url` (PowerShell only) | Check Docker state (exit code 0, 10 missing, 11 Compose missing, 12 daemon not responding) or print the address; used by the Windows installer |
| `start` | Start the stack (`docker compose up -d --wait`) and show the address |
| `stop` | Stop the stack (containers and data remain) |
| `status` | Version, address, and state of the containers |
| `logs [service]` | Follow logs (`server`, `postgres`, `caddy`; all if omitted) |
| `update [path]` | Load a new image file, set `ORCA_VERSION` to its version, restart the stack (without a path: file next to the script or in the current folder) |
| `uninstall` | Remove containers, the data (volumes) remains |
| `uninstall --purge` / `-Purge` | Also delete the volumes (with a prompt; `--yes` / `-Yes` skips it) |

The Compose project name is `hello-orca`; the network is therefore called `hello-orca_default` and the volumes `hello-orca_pg-data`, `hello-orca_orca-data`, and `hello-orca_caddy-data`.

## Updating

```bash
./orca-server.sh update ./orca-server-image-1.2.3.tar.gz
```

Instance admins see on the server status page (and as **Update** next to it in the sidebar) when a newer release exists; `ORCA_UPDATE_CHECK=off` in `.env` switches that check off. After the server, update `orca-host` and the runner image on every host to the same version: hosts with an older protocol version are rejected until then.

Download the new version's image file from the release. `update` loads it, sets `ORCA_VERSION` in `.env` to the file's version, and restarts. The database migrations run automatically when the server starts. Scripts, `docker-compose.yml`, and `Caddyfile` do not change as a result: run the newer installer (it replaces the files and keeps `.env` and the data) or download the release's new bundle and replace these files by hand. The release notes mention changes to these files.

## Backup

All data lives in three Docker volumes. Above all, the database and the files matter:

```bash
# Database (SQL dump)
docker compose --env-file .env exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > orca-backup.sql

# Server files (volume orca-data)
docker run --rm -v hello-orca_orca-data:/data:ro -v "$PWD":/backup alpine tar -czf /backup/orca-data.tar.gz -C /data .
```

Also back up `.env` (it contains the database password). The volume `caddy-data` contains certificates; it can be regenerated. Restoring: start the stack, import the dump with `psql` (`docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" "$POSTGRES_DB"' < orca-backup.sql`), and unpack the files into the volume. A backup is only worth something once the restore has been rehearsed.

## Host on Windows (orca-host)

The agents run on the users' machines, not in the server. On Windows, `orca-host` runs as a container in the Docker engine (Docker Desktop or Rancher Desktop with dockerd) (background: `apps/host/README.md` in the repository). The bundle contains `orca-host.ps1` for this, whose defaults point to this version's images (`ghcr.io/<owner>/orca-host:<version>` and `.../orca-runner:<version>`). The images also come as a file from the release, `orca-host-images-<version>.tar.gz` (contains both); they are loaded with `docker load`, and the names then match the defaults:

```powershell
docker load -i .\orca-host-images-<version>.tar.gz   # once per version, no registry login needed
.\orca-host.ps1 join <link>     # link from "Hosts" in the web app
.\orca-host.ps1 run             # container "orca-host", restarts with the Docker engine
.\orca-host.ps1 status          # or: logs, stop
```

- If the server runs on the same machine, the script attaches the host to the network `hello-orca_default`. The link must then point to `http://server:3000/hosts/join/<token>` (replace the host part of the link), because `localhost` inside the container is the container itself.
- With `-Image` and `-RunnerImage`, other images can be specified. `join` stores the runner image in the host configuration; after an update, run `join` again with the new bundle.
- The images must be loaded locally; `orca-host.ps1` pulls nothing from a registry. After an update, run `docker load` with the new file and `join` again.

## Troubleshooting

### Setup is waiting for the Docker daemon

The setup shows "Waiting for ... (n/60)" and aborts after five minutes. Check, in this order:

1. Manual diagnosis: `.\orca-server.ps1 check` (folder `%ProgramData%\Orca Server`) names the engine, context, and the error text of `docker info`. Exit codes: 0 ready, 10 no engine found, 11 Compose v2 missing, 12 daemon not responding, 13 Rancher Desktop in containerd mode (or engine without Docker CLI).
2. **Rancher Desktop:** Under **Preferences → Container Engine** choose **dockerd (moby)** (not containerd) and wait until Rancher Desktop reports "ready"; then click **Retry** in the setup. Do not start Rancher Desktop as administrator.
3. **Docker Desktop:** Accept the license and wait until **Engine running** appears. If that does not help: run `wsl --update` or restart. On "permission denied", add the user to the group `docker-users` and sign in again.
4. Start the engine by hand and run the setup again; `docker info` must run without errors.

On Linux, the installer shows the error text of `docker info`: start the daemon (`sudo systemctl start docker`); on "permission denied", add the user to the group `docker` (`sudo usermod -aG docker $USER`, sign in again); with rootless Docker or Podman, `DOCKER_HOST` must point to the socket.

On macOS, start Docker Desktop, OrbStack or Rancher Desktop (dockerd) and wait until it is ready, or run `colima start`; then run the installer again. If `docker` is not found although the engine runs, open a new Terminal window (the engines add their folder to `PATH` in the shell profile).

## Uninstalling

With an installer: on Windows via _Apps & Features_ or the Start menu, on Linux with `sudo bash orca-server-install.sh --uninstall [--purge]`, on macOS with `bash orca-server-install.sh --uninstall [--purge]` (see above). With the scripts:

```bash
./orca-server.sh uninstall           # containers gone, data remains
./orca-server.sh uninstall --purge   # delete everything including the database
```
