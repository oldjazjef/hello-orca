# Orca-Server aus dem Release

Dieses Bundle startet einen Orca-Server (Server, PostgreSQL 17, Caddy) aus den veröffentlichten Docker-Images, ohne Repository-Checkout. Zu jedem Release gehören unter _Assets_ des GitHub-Releases zwei Installer (empfohlen, siehe unten) und das Bundle als `orca-server-<version>.zip` bzw. `.tar.gz` für die manuelle Installation. Die Datei `VERSION` nennt die Version des Bundles.

## Installer (empfohlen)

Die Installer richten alles ein: Docker prüfen, Dateien ablegen, `.env` erzeugen, bei der Registry anmelden, Images ziehen und den Server starten. Sie brauchen einen GitHub-Benutzer und ein Personal Access Token (classic) mit der Berechtigung `read:packages` (siehe «Bei der privaten Registry anmelden»), weil die Images privat sind. Das Token wird nur über die Standardeingabe an `docker login --password-stdin` übergeben; es steht weder auf einer Kommandozeile noch in einer Datei oder einem Protokoll.

### Windows: `Orca-Server-Setup-<version>.exe`

Das Setup ist noch nicht signiert: Windows SmartScreen warnt beim Start, **Weitere Informationen** → **Trotzdem ausführen**. Es braucht Administratorrechte (UAC-Abfrage).

1. **Docker:** Das Setup prüft Docker Desktop und Compose v2. Fehlt Docker Desktop, bietet es an, es mit `winget install -e --id Docker.DockerDesktop` zu installieren (oder die Download-Seite zu öffnen). Danach startet es Docker Desktop und wartet bis zu fünf Minuten auf den Daemon. Klappt das nicht (z. B. Lizenz noch nicht akzeptiert, Neustart wegen WSL 2 nötig), erscheint eine Meldung: Docker Desktop starten und das Setup erneut ausführen.
2. **Konfiguration:** Öffentliche Adresse (Standard `localhost`), TLS-Modus (`off`, `internal`, `auto`), HTTP- und HTTPS-Port (80 / 443).
3. **Registry und Start:** GitHub-Benutzer und Token (beides leer lassen, wenn der Rechner schon bei `ghcr.io` angemeldet ist) und die Wahl «Server nach der Installation starten».
4. Das Setup meldet bei `ghcr.io` an, führt `orca-server.ps1 install -Start` aus (die Ausgabe steht im Protokoll des Setups) und legt die Startmenü-Einträge an.

Wo was liegt:

| Ort | Inhalt |
|---|---|
| `C:\Program Files\Orca Server` | Uninstaller und Icon |
| `C:\ProgramData\Orca Server` | Bundle (`docker-compose.yml`, `Caddyfile`, `.env.example`, `orca-server.ps1`, `orca-host.ps1`, `VERSION`, `README.md`) und `.env` mit der Konfiguration |

`.env` und Bundle liegen bewusst zusammen in `ProgramData`: Die Skripte und Compose erwarten sie im selben Ordner, und die Einträge im Startmenü laufen ohne Administratorrechte. Normale Benutzer dürfen den Ordner lesen (und damit auch das Datenbank-Passwort in `.env`), aber nicht ändern; `update` und `install` brauchen darum eine PowerShell als Administrator. Wer Docker Desktop bedienen darf (Gruppe `docker-users`), hat ohnehin Zugriff auf alle Container.

Startmenü, Ordner **Orca Server**: _Orca öffnen_ (die Adresse des Servers), _Server-Status_ (`<URL>/admin`), _Server starten_, _Server stoppen_, _Logs anzeigen_ und _Deinstallieren_.

**Autostart:** Die Container haben `restart: unless-stopped` und starten daher mit Docker Desktop. In Docker Desktop muss dafür **Settings → General → Start Docker Desktop when you sign in** aktiv sein; das Setup ändert diese Einstellung nicht.

**Upgrade:** Ein neueres Setup über eine bestehende Installation ausführen. Die Konfigurationsseite entfällt: `.env` und alle Daten bleiben erhalten, nur `ORCA_VERSION` und die Dateien werden aktualisiert, danach zieht das Setup die Images und startet neu. Die Anmeldung bei der Registry lässt sich auf der zweiten Seite erneuern (oder leer lassen).

**Deinstallieren:** Über _Apps & Features_ (Eintrag «Orca Server» mit Version) oder das Startmenü. Der Uninstaller entfernt die Container (`orca-server.ps1 uninstall`) und fragt, ob auch die Daten (Datenbank, Dateien, Zertifikate) gelöscht werden sollen; Standard ist «Nein». Bei «Nein» bleibt auch `.env` im Ordner `ProgramData\Orca Server` liegen (es enthält das Datenbank-Passwort), eine spätere Installation übernimmt beides.

**Stille Installation** (für Administratoren): `Orca-Server-Setup-<version>.exe /S /URL=orca.example.ch /TLS=auto /HTTPPORT=80 /HTTPSPORT=443 /GHCRUSER=<benutzer>` (optional `/NOSTART`); das Token kommt aus der Umgebungsvariable `ORCA_GHCR_TOKEN`. Ohne `/D=` wird nach `C:\Program Files\Orca Server` installiert.

Der Host (`orca-host.ps1`) ist im Setup enthalten, wird aber nicht eingerichtet; siehe «Host auf Windows».

### Linux: `orca-server-install.sh`

Eine einzige Datei, das Bundle ist eingebettet (kein Zugriff auf das private Repository nötig). Als root ausführen:

```bash
sudo bash orca-server-install.sh                                 # interaktiv, mit Rückfragen
sudo ORCA_GHCR_TOKEN=<TOKEN> bash orca-server-install.sh --yes \
  --url orca.example.ch --tls auto --ghcr-user <github-benutzer>    # ohne Rückfragen
```

| Option | Bedeutung |
|---|---|
| `--version <x.y.z\|latest>` | Version der Images (Standard: Version des Installers) |
| `--url`, `--tls`, `--http-port`, `--https-port` | wie bei `orca-server.sh install` (Standard: `localhost`, `off`, 80, 443) |
| `--ghcr-user <benutzer>` | GitHub-Benutzer für `ghcr.io`; das Token kommt aus `ORCA_GHCR_TOKEN` oder einer verdeckten Abfrage (`read -s`) |
| `--no-start` | nur einrichten, nicht starten |
| `--yes` | keine Rückfragen; Docker wird bei Bedarf installiert |
| `--uninstall [--purge]` | entfernen; `--purge` löscht auch die Daten |

Ablauf: Fehlt Docker (mit Compose v2), installiert der Installer es mit dem offiziellen Skript von `get.docker.com` (nach Rückfrage oder mit `--yes`). Er packt das Bundle nach `/opt/orca-server`, meldet bei `ghcr.io` an, führt `orca-server.sh install --start` aus, legt den systemd-Dienst `orca-server.service` an (`Type=oneshot`, `RemainAfterExit`, `After`/`Requires=docker.service`; `up -d` beim Start, `stop` beim Stoppen), aktiviert ihn und verlinkt `/usr/local/bin/orca-server` auf `orca-server.sh`. Danach genügt `sudo orca-server status` (auch `start`, `stop`, `logs`, `update`).

Ein erneuter Aufruf (z. B. mit dem Installer eines neueren Releases) ist ein Upgrade: `.env` und Volumes bleiben, Dateien und `ORCA_VERSION` werden aktualisiert, die Images gezogen und der Stack neu gestartet. `--uninstall` entfernt Container, Dienst und Symlink sowie die Dateien in `/opt/orca-server`; `.env` und die Volumes bleiben, `--uninstall --purge` löscht alles (Rückfrage, `--yes` überspringt sie).

## Voraussetzungen

- Docker mit Compose v2 (`docker compose version`). Unter Windows Docker Desktop, unter Linux Docker Engine mit dem Compose-Plugin.
- Die Ports 80 und 443 sind frei (oder in `.env` mit `ORCA_HTTP_PORT` / `ORCA_HTTPS_PORT` auf andere Ports gelegt, siehe unten).
- Ein GitHub-Zugang mit Leserechten auf das Repository (siehe nächster Abschnitt).

## Bei der privaten Registry anmelden

Das Repository ist privat, darum sind es auch die Images in `ghcr.io`. Einmalig pro Maschine:

1. Auf GitHub ein Personal Access Token (classic) mit der Berechtigung `read:packages` erstellen (Einstellungen → Developer settings → Personal access tokens).
2. Anmelden:

   ```bash
   echo <TOKEN> | docker login ghcr.io -u <github-benutzer> --password-stdin
   ```

   Unter Windows (PowerShell): `docker login ghcr.io -u <github-benutzer>` und das Token als Passwort eingeben. Beide Skripte bieten dafür `login` (`.\orca-server.ps1 login -GhcrUser <benutzer>` bzw. `./orca-server.sh login --user <benutzer>`): Das Token kommt aus der Umgebungsvariable `ORCA_GHCR_TOKEN`, von der Standardeingabe oder aus einer verdeckten Abfrage.

Das gilt auch für `update` und für den Host (`orca-host.ps1`), der die Images `orca-host` und `orca-runner` zieht.

## Manuelle Installation (ZIP)

Die Installer machen dasselbe automatisch; hier die Schritte von Hand. Bundle entpacken und im entpackten Ordner ausführen:

```bash
./orca-server.sh install                                   # lokal, nur HTTP
./orca-server.sh install --url orca.example.ch --tls auto  # öffentlich, mit Let's Encrypt
./orca-server.sh start
```

Unter Windows (PowerShell, Docker Desktop):

```powershell
.\orca-server.ps1 install
.\orca-server.ps1 install -Url orca.example.ch -Tls auto
.\orca-server.ps1 start
```

`install` prüft Docker und Compose, erzeugt `.env` aus `.env.example` (mit zufälligem Datenbank-Passwort, passender `DATABASE_URL` und der Version des Bundles) und erinnert an den Login. Parameter:

| Bash | PowerShell | Standard | Bedeutung |
|---|---|---|---|
| `--url <hostname>` | `-Url` | `localhost` | Öffentlicher Hostname (ohne `https://`) |
| `--tls <modus>` | `-Tls` | `off` | `off`: nur HTTP auf Port 80 (lokal oder hinter einem Reverse-Proxy), `auto`: Let's Encrypt (öffentlicher Hostname nötig), `internal`: selbstsigniertes Zertifikat |
| `--http-port <n>` / `--https-port <n>` | `-HttpPort` / `-HttpsPort` | `80` / `443` | Host-Ports von Caddy (`ORCA_HTTP_PORT`, `ORCA_HTTPS_PORT`) |
| `--version <v>` | `-Version` | Version des Bundles | Version der Images (`ORCA_VERSION`) |
| `--start` | `-Start` | | Nach dem Einrichten Images ziehen und starten (vorher anmelden) |
| `--force` | `-Force` | | Bestehende `.env` neu erzeugen (ändert das Datenbank-Passwort: die vorhandene Datenbank wäre dann nicht mehr erreichbar) |

Eine bestehende `.env` bleibt ohne `--force` unverändert (nur `ORCA_VERSION` wird gesetzt). Weitere Einstellungen (z. B. `ORCA_ADMIN_EMAIL`) stehen kommentiert in `.env`. Die Host-Ports von Caddy lassen sich mit `ORCA_HTTP_PORT` und `ORCA_HTTPS_PORT` ändern (Standard 80 und 443); die Adresse lautet dann z. B. `http://localhost:8080`.

Nach dem Start führt ein Setup-Assistent im Browser durch die Ersteinrichtung (`http://localhost`, bzw. die gewählte Adresse). Die Statusseite für den Instanz-Admin ist unter `<URL>/admin` erreichbar.

## Aus der Desktop-App

Die Desktop-App (`apps/desktop`) kann denselben Stack selbst einrichten und verwalten: **Orca → Lokaler Server…**. Sie legt die Dateien (`docker-compose.yml`, `.env.example`, `Caddyfile`) in ihren Datenordner (unter Windows `%APPDATA%\Orca Desktop\server`), erzeugt `.env` im selben Format wie `orca-server.ps1` und startet, stoppt und aktualisiert den Stack mit `docker compose`. Das Skript `orca-server.ps1`/`.sh` lässt sich auf diesen Ordner anwenden (Skript dorthin kopieren), und umgekehrt. Dabei gilt der Projektname `hello-orca`: zwei Installationen auf einer Maschine teilen sich Container und Volumes. Siehe `apps/desktop/README.md`.

## Befehle

Die Befehle sind in beiden Skripten gleich:

| Befehl | Wirkung |
|---|---|
| `install` | Einrichten, siehe oben |
| `login` | Bei `ghcr.io` anmelden (`--user` / `-GhcrUser`), siehe oben |
| `check`, `url` (nur PowerShell) | Docker-Zustand prüfen (Exit-Code 0, 10 fehlt, 11 Compose fehlt, 12 Daemon antwortet nicht) bzw. die Adresse ausgeben; vom Windows-Installer genutzt |
| `start` | Stack starten (`docker compose up -d --wait`) und die Adresse anzeigen |
| `stop` | Stack anhalten (Container und Daten bleiben bestehen) |
| `status` | Version, Adresse und Zustand der Container |
| `logs [dienst]` | Logs verfolgen (`server`, `postgres`, `caddy`; ohne Angabe alle) |
| `update [version]` | `ORCA_VERSION` setzen (ohne Angabe `latest`), Images ziehen, Stack neu starten |
| `uninstall` | Container entfernen, die Daten (Volumes) bleiben erhalten |
| `uninstall --purge` / `-Purge` | Auch die Volumes löschen (Rückfrage; `--yes` / `-Yes` überspringt sie) |

Der Compose-Projektname ist `hello-orca`; das Netz heisst deshalb `hello-orca_default` und die Volumes `hello-orca_pg-data`, `hello-orca_orca-data` und `hello-orca_caddy-data`.

## Aktualisieren

```bash
./orca-server.sh update 1.2.3    # oder ohne Version: latest
```

`update` ändert nur `ORCA_VERSION` in `.env` und die Images. Die Datenbank-Migrationen laufen beim Start des Servers automatisch. Skripte, `docker-compose.yml` und `Caddyfile` ändern sich dadurch nicht: Den neueren Installer ausführen (er ersetzt die Dateien und behält `.env` und die Daten) oder das neue Bundle des Releases herunterladen und diese Dateien von Hand ersetzen. Das Release nennt Änderungen an diesen Dateien.

## Backup

Alle Daten liegen in drei Docker-Volumes. Wichtig sind vor allem die Datenbank und die Dateien:

```bash
# Datenbank (SQL-Dump)
docker compose --env-file .env exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" "$POSTGRES_DB"' > orca-backup.sql

# Dateien des Servers (Volume orca-data)
docker run --rm -v hello-orca_orca-data:/data:ro -v "$PWD":/backup alpine tar -czf /backup/orca-data.tar.gz -C /data .
```

Zusätzlich `.env` sichern (enthält das Datenbank-Passwort). Das Volume `caddy-data` enthält Zertifikate; es lässt sich neu erzeugen. Wiederherstellen: Stack starten, den Dump mit `psql` einspielen (`docker compose exec -T postgres sh -c 'psql -U "$POSTGRES_USER" "$POSTGRES_DB"' < orca-backup.sql`) und die Dateien in das Volume entpacken. Ein Backup ist erst dann etwas wert, wenn die Wiederherstellung einmal geprobt wurde.

## Host auf Windows (orca-host)

Die Agenten laufen auf den Maschinen der Benutzer, nicht im Server. Unter Windows läuft `orca-host` als Container in Docker Desktop (Hintergrund: `apps/host/README.md` im Repository). Das Bundle enthält dafür `orca-host.ps1`, dessen Standardwerte auf die Images dieser Version zeigen (`ghcr.io/<besitzer>/orca-host:<version>` und `.../orca-runner:<version>`):

```powershell
docker login ghcr.io -u <github-benutzer>
.\orca-host.ps1 join <link>     # Link aus «Hosts» im Web
.\orca-host.ps1 run             # Container «orca-host», startet mit Docker Desktop neu
.\orca-host.ps1 status          # oder: logs, stop
```

- Läuft der Server auf derselben Maschine, hängt das Skript den Host in das Netz `hello-orca_default`. Der Link muss dann auf `http://server:3000/hosts/join/<token>` zeigen (den Host-Teil des Links ersetzen), weil `localhost` im Container der Container selbst ist.
- Mit `-Image` und `-RunnerImage` lassen sich andere Images angeben. Das Runner-Image speichert `join` in der Host-Konfiguration; nach einem Update `join` mit dem neuen Bundle erneut ausführen.
- Die Images ziehen die Registry-Anmeldung von `docker login` (Docker Desktop teilt sie mit dem Daemon).

## Deinstallieren

Mit einem Installer: Windows über _Apps & Features_ oder das Startmenü, Linux mit `sudo bash orca-server-install.sh --uninstall [--purge]` (siehe oben). Mit den Skripten:

```bash
./orca-server.sh uninstall           # Container weg, Daten bleiben
./orca-server.sh uninstall --purge   # alles inklusive Datenbank löschen
```
