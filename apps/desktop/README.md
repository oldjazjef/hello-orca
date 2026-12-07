# Orca Desktop

Orca Desktop ist eine Windows-App (Electron, Installer per NSIS), mit der man sich an einen Orca-Server anmeldet, ohne den Browser zu öffnen. Die App ist eine dünne, sichere Hülle: Sie lädt die Adresse des Servers in einem eigenen Fenster. Die Oberfläche selbst liefert der Server aus (`apps/web`).

## Warum eine dünne Hülle

Der Orca-Server, PostgreSQL und die Runner-Container bleiben im Docker-Compose-Stack (siehe [Schnellstart](../../README.md#schnellstart-sobald-lauffähig)). Die Datenbank in die App einzubauen wäre schwer, und die Runner brauchen ohnehin Docker. Die App enthält deshalb nur das Fenster, die Einstellungen und die Offline-Ansicht.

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

Die Adresse lässt sich später im Menü unter **Orca → Server ändern…** anpassen.

Die Umgebungsvariable `ORCA_SERVER_URL` hat Vorrang vor der gespeicherten Adresse, sofern sie gültig ist. Das ist praktisch für Tests oder für eine feste Installation.

Ist der Server nicht erreichbar, zeigt die App die Offline-Ansicht mit der Adresse und dem technischen Grund. Dort gibt es die Schaltflächen **Erneut versuchen** und **Server ändern**.

## Sicherheit

- Die Seite des Servers läuft ohne Zugriff auf Node.js (`contextIsolation`, `sandbox`, kein `nodeIntegration`).
- Die App lädt nur die Origin des konfigurierten Servers. Andere Adressen öffnen sich im Standardbrowser, sofern sie http oder https verwenden. Neue Fenster der App werden nicht geöffnet.
- Berechtigungen (Kamera, Mikrofon, Standort usw.) werden abgelehnt. Erlaubt sind nur Benachrichtigungen und das Schreiben in die Zwischenablage.
- Die IPC-Kanäle nehmen nur Aufrufe aus den eigenen Seiten (Einstellungen und Offline) an. Eingaben werden mit Zod geprüft.

## Entwicklung

Voraussetzungen: Node 22 und pnpm (siehe Wurzel-README).

```bash
pnpm install
pnpm --filter @orca/desktop start      # baut und startet die App aus dem Quellcode
pnpm --filter @orca/desktop test       # Unit-Tests (vitest)
pnpm --filter @orca/desktop typecheck
pnpm --filter @orca/desktop lint
```

Der Quellcode liegt in `src/`. `src/config.ts`, `src/navigation.ts` und `src/server-check.ts` sind reine Logik und per Test abgedeckt. `src/renderer/` enthält die Einstellungs- und die Offline-Seite als klassische Skripte; `scripts/copy-static.mjs` kopiert die HTML- und CSS-Dateien nach `dist/renderer`.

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
