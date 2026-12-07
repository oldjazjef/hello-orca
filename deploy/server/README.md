# Orca-Server aus dem Release

Dieses Bundle startet einen Orca-Server (Server, PostgreSQL 17, Caddy) aus den veröffentlichten Docker-Images, ohne Repository-Checkout. Das Bundle gehört zu einem Release: `orca-server-<version>.zip` bzw. `.tar.gz` unter _Assets_ des GitHub-Releases. Die Datei `VERSION` nennt die Version des Bundles.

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

   Unter Windows (PowerShell): `docker login ghcr.io -u <github-benutzer>` und das Token als Passwort eingeben.

Das gilt auch für `update` und für den Host (`orca-host.ps1`), der die Images `orca-host` und `orca-runner` zieht.

## Installation

Bundle entpacken und im entpackten Ordner ausführen:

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

`update` ändert nur `ORCA_VERSION` in `.env` und die Images. Die Datenbank-Migrationen laufen beim Start des Servers automatisch. Skripte, `docker-compose.yml` und `Caddyfile` ändern sich dadurch nicht: Das neue Bundle des Releases herunterladen und diese Dateien ersetzen (`.env` behalten), wenn sich dort etwas geändert hat. Das Release nennt solche Änderungen.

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

```bash
./orca-server.sh uninstall           # Container weg, Daten bleiben
./orca-server.sh uninstall --purge   # alles inklusive Datenbank löschen
```
