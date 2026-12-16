# hello-orca server from the release

This bundle starts a hello-orca server (server, PostgreSQL 17, Caddy) without a repository checkout. The server image is public on GHCR (`ghcr.io/oldjazjef/orca-server:<version>`, linux/amd64 and linux/arm64) and is pulled without a sign-in; PostgreSQL (`postgres:17`) and Caddy (`caddy:2`) come from Docker Hub. Each release includes, under _Assets_ of the GitHub release, the installers, the bundle as `orca-server-<version>.zip` or `.tar.gz` for manual installation, and for machines without internet access the images as files (`orca-server-image-<version>.tar.gz`, `orca-host-images-<version>.tar.gz`, amd64). The file `VERSION` names the bundle's version.

## Install with one command (recommended)

Any Docker-compatible engine with Compose v2 works: Docker Desktop, Rancher Desktop (container engine **dockerd (moby)**), OrbStack, Colima, Podman with Docker compatibility, Docker Engine on Linux.

```bash
# Linux (installs Docker if needed, asks for the address, sets up the systemd service)
curl -fsSL https://github.com/oldjazjef/hello-orca/releases/latest/download/orca-server-install.sh | sudo bash

# macOS (without sudo; needs a running Docker engine)
curl -fsSL https://github.com/oldjazjef/hello-orca/releases/latest/download/orca-server-install.sh | bash

# Options after "bash -s --", e.g. public with Let's Encrypt and without questions:
curl -fsSL https://github.com/oldjazjef/hello-orca/releases/latest/download/orca-server-install.sh | sudo bash -s -- --yes --url orca.example.com --tls auto
```

```powershell
# Windows (PowerShell): downloads and starts the setup of the newest release
irm https://raw.githubusercontent.com/oldjazjef/hello-orca/main/deploy/server/install.ps1 | iex
```

**Setup code (all installation methods):** `install` generates `ORCA_SETUP_TOKEN` randomly in `.env` and shows the code at the end (also `orca-server setup-code`). The setup form in the browser requires it so that the first visitor to a freshly reachable instance does not become admin.

**Update (all installation methods):** `orca-server update` (Windows: `.\orca-server.ps1 update` in `%ProgramData%\Orca Server`, as administrator). It looks up the newest release, pulls its image, replaces the bundle files (`docker-compose.yml`, `Caddyfile`, scripts, README) and restarts; `.env` and the data stay. `update <x.y.z>` goes to a specific version. If the image cannot be pulled, nothing changes. The database migrations run when the server starts.

### Windows: `Orca-Server-Setup-<version>.exe`

The one-line command above downloads the setup and starts it; Windows asks for administrator rights (UAC). The setup can also be downloaded from the release by hand; it is not signed yet, so Windows SmartScreen warns there: **More info** → **Run anyway**.

1. **Docker:** The setup checks whether a Docker-compatible engine with Compose v2 responds (Docker Desktop, Rancher Desktop in dockerd mode; the Docker CLI is searched in PATH and at known locations, e.g. `%USERPROFILE%\.rd\bin`). Only if no engine at all is found (not even Rancher Desktop or Podman), it offers to install Docker Desktop with `winget install -e --id Docker.DockerDesktop` (or to open the download page). If the daemon does not respond, the setup starts the installed engine (Rancher Desktop takes precedence; Docker Desktop is never started if only Rancher Desktop is installed) and waits up to five minutes. If that does not work or Rancher Desktop runs in containerd mode, a dialog appears with the reason, the error text of `docker info`, and hints; **Retry** checks again, **Cancel** ends the setup (with `/S` without a dialog, with a message in the log).
2. **Configuration:** Public address (default `localhost`), TLS mode (`off`, `internal`, `auto`), HTTP and HTTPS port (80 / 443).
3. **Server image and start:** The setup pulls the server image of its version from GHCR. Only without internet access choose the image file `orca-server-image-<version>.tar.gz` there (prefilled if the file sits next to `Setup.exe`). The choice "Start the server after installation" is on the same page.
4. The setup runs `orca-server.ps1 install -Start` (with `-ImageFile <path>` when a file was chosen): it pulls or loads the image, sets up, and starts (the output is in the setup's log). Then it creates the Start menu entries and shows the **setup code** for the initial setup in the browser (log and message; later again with `orca-server.ps1 setup-code`).

Where things are:

| Location | Contents |
|---|---|
| `C:\Program Files\Orca Server` | Uninstaller and icon |
| `C:\ProgramData\Orca Server` | Bundle (`docker-compose.yml`, `Caddyfile`, `.env.example`, `orca-server.ps1`, `orca-host.ps1`, `VERSION`, `README.md`) and `.env` with the configuration |

`.env` and bundle are deliberately kept together in `ProgramData`: the scripts and Compose expect them in the same folder, and the Start menu entries run without administrator rights. Normal users may read the folder (and thus also the database password in `.env`) but not change it; `update` and `install` therefore need a PowerShell as administrator. Whoever may operate the Docker engine (for Docker Desktop, the group `docker-users`) has access to all containers anyway.

Start menu, folder **Orca Server**: _Open hello-orca_ (the server's address), _Server status_ (`<URL>/admin`), _Start server_, _Stop server_, _Show logs_, and _Uninstall_.

**Autostart:** The containers have `restart: unless-stopped` and therefore start with the Docker engine. For that, the engine must start at sign-in (Docker Desktop: **Settings → General → Start Docker Desktop when you sign in**; Rancher Desktop: **Preferences → Application → Behavior → Automatically start at login**); the setup does not change this setting.

**Upgrade:** `orca-server.ps1 update`, or run a newer setup over an existing installation (the one-line command does that too). The configuration page is skipped: `.env` and all data are preserved.

**Uninstall:** Via _Apps & Features_ (entry "Orca Server" with version) or the Start menu. The uninstaller removes the containers (`orca-server.ps1 uninstall`) and asks whether the data (database, files, certificates) should also be deleted; the default is "No". With "No", `.env` also stays in the folder `ProgramData\Orca Server` (it contains the database password); a later installation picks up both.

**Silent installation** (for administrators): `Orca-Server-Setup-<version>.exe /S /URL=orca.example.com /TLS=auto /HTTPPORT=80 /HTTPSPORT=443` (optionally `/NOSTART`; offline `/IMAGE=C:\Downloads\orca-server-image-<version>.tar.gz`). With the one-line command: `$env:ORCA_SETUP_ARGS = "/S /URL=orca.example.com"` beforehand. Without `/D=`, it installs to `C:\Program Files\Orca Server`.

The host (`orca-host.ps1`) is included in the setup but is not set up; see "Hosts".

### Linux: `orca-server-install.sh`

Through the pipe (above) the installer downloads the bundle of its version from the release; as a downloaded file (`sudo bash orca-server-install.sh`) it uses the bundle embedded in it. Questions go to the terminal also through the pipe; `--yes` skips them.

| Option | Meaning |
|---|---|
| `--url`, `--tls`, `--http-port`, `--https-port` | as for `orca-server.sh install` (default: `localhost`, `off`, 80, 443) |
| `--version <x.y.z>` | version to install (default: the installer's version, i.e. the newest release with `latest/download`) |
| `--image-file <path>` | offline only: image file `orca-server-image-<version>.tar.gz` (also found next to the installer or in the current folder); without it the image is pulled |
| `--no-start` | set up only, do not start |
| `--yes` | no prompts; Docker is installed if needed |
| `--uninstall [--purge]` | remove; `--purge` also deletes the data |

Flow: If Docker (with Compose v2) is missing, the installer installs it with the official script from `get.docker.com` (after a prompt or with `--yes`). It unpacks the bundle to `/opt/orca-server`, runs `orca-server.sh install --start` (pulls the image), creates the systemd service `orca-server.service` (`Type=oneshot`, `RemainAfterExit`, `After`/`Requires=docker.service`; `up -d` on start, `stop` on stop), enables it, and links `/usr/local/bin/orca-server` to `orca-server.sh`. After that, `sudo orca-server status` is enough (also `start`, `stop`, `logs`, `update`).

Running it again is an upgrade: `.env` and volumes stay, files and `ORCA_VERSION` are updated, and the stack is restarted (`sudo orca-server update` does the same). `--uninstall` removes containers, service, and symlink as well as the files in `/opt/orca-server`; `.env` and the volumes stay; `--uninstall --purge` deletes everything (with a prompt, `--yes` skips it).

### macOS: `orca-server-install.sh`

The easiest way on a Mac is the desktop app (`Orca-<version>-universal.dmg`, **hello-orca → Local server...**, see "From the desktop app"). For a server without the app, the same installer as on Linux works on macOS (the one-line command above). Run it **without `sudo`**: on a Mac, Docker and the server belong to the signed-in user.

Requirements: macOS 12 or later and a running Docker engine with Compose v2: [Docker Desktop](https://docs.docker.com/desktop/setup/install/mac-install/), [OrbStack](https://orbstack.dev), Rancher Desktop (container engine **dockerd (moby)**) or Colima (`brew install colima docker docker-compose`, then `colima start`). The installer does not install Docker on macOS. The images are multi-arch: Apple silicon runs them natively (from release 0.0.10 on; older releases were x86-64 only and needed Rosetta).

Differences from Linux: the files go to `~/Library/Application Support/hello-orca-server`, `orca-server` is linked into `/usr/local/bin` (or `~/.local/bin` if that folder is not writable), and instead of a systemd service there is the LaunchAgent `~/Library/LaunchAgents/ch.orca.server.plist`. It runs `orca-server.sh autostart` at login: that waits up to ten minutes for the Docker engine and then starts the stack (log: `autostart.log` in the installation folder). Let the Docker engine start at login too (Docker Desktop: **Settings → General → Start Docker Desktop when you sign in**). Commands without `sudo`: `orca-server status`, `start`, `stop`, `logs`, `update`. `--uninstall [--purge]` works as on Linux and also removes the LaunchAgent.

Use either the desktop app or the installer on one Mac, not both: they use the same Compose project name `hello-orca` and would share containers and volumes.

## Requirements

- Docker with Compose v2 (`docker compose version`). Any Docker-compatible engine is supported: on Windows Docker Desktop or Rancher Desktop (container engine **dockerd (moby)**, not containerd), Podman Desktop with Docker compatibility; on Linux Docker Engine with the Compose plugin (or Podman with the Docker socket); on macOS Docker Desktop, OrbStack, Rancher Desktop (dockerd) or Colima.
- Ports 80 and 443 are free (or moved to other ports in `.env` with `ORCA_HTTP_PORT` / `ORCA_HTTPS_PORT`, see below).
- Access to `ghcr.io` and Docker Hub. A GitHub account or token is not needed. Without internet access see "Offline: image files".

## Offline: image files

For machines without access to `ghcr.io`, every release also carries the images as files (amd64): `orca-server-image-<version>.tar.gz` (`docker save`, gzip; contains `ghcr.io/oldjazjef/orca-server:<version>`) and `orca-host-images-<version>.tar.gz` (`orca-host` and `orca-runner`). Download them on another machine and load them with `docker load` (the scripts do that for you). An image that is already there is never pulled again (`pull_policy: missing` in the compose file). Unpacking is not necessary; `docker load` reads `.tar.gz` and `.tar`. PostgreSQL and Caddy must also be there (`docker save postgres:17 caddy:2` on a machine with internet access).

```bash
./orca-server.sh load ./orca-server-image-1.2.3.tar.gz                    # load only
./orca-server.sh install --image-file ./orca-server-image-1.2.3.tar.gz   # load and set up
./orca-server.sh update ./orca-server-image-1.2.4.tar.gz                  # update from a file
```

Where the scripts are not given the file, they look for `orca-server-image-*.tar.gz` next to the script and in the current folder (with several, the highest version wins); a file found there takes precedence over pulling.

## Manual installation (ZIP)

The installers do the same automatically; here are the steps by hand. Unpack the bundle and run in the unpacked folder:

```bash
./orca-server.sh install --start                                          # local, HTTP only
./orca-server.sh install --url orca.example.com --tls auto --start        # public, with Let's Encrypt
```

On Windows (PowerShell, Docker Desktop or Rancher Desktop with dockerd):

```powershell
.\orca-server.ps1 install -Start
.\orca-server.ps1 install -Url orca.example.com -Tls auto -Start
```

`install` checks Docker and Compose, creates `.env` from `.env.example` (with a random database password, a matching `DATABASE_URL`, and the bundle's version), and pulls the image (or loads an image file, see above). Parameters:

| Bash | PowerShell | Default | Meaning |
|---|---|---|---|
| `--url <hostname>` | `-Url` | `localhost` | Public hostname (without `https://`) |
| `--tls <mode>` | `-Tls` | `off` | `off`: HTTP only on port 80 (local or behind a reverse proxy), `auto`: Let's Encrypt (public hostname required), `internal`: self-signed certificate |
| `--http-port <n>` / `--https-port <n>` | `-HttpPort` / `-HttpsPort` | `80` / `443` | Caddy's host ports (`ORCA_HTTP_PORT`, `ORCA_HTTPS_PORT`) |
| `--version <v>` | `-Version` | the bundle's version (with an image file: its version) | version to install (`ORCA_VERSION`); `latest` looks up the newest release |
| `--image-file <path>` | `-ImageFile` | search next to the script and in the current folder | offline: image file loaded instead of pulling; `ORCA_VERSION` is set from it |
| `--start` | `-Start` | | Start after setup |
| `--force` | `-Force` | | Regenerate an existing `.env` (changes the database password: the existing database would then be unreachable) |

An existing `.env` stays unchanged without `--force` (only `ORCA_VERSION` is set). Further settings (e.g. `ORCA_ADMIN_EMAIL`) are commented in `.env`. Caddy's host ports can be changed with `ORCA_HTTP_PORT` and `ORCA_HTTPS_PORT` (default 80 and 443); the address is then e.g. `http://localhost:8080`.

After the start, a setup wizard in the browser guides you through the initial setup (`http://localhost`, or the chosen address). The status page for the instance admin is reachable at `<URL>/admin`.

## From the desktop app

The desktop app (`apps/desktop`) can set up and manage the same stack itself: **hello-orca → Local server...**. On start it pulls the server image of the version set there (offline: **Choose image file** and **Load image**). It places the files (`docker-compose.yml`, `.env.example`, `Caddyfile`) in its data folder (on Windows `%APPDATA%\Orca Desktop\server`, on macOS `~/Library/Application Support/Orca Desktop/server`), creates `.env` in the same format as `orca-server.ps1`, and starts, stops, and updates the stack with `docker compose`. The script `orca-server.ps1`/`.sh` can be applied to this folder (copy the script there), and vice versa. The project name `hello-orca` applies: two installations on one machine share containers and volumes. See `apps/desktop/README.md`.

## Commands

The commands are the same in both scripts:

| Command | Effect |
|---|---|
| `install` | Set up, see above |
| `load <path>` | Offline: load the image file (`docker load`) and check that the image matches `ORCA_VERSION` (otherwise an error message with both versions) |
| `check`, `url` (PowerShell only) | Check Docker state (exit code 0, 10 missing, 11 Compose missing, 12 daemon not responding) or print the address; used by the Windows installer |
| `start` | Start the stack (`docker compose up -d --wait`; pulls the server image if missing) and show the address |
| `stop` | Stop the stack (containers and data remain) |
| `status` | Version, address, and state of the containers |
| `logs [service]` | Follow logs (`server`, `postgres`, `caddy`; all if omitted) |
| `update [x.y.z]` | Newest (or the given) release: pull the image, replace the bundle files, set `ORCA_VERSION`, restart |
| `update <path>` | Offline: load a new image file, set `ORCA_VERSION` to its version, restart (bundle files stay) |
| `uninstall` | Remove containers, the data (volumes) remains |
| `uninstall --purge` / `-Purge` | Also delete the volumes (with a prompt; `--yes` / `-Yes` skips it) |

The Compose project name is `hello-orca`; the network is therefore called `hello-orca_default` and the volumes `hello-orca_pg-data`, `hello-orca_orca-data`, and `hello-orca_caddy-data`.

## Updating

```bash
orca-server update            # Windows (as administrator): .\orca-server.ps1 update
```

`update` pulls the newest release, replaces the bundle files and restarts; `.env` and the data stay, the database is migrated on start (details above). Instance admins see on the server status page (and as **Update** next to it in the sidebar) when a newer release exists; `ORCA_UPDATE_CHECK=off` in `.env` switches that check off (it reads the public GitHub releases API and sends nothing about the instance). After the server, update `orca-host` and the runner image on every host to the same version (see [Hosts](#hosts-orca-host)): hosts with an older protocol version are rejected until then.

## Backup

All data lives in three Docker volumes. Above all, the database and the files matter:

```bash
# Database (SQL dump)
docker compose --env-file .env exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > orca-backup.sql

# Server files (volume orca-data)
docker run --rm -v hello-orca_orca-data:/data:ro -v "$PWD":/backup alpine tar -czf /backup/orca-data.tar.gz -C /data .
```

Also back up `.env` (it contains the database password). The volume `caddy-data` contains certificates; it can be regenerated. Restoring: start the stack, import the dump with `psql` (`docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" "$POSTGRES_DB"' < orca-backup.sql`), and unpack the files into the volume. A backup is only worth something once the restore has been rehearsed.

## Hosts (orca-host)

The agents run on the users' machines, not in the server. `orca-host` runs there as a container (background: `apps/host/README.md` in the repository). The web app shows one command per system under **Hosts → Create join command**; it pulls `ghcr.io/oldjazjef/orca-host` and `orca-runner` of the server's version, joins and starts the daemon (container `orca-host`, restarts with the Docker engine):

```powershell
# Windows (PowerShell)
& ([scriptblock]::Create((irm https://raw.githubusercontent.com/oldjazjef/hello-orca/v<version>/docker/orca-host.ps1))) setup '<link>' -Version <version>
```

```bash
# Linux and macOS
curl -fsSL https://raw.githubusercontent.com/oldjazjef/hello-orca/v<version>/docker/orca-host.sh | bash -s -- setup '<link>' --version <version>
```

The bundle also contains both scripts (`orca-host.ps1`, `orca-host.sh`) with this version's images as default: `setup <link>`, `join <link>`, `run`, `status`, `logs`, `stop`.

- If the server runs on the same machine, the scripts attach the host to the network `hello-orca_default` and rewrite a `localhost` link to `http://server:3000/hosts/join/<token>` themselves (inside the container `localhost` is the container itself).
- With `-Image`/`--image` and `-RunnerImage`/`--runner-image`, other images can be specified. `join` stores the runner image in the host configuration. To update a host after a server update, create a new command in the web app and run it again.
- `setup` pulls only images that are missing (and always `latest`). Offline: `docker load -i orca-host-images-<version>.tar.gz` first.
- macOS hosts are not tested yet.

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
