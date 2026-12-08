# hello-orca Desktop

hello-orca Desktop ist eine Windows-App (Electron, Installer per NSIS), mit der man sich an einen hello-orca-Server anmeldet, ohne den Browser zu öffnen. Die App ist eine dünne, sichere Hülle: Sie lädt die Adresse des Servers in einem eigenen Fenster. Die Oberfläche selbst liefert der Server aus (`apps/web`).

## Warum eine dünne Hülle

Der hello-orca-Server, PostgreSQL und die Runner-Container bleiben im Docker-Compose-Stack (siehe [Schnellstart](../../README.md#schnellstart-sobald-lauffähig)). Die Datenbank in die App einzubauen wäre schwer, und die Runner brauchen ohnehin Docker. Die App enthält deshalb nur das Fenster, die Einstellungen und die Offline-Ansicht. Wer keinen Server hat, kann ihn aus der App heraus mit Docker einrichten und starten (nächster Abschnitt).

## Installieren

1. Im GitHub-Repository unter **Releases** das neueste Release öffnen.
2. `Orca-Setup-<version>.exe` unter _Assets_ herunterladen und ausführen.
3. Die App ist noch nicht signiert. Windows SmartScreen zeigt deshalb **Windows hat den Computer geschützt**. Dann auf **Weitere Informationen** und **Trotzdem ausführen** klicken.

Eine automatische Aktualisierung gibt es noch nicht. Ein neues Release muss man von Hand installieren. Die automatische Aktualisierung (electron-updater) kann private GitHub-Releases nur mit einem Token lesen; das ist ein späterer Schritt.

## Server einrichten

Beim ersten Start fragt die App nach der Server-Adresse:

- Lokaler Docker-Stack: `http://localhost`
- Eigener Server: `https://orca.example.ch`

Die App übernimmt nur die Origin der Adresse (Schema, Host und Port). Pfad, Query und Hash werden verworfen. Erlaubt sind `http://` und `https://`. Ohne Schema wird `http://` ergänzt.

Mit **Verbindung testen** prüft die App `GET /api/health` des Servers. Mit **Speichern und verbinden** wird die Adresse in `config.json` im Benutzerprofil gespeichert (unter Windows `%APPDATA%\Orca Desktop\config.json`, beim Entwickeln `Orca Desktop (Entwicklung)`) und der Server geladen.

Die Adresse lässt sich später im Menü unter **hello-orca → Server ändern…** anpassen.

Die Umgebungsvariable `ORCA_SERVER_URL` hat Vorrang vor der gespeicherten Adresse, sofern sie gültig ist. Das ist praktisch für Tests oder für eine feste Installation.

Ist der Server nicht erreichbar, zeigt die App die Offline-Ansicht mit der Adresse und dem technischen Grund. Dort gibt es die Schaltflächen **Erneut versuchen** und **Server ändern**.

## Lokaler Server

Unter **hello-orca → Lokaler Server…** (oder in der Offline-Ansicht über **Keinen Server? Lokalen Server starten**) richtet die App denselben Docker-Compose-Stack ein wie das Server-Bundle (`deploy/server`, siehe dort): Server, PostgreSQL 17 und Caddy, Projektname `hello-orca`. Voraussetzung ist eine Docker-kompatible Engine mit Compose v2 und laufendem Daemon (Docker Desktop, Rancher Desktop im dockerd-Modus, Docker Engine unter Linux); die Seite prüft das und nennt Fehler auf Deutsch, bei nicht antwortendem Daemon mit dem Fehlertext von `docker info` und dem Hinweis, bei Rancher Desktop die Container Engine dockerd (moby) zu wählen (im containerd-Modus gibt es keinen Docker-Daemon).

- **Installieren:** Die App kopiert `docker-compose.yml`, `.env.example` und `Caddyfile` (als Ressourcen im Paket, in der Entwicklung aus `dist/server-bundle`) in den Ordner `server` im Benutzerprofil (unter Windows `%APPDATA%\Orca Desktop\server`) und schreibt `.env` im selben Format wie `orca-server.ps1`: zufälliges Datenbank-Passwort mit passender `DATABASE_URL`, `ORCA_PUBLIC_URL`, `ORCA_TLS_MODE`, `ORCA_VERSION`, `ORCA_HTTP_PORT`, `ORCA_HTTPS_PORT`. Die Skripte des Bundles können denselben Ordner verwalten. Eine vorhandene `.env` wird nie neu erzeugt (das Passwort bliebe sonst nicht zur Datenbank passend), nur die Einstellungen werden angepasst.
- **Einstellungen:** Hostname (Standard `localhost`), TLS (`off`, `internal`, `auto`; Standard `off` für lokal), Version des Server-Images (wird beim Laden einer Image-Datei übernommen; Standard: Version der App, bei Entwicklungsversionen wie `0.0.0` gilt `latest`) und die Ports (Standard 80 und 443; bei einem anderen HTTP-Port lautet die Adresse z. B. `http://localhost:8080`). Änderungen wirken bei laufendem Stack sofort (`docker compose up -d`), sonst beim nächsten Start.
- **Image laden:** Das Server-Image kommt als Datei aus dem Release (`orca-server-image-<version>.tar.gz`), eine Registry-Anmeldung gibt es nicht. **Image-Datei wählen …** öffnet einen Dateidialog (`*.tar.gz`, `*.tar`), **Image laden** führt `docker load -i <datei>` aus. Die Datei von Hand herunterladen; die App lädt nichts selbst.
- **Starten / Stoppen / Aktualisieren:** `docker compose up -d` (fehlende öffentliche Images wie PostgreSQL und Caddy zieht die App vorher mit `docker pull`; das Server-Image nie: Fehlt es, meldet die Seite, dass die Image-Datei zu laden ist), `stop`, bzw. **Aktualisieren** = neue Image-Datei wählen: Die App lädt sie, setzt die Version aus dem Image und startet mit `up -d` neu. Der Status der drei Dienste (`docker compose ps --format json`) wird alle paar Sekunden aktualisiert, die Logs (letzte 200 Zeilen) lassen sich live mitlesen.
- **Entfernen:** **Container entfernen** (`docker compose down`) lässt die Daten (Volumes) bestehen. **Container und Daten löschen…** entfernt auch die Volumes und fragt vorher in einem Dialog nach.
- **Mit diesem Server verbinden:** Ist der Stack gesund, setzt die App ihre Server-Adresse auf den lokalen Server und lädt ihn. Die Statusseite des laufenden Servers öffnet **hello-orca → Server-Status öffnen** (`<Adresse>/admin`).
- **Mit der App mitstarten:** Die Option (Standard aus) startet den eingerichteten Stack beim Start der App. Sie steht in `local-server.json` im Benutzerprofil.

Docker wird ohne Shell mit Argumentlisten gestartet (Arbeitsordner = Serverordner). Die Seite spricht mit dem Hauptprozess nur über den Kanal `orca:local-server`; Anfragen werden dort mit Zod geprüft (`src/ipc.ts`), ebenso die Antworten vor dem Senden.

## Sicherheit

- Die Seite des Servers läuft ohne Zugriff auf Node.js (`contextIsolation`, `sandbox`, kein `nodeIntegration`).
- Die App lädt nur die Origin des konfigurierten Servers. Andere Adressen öffnen sich im Standardbrowser, sofern sie http oder https verwenden. Neue Fenster der App werden nicht geöffnet.
- Berechtigungen (Kamera, Mikrofon, Standort usw.) werden abgelehnt. Erlaubt sind nur Benachrichtigungen und das Schreiben in die Zwischenablage.
- Die IPC-Kanäle nehmen nur Aufrufe aus den eigenen Seiten (Einstellungen, Offline, Lokaler Server) an. Eingaben werden mit Zod geprüft.

## Entwicklung

Voraussetzungen: Node 22 und pnpm (siehe Wurzel-README).

```bash
pnpm install
pnpm --filter @orca/desktop start      # baut und startet die App aus dem Quellcode
pnpm --filter @orca/desktop test       # Unit-Tests (vitest)
pnpm --filter @orca/desktop typecheck
pnpm --filter @orca/desktop lint
```

Der Quellcode liegt in `src/`. `src/local-server/` enthält die Verwaltung des lokalen Servers: `config.ts` (Einstellungen, Versionsauflösung), `env-file.ts` (`.env` lesen/schreiben), `compose-status.ts` (Auswertung von `docker compose ps`), `runner.ts` (Schnittstelle `CommandRunner`, in Tests ersetzt), `manager.ts` (Abläufe) und `handler.ts` (Anfragen der Seite). `src/config.ts`, `src/navigation.ts` und `src/server-check.ts` sind reine Logik und per Test abgedeckt. `src/renderer/` enthält die Einstellungs-, die Offline- und die Seite «Lokaler Server» als klassische Skripte; `scripts/copy-static.mjs` kopiert die HTML- und CSS-Dateien nach `dist/renderer` und die Dateien des Server-Bundles (aus `deploy/server` und `docker/Caddyfile`) nach `dist/server-bundle`; der Installer legt sie als `extraResources` unter `resources/server` ab.

## Installer bauen

Der Windows-Installer entsteht auf einem Windows-Rechner (oder im Workflow):

```bash
pnpm --filter @orca/desktop package:win
```

Das Ergebnis liegt in `apps/desktop/release/Orca-Setup-0.0.0.exe`. Unter Linux lässt sich zum Testen des Pakets ein unpacktes Verzeichnis bauen:

```bash
pnpm --filter @orca/desktop exec electron-builder --config electron-builder.config.cjs --linux dir --publish never
```

Die Version kommt beim Aufruf per `-c.extraMetadata.version=X.Y.Z`. Ohne Angabe gilt `0.0.0` aus der `package.json`.

## Release erstellen

1. Auf GitHub unter **Actions → Release → Run workflow** den Workflow auf `main` starten. Er erhöht die Version (patch, minor oder major) oder nimmt eine exakte Version. Er legt das Release mit dem Tag `vX.Y.Z` an.
2. Der Workflow `_desktop.yml` baut den Installer auf einem Windows-Runner und hängt `Orca-Setup-X.Y.Z.exe` an das Release. Die Release-Notizen enthalten den Hinweis zu SmartScreen.
3. Alternativ ein Release von Hand veröffentlichen (Tag `vX.Y.Z` auf `main`). Den Installer eines bestehenden Releases kann man unter **Actions → Desktop-Build → Run workflow** mit dem Tag neu bauen.

Der Workflow `desktop-check.yml` läuft bei jedem Pull Request, der diesen Ordner ändert. Er prüft Typen, Lint, Tests und baut den Installer als Artefakt.

## Signierung (später)

Die App ist noch nicht signiert. Dafür braucht es ein Code-Signing-Zertifikat. Die Secrets im Repository sind `CSC_LINK` (das Zertifikat, base64 oder URL) und `CSC_KEY_PASSWORD`. In `_desktop.yml` die Zeile `CSC_IDENTITY_AUTO_DISCOVERY: 'false'` entfernen und die beiden auskommentierten Zeilen aktivieren. Zertifikate, Passwörter oder Schlüssel gehören nie ins Repository.
