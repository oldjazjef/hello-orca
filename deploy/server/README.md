# hello-orca-Server aus dem Release

Dieses Bundle startet einen hello-orca-Server (Server, PostgreSQL 17, Caddy) aus einem Docker-Image, das als Datei am Release hängt, ohne Repository-Checkout und ohne Registry-Anmeldung. Zu jedem Release gehören unter _Assets_ des GitHub-Releases die Image-Datei `orca-server-image-<version>.tar.gz`, zwei Installer (empfohlen, siehe unten) und das Bundle als `orca-server-<version>.zip` bzw. `.tar.gz` für die manuelle Installation. Für Host-Maschinen gibt es zusätzlich `orca-host-images-<version>.tar.gz`. Die Datei `VERSION` nennt die Version des Bundles.

## Installer (empfohlen)

Die Installer richten alles ein: Docker prüfen, Dateien ablegen, `.env` erzeugen, die Image-Datei laden (`docker load`) und den Server starten. Es braucht weder ein GitHub-Konto noch ein Token: **Vorher die Datei `orca-server-image-<version>.tar.gz` aus dem Release herunterladen** (am besten neben den Installer legen) und im Installer darauf verweisen (siehe «Image-Datei»). PostgreSQL (`postgres:17`) und Caddy (`caddy:2`) sind öffentliche Docker-Hub-Images, die Docker beim ersten Start selbst lädt.

**Setup-Code (alle Installationswege):** `install` erzeugt zufällig `ORCA_SETUP_TOKEN` in `.env` und zeigt den Code am Ende an (auch `orca-server setup-code`). Das Setup-Formular im Browser verlangt ihn, damit nicht der erste Besucher einer frisch erreichbaren Instanz zum Admin wird.

### Windows: `Orca-Server-Setup-<version>.exe`

Das Setup ist noch nicht signiert: Windows SmartScreen warnt beim Start, **Weitere Informationen** → **Trotzdem ausführen**. Es braucht Administratorrechte (UAC-Abfrage).

1. **Docker:** Das Setup prüft, ob eine Docker-kompatible Engine mit Compose v2 antwortet (Docker Desktop, Rancher Desktop im dockerd-Modus; die Docker-CLI wird im PATH und an den bekannten Orten gesucht, z. B. `%USERPROFILE%\.rd\bin`). Nur wenn gar keine Engine (auch kein Rancher Desktop oder Podman) gefunden wird, bietet es an, Docker Desktop mit `winget install -e --id Docker.DockerDesktop` zu installieren (oder die Download-Seite zu öffnen). Antwortet der Daemon nicht, startet das Setup die installierte Engine (Rancher Desktop hat Vorrang; Docker Desktop wird nie gestartet, wenn nur Rancher Desktop installiert ist) und wartet bis zu fünf Minuten. Klappt das nicht oder läuft Rancher Desktop im containerd-Modus, erscheint ein Dialog mit Grund, Fehlertext von `docker info` und Hinweisen; **Wiederholen** prüft erneut, **Abbrechen** beendet das Setup (bei `/S` ohne Dialog, mit Meldung im Protokoll).
2. **Konfiguration:** Öffentliche Adresse (Standard `localhost`), TLS-Modus (`off`, `internal`, `auto`), HTTP- und HTTPS-Port (80 / 443).
3. **Image-Datei und Start:** Dateiauswahl für `orca-server-image-<version>.tar.gz` (vorausgefüllt, wenn die Datei neben `Setup.exe` liegt) und die Wahl «Server nach der Installation starten». Ohne Datei lässt sich der Server nicht starten.
4. Das Setup führt `orca-server.ps1 install -ImageFile <pfad> -Start` aus: Es lädt das Image (`docker load`), richtet ein und startet (die Ausgabe steht im Protokoll des Setups). Danach legt es die Startmenü-Einträge an und zeigt den **Setup-Code** für die Ersteinrichtung im Browser an (Protokoll und Meldung; später erneut mit `orca-server.ps1 setup-code`).

Wo was liegt:

| Ort | Inhalt |
|---|---|
| `C:\Program Files\Orca Server` | Uninstaller und Icon |
| `C:\ProgramData\Orca Server` | Bundle (`docker-compose.yml`, `Caddyfile`, `.env.example`, `orca-server.ps1`, `orca-host.ps1`, `VERSION`, `README.md`) und `.env` mit der Konfiguration |

`.env` und Bundle liegen bewusst zusammen in `ProgramData`: Die Skripte und Compose erwarten sie im selben Ordner, und die Einträge im Startmenü laufen ohne Administratorrechte. Normale Benutzer dürfen den Ordner lesen (und damit auch das Datenbank-Passwort in `.env`), aber nicht ändern; `update` und `install` brauchen darum eine PowerShell als Administrator. Wer die Docker-Engine bedienen darf (bei Docker Desktop die Gruppe `docker-users`), hat ohnehin Zugriff auf alle Container.

Startmenü, Ordner **Orca Server**: _hello-orca öffnen_ (die Adresse des Servers), _Server-Status_ (`<URL>/admin`), _Server starten_, _Server stoppen_, _Logs anzeigen_ und _Deinstallieren_.

**Autostart:** Die Container haben `restart: unless-stopped` und starten daher mit der Docker-Engine. Dafür muss die Engine bei der Anmeldung starten (Docker Desktop: **Settings → General → Start Docker Desktop when you sign in**; Rancher Desktop: **Preferences → Application → Behavior → Automatically start at login**); das Setup ändert diese Einstellung nicht.

**Upgrade:** Ein neueres Setup über eine bestehende Installation ausführen. Die Konfigurationsseite entfällt: `.env` und alle Daten bleiben erhalten. Auf der Seite «Image-Datei» die Datei der neuen Version wählen; das Setup lädt sie, setzt `ORCA_VERSION` auf deren Version, aktualisiert die Dateien und startet neu.

**Deinstallieren:** Über _Apps & Features_ (Eintrag «Orca Server» mit Version) oder das Startmenü. Der Uninstaller entfernt die Container (`orca-server.ps1 uninstall`) und fragt, ob auch die Daten (Datenbank, Dateien, Zertifikate) gelöscht werden sollen; Standard ist «Nein». Bei «Nein» bleibt auch `.env` im Ordner `ProgramData\Orca Server` liegen (es enthält das Datenbank-Passwort), eine spätere Installation übernimmt beides.

**Stille Installation** (für Administratoren): `Orca-Server-Setup-<version>.exe /S /IMAGE=C:\Downloads\orca-server-image-<version>.tar.gz /URL=orca.example.ch /TLS=auto /HTTPPORT=80 /HTTPSPORT=443` (optional `/NOSTART`). Ohne `/IMAGE=` sucht das Setup `orca-server-image-*.tar.gz` neben `Setup.exe`. Ohne `/D=` wird nach `C:\Program Files\Orca Server` installiert.

Der Host (`orca-host.ps1`) ist im Setup enthalten, wird aber nicht eingerichtet; siehe «Host auf Windows».

### Linux: `orca-server-install.sh`

Eine einzige Datei, das Bundle ist eingebettet (kein Zugriff auf das Repository nötig). Die Image-Datei `orca-server-image-<version>.tar.gz` vorher herunterladen. Als root ausführen:

```bash
sudo bash orca-server-install.sh                                 # interaktiv, mit Rückfragen (auch nach dem Pfad der Image-Datei)
sudo bash orca-server-install.sh --yes --image-file ./orca-server-image-<version>.tar.gz \
  --url orca.example.ch --tls auto                                  # ohne Rückfragen
```

| Option | Bedeutung |
|---|---|
| `--image-file <pfad>` | Image-Datei `orca-server-image-<version>.tar.gz`; ohne Angabe sucht der Installer sie neben sich und im aktuellen Ordner, sonst fragt er (interaktiv) nach dem Pfad |
| `--version <x.y.z>` | erwartete Version (Standard: die Version der Image-Datei); passt sie nicht zur Datei, bricht der Installer ab |
| `--url`, `--tls`, `--http-port`, `--https-port` | wie bei `orca-server.sh install` (Standard: `localhost`, `off`, 80, 443) |
| `--no-start` | nur einrichten, nicht starten |
| `--yes` | keine Rückfragen; Docker wird bei Bedarf installiert |
| `--uninstall [--purge]` | entfernen; `--purge` löscht auch die Daten |

Ablauf: Fehlt Docker (mit Compose v2), installiert der Installer es mit dem offiziellen Skript von `get.docker.com` (nach Rückfrage oder mit `--yes`). Er packt das Bundle nach `/opt/orca-server`, führt `orca-server.sh install --image-file <pfad> --start` aus (lädt das Image mit `docker load`), legt den systemd-Dienst `orca-server.service` an (`Type=oneshot`, `RemainAfterExit`, `After`/`Requires=docker.service`; `up -d` beim Start, `stop` beim Stoppen), aktiviert ihn und verlinkt `/usr/local/bin/orca-server` auf `orca-server.sh`. Danach genügt `sudo orca-server status` (auch `start`, `stop`, `logs`, `update`).

Ein erneuter Aufruf (z. B. mit dem Installer eines neueren Releases und dessen Image-Datei) ist ein Upgrade: `.env` und Volumes bleiben, Dateien und `ORCA_VERSION` werden aktualisiert, das neue Image geladen und der Stack neu gestartet. `--uninstall` entfernt Container, Dienst und Symlink sowie die Dateien in `/opt/orca-server`; `.env` und die Volumes bleiben, `--uninstall --purge` löscht alles (Rückfrage, `--yes` überspringt sie).

## Voraussetzungen

- Docker mit Compose v2 (`docker compose version`). Unterstützt wird jede Docker-kompatible Engine: unter Windows Docker Desktop oder Rancher Desktop (Container Engine **dockerd (moby)**, nicht containerd), Podman Desktop mit Docker-Kompatibilität; unter Linux Docker Engine mit dem Compose-Plugin (oder Podman mit Docker-Socket).
- Die Ports 80 und 443 sind frei (oder in `.env` mit `ORCA_HTTP_PORT` / `ORCA_HTTPS_PORT` auf andere Ports gelegt, siehe unten).
- Die Image-Datei `orca-server-image-<version>.tar.gz` des Releases (siehe nächster Abschnitt). Ein GitHub-Konto oder Token ist nicht nötig.

## Image-Datei

Das Server-Image hängt als Datei am Release: `orca-server-image-<version>.tar.gz` (`docker save`, gzip; enthält `ghcr.io/<besitzer>/orca-server:<version>`). Sie wird von Hand heruntergeladen (Browser, `gh release download` oder `curl`) und mit `docker load` geladen. Eine Registry-Anmeldung entfällt, und die Compose-Datei zieht das Server-Image nie aus einer Registry (`pull_policy: never`); fehlt es, sagt `start` das klar. Das Entpacken ist nicht nötig, `docker load` liest `.tar.gz` und `.tar`.

```bash
./orca-server.sh load ./orca-server-image-1.2.3.tar.gz      # nur laden
./orca-server.sh install --image-file ./orca-server-image-1.2.3.tar.gz   # laden und einrichten
```

Wo die Skripte die Datei nicht angegeben bekommen, suchen sie `orca-server-image-*.tar.gz` neben dem Skript und im aktuellen Ordner (bei mehreren gewinnt die höchste Version).

## Manuelle Installation (ZIP)

Die Installer machen dasselbe automatisch; hier die Schritte von Hand. Bundle entpacken und im entpackten Ordner ausführen:

```bash
./orca-server.sh install --image-file ./orca-server-image-1.2.3.tar.gz                                   # lokal, nur HTTP
./orca-server.sh install --image-file ./orca-server-image-1.2.3.tar.gz --url orca.example.ch --tls auto  # öffentlich, mit Let's Encrypt
./orca-server.sh start
```

Unter Windows (PowerShell, Docker Desktop oder Rancher Desktop mit dockerd):

```powershell
.\orca-server.ps1 install -ImageFile .\orca-server-image-1.2.3.tar.gz
.\orca-server.ps1 install -ImageFile .\orca-server-image-1.2.3.tar.gz -Url orca.example.ch -Tls auto
.\orca-server.ps1 start
```

`install` prüft Docker und Compose, erzeugt `.env` aus `.env.example` (mit zufälligem Datenbank-Passwort, passender `DATABASE_URL` und der Version des Bundles) und lädt dabei die Image-Datei (siehe oben). Parameter:

| Bash | PowerShell | Standard | Bedeutung |
|---|---|---|---|
| `--url <hostname>` | `-Url` | `localhost` | Öffentlicher Hostname (ohne `https://`) |
| `--tls <modus>` | `-Tls` | `off` | `off`: nur HTTP auf Port 80 (lokal oder hinter einem Reverse-Proxy), `auto`: Let's Encrypt (öffentlicher Hostname nötig), `internal`: selbstsigniertes Zertifikat |
| `--http-port <n>` / `--https-port <n>` | `-HttpPort` / `-HttpsPort` | `80` / `443` | Host-Ports von Caddy (`ORCA_HTTP_PORT`, `ORCA_HTTPS_PORT`) |
| `--image-file <pfad>` | `-ImageFile` | Suche neben dem Skript und im aktuellen Ordner | Image-Datei, die vor dem Einrichten geladen wird; `ORCA_VERSION` wird aus ihr gesetzt |
| `--version <v>` | `-Version` | Version der Image-Datei (ohne Datei: des Bundles) | erwartete Version (`ORCA_VERSION`); muss zur Datei passen |
| `--start` | `-Start` | | Nach dem Einrichten starten (das Server-Image muss geladen sein) |
| `--force` | `-Force` | | Bestehende `.env` neu erzeugen (ändert das Datenbank-Passwort: die vorhandene Datenbank wäre dann nicht mehr erreichbar) |

Eine bestehende `.env` bleibt ohne `--force` unverändert (nur `ORCA_VERSION` wird gesetzt). Weitere Einstellungen (z. B. `ORCA_ADMIN_EMAIL`) stehen kommentiert in `.env`. Die Host-Ports von Caddy lassen sich mit `ORCA_HTTP_PORT` und `ORCA_HTTPS_PORT` ändern (Standard 80 und 443); die Adresse lautet dann z. B. `http://localhost:8080`.

Nach dem Start führt ein Setup-Assistent im Browser durch die Ersteinrichtung (`http://localhost`, bzw. die gewählte Adresse). Die Statusseite für den Instanz-Admin ist unter `<URL>/admin` erreichbar.

## Aus der Desktop-App

Die Desktop-App (`apps/desktop`) kann denselben Stack selbst einrichten und verwalten: **hello-orca → Lokaler Server…**. Das Server-Image lädt man dort mit **Image-Datei wählen** und **Image laden** aus `orca-server-image-<version>.tar.gz`. Sie legt die Dateien (`docker-compose.yml`, `.env.example`, `Caddyfile`) in ihren Datenordner (unter Windows `%APPDATA%\Orca Desktop\server`), erzeugt `.env` im selben Format wie `orca-server.ps1` und startet, stoppt und aktualisiert den Stack mit `docker compose`. Das Skript `orca-server.ps1`/`.sh` lässt sich auf diesen Ordner anwenden (Skript dorthin kopieren), und umgekehrt. Dabei gilt der Projektname `hello-orca`: zwei Installationen auf einer Maschine teilen sich Container und Volumes. Siehe `apps/desktop/README.md`.

## Befehle

Die Befehle sind in beiden Skripten gleich:

| Befehl | Wirkung |
|---|---|
| `install` | Einrichten, siehe oben |
| `load <pfad>` | Image-Datei laden (`docker load`) und prüfen, dass das Image zu `ORCA_VERSION` passt (sonst Fehlermeldung mit beiden Versionen), siehe oben |
| `check`, `url` (nur PowerShell) | Docker-Zustand prüfen (Exit-Code 0, 10 fehlt, 11 Compose fehlt, 12 Daemon antwortet nicht) bzw. die Adresse ausgeben; vom Windows-Installer genutzt |
| `start` | Stack starten (`docker compose up -d --wait`) und die Adresse anzeigen |
| `stop` | Stack anhalten (Container und Daten bleiben bestehen) |
| `status` | Version, Adresse und Zustand der Container |
| `logs [dienst]` | Logs verfolgen (`server`, `postgres`, `caddy`; ohne Angabe alle) |
| `update [pfad]` | Neue Image-Datei laden, `ORCA_VERSION` auf deren Version setzen, Stack neu starten (ohne Pfad: Datei neben dem Skript bzw. im aktuellen Ordner) |
| `uninstall` | Container entfernen, die Daten (Volumes) bleiben erhalten |
| `uninstall --purge` / `-Purge` | Auch die Volumes löschen (Rückfrage; `--yes` / `-Yes` überspringt sie) |

Der Compose-Projektname ist `hello-orca`; das Netz heisst deshalb `hello-orca_default` und die Volumes `hello-orca_pg-data`, `hello-orca_orca-data` und `hello-orca_caddy-data`.

## Aktualisieren

```bash
./orca-server.sh update ./orca-server-image-1.2.3.tar.gz
```

Die Image-Datei der neuen Version aus dem Release herunterladen. `update` lädt sie, setzt `ORCA_VERSION` in `.env` auf die Version der Datei und startet neu. Die Datenbank-Migrationen laufen beim Start des Servers automatisch. Skripte, `docker-compose.yml` und `Caddyfile` ändern sich dadurch nicht: Den neueren Installer ausführen (er ersetzt die Dateien und behält `.env` und die Daten) oder das neue Bundle des Releases herunterladen und diese Dateien von Hand ersetzen. Das Release nennt Änderungen an diesen Dateien.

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

Die Agenten laufen auf den Maschinen der Benutzer, nicht im Server. Unter Windows läuft `orca-host` als Container in der Docker-Engine (Docker Desktop oder Rancher Desktop mit dockerd) (Hintergrund: `apps/host/README.md` im Repository). Das Bundle enthält dafür `orca-host.ps1`, dessen Standardwerte auf die Images dieser Version zeigen (`ghcr.io/<besitzer>/orca-host:<version>` und `.../orca-runner:<version>`). Die Images kommen ebenfalls als Datei aus dem Release, `orca-host-images-<version>.tar.gz` (enthält beide); sie werden mit `docker load` geladen, die Namen stimmen dann mit den Standardwerten überein:

```powershell
docker load -i .\orca-host-images-<version>.tar.gz   # einmalig je Version, keine Registry-Anmeldung nötig
.\orca-host.ps1 join <link>     # Link aus «Hosts» im Web
.\orca-host.ps1 run             # Container «orca-host», startet mit der Docker-Engine neu
.\orca-host.ps1 status          # oder: logs, stop
```

- Läuft der Server auf derselben Maschine, hängt das Skript den Host in das Netz `hello-orca_default`. Der Link muss dann auf `http://server:3000/hosts/join/<token>` zeigen (den Host-Teil des Links ersetzen), weil `localhost` im Container der Container selbst ist.
- Mit `-Image` und `-RunnerImage` lassen sich andere Images angeben. Das Runner-Image speichert `join` in der Host-Konfiguration; nach einem Update `join` mit dem neuen Bundle erneut ausführen.
- Die Images müssen lokal geladen sein; `orca-host.ps1` zieht nichts aus einer Registry. Nach einem Update `docker load` mit der neuen Datei ausführen und `join` erneut.

## Fehlerbehebung

### Setup wartet auf den Docker-Daemon

Das Setup zeigt «Warte auf … (n/60)» und bricht nach fünf Minuten ab. Prüfen, in dieser Reihenfolge:

1. Diagnose von Hand: `.\orca-server.ps1 check` (Ordner `%ProgramData%\Orca Server`) nennt Engine, Kontext und den Fehlertext von `docker info`. Exit-Codes: 0 bereit, 10 keine Engine gefunden, 11 Compose v2 fehlt, 12 Daemon antwortet nicht, 13 Rancher Desktop im containerd-Modus (bzw. Engine ohne Docker-CLI).
2. **Rancher Desktop:** Unter **Preferences → Container Engine** **dockerd (moby)** wählen (nicht containerd) und warten, bis Rancher Desktop «bereit» meldet; danach im Setup **Wiederholen**. Rancher Desktop nicht als Administrator starten.
3. **Docker Desktop:** Lizenz akzeptieren und warten, bis **Engine running** erscheint. Hilft das nicht: `wsl --update` ausführen oder neu starten. Bei «permission denied» den Benutzer in die Gruppe `docker-users` aufnehmen und neu anmelden.
4. Engine von Hand starten und das Setup erneut ausführen; `docker info` muss ohne Fehler laufen.

Unter Linux zeigt der Installer den Fehlertext von `docker info`: Daemon starten (`sudo systemctl start docker`), bei «permission denied» Benutzer zur Gruppe `docker` hinzufügen (`sudo usermod -aG docker $USER`, neu anmelden); bei rootless Docker oder Podman muss `DOCKER_HOST` auf den Socket zeigen.

## Deinstallieren

Mit einem Installer: Windows über _Apps & Features_ oder das Startmenü, Linux mit `sudo bash orca-server-install.sh --uninstall [--purge]` (siehe oben). Mit den Skripten:

```bash
./orca-server.sh uninstall           # Container weg, Daten bleiben
./orca-server.sh uninstall --purge   # alles inklusive Datenbank löschen
```
