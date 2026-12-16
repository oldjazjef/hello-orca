# hello-orca

hello-orca ist eine selbst gehostete Web-App, in der Menschen und KI-Agenten (Claude Code CLI, Codex CLI) in einem gemeinsamen Chat an Projekten mit gemeinsamen Git-Repositories zusammenarbeiten, einzeln oder in Teams.

## Funktionen

- **Chat als Steuerzentrale:** Pro Projekt ein Echtzeit-Chat mit @mentions an Teams und Agents, Threads, Datei- und Bild-Uploads und Live-Updates. Ohne @ antwortet der Koordinator.
- **Teams und Agents:** Team-Vorlagen im Workspace, Teams mit Agents im Projekt. Jeder Agent hat eine Capability (`claude`, `codex`), ein eigenes Modell, einen Berechtigungsmodus (`Nur lesen` bis `Alles erlaubt`) und eine Rolle.
- **Koordinator und Pläne:** Der Koordinator zerlegt grössere Aufgaben in einen Plan mit Teilaufgaben und Abhängigkeiten. Pläne brauchen standardmässig die Freigabe eines Menschen und lassen sich vorher bearbeiten.
- **Jobs:** Warteschlange mit Queue-Grund, parallele Jobs je Projekt, Live-Ausgabe im Job-Thread, Zeit- und Rundenlimit, Abbrechen und erneuter Versuch. Erreicht ein Agent sein Nutzungslimit, wartet der Job und läuft danach weiter.
- **Change Sets und Merge:** Je Job ein Pull Request pro geändertem Repository. Freigabe und Merge durch berechtigte Menschen, Merge-Reihenfolge, Konfliktjobs und auf Wunsch «Automatisch mergen» nach grünen Checks.
- **Harness als Plugins:** Was ein Agent im Runner darf und kann, steckt in zwölf Plugins, die je Projekt unter Einstellungen → Harness ein- und ausgeschaltet und eingestellt werden: Ablage, Board, Runner-Browser, eigene MCP-Server, Variablen und Geheimnisse, Prüfbefehl vor dem PR, Sitzung fortsetzen, geplante Jobs, Projektgedächtnis, Verbrauch und Kosten, Netzwerk-Allowlist, Sandbox-Grenzen. Siehe [docs/harness.md](docs/harness.md).
- **Hosts und Anmeldungen:** Eigene Maschinen verbinden sich ausgehend. Die Logins von Claude, Codex und GitHub lassen sich direkt in hello-orca erneuern; die Zugangsdaten bleiben auf dem Host.
- **Konten und Rollen:** Lokale Konten, Workspaces mit Owner, Admin und Member, Einladungslinks als einziger Registrierungsweg, Audit-Log, Server-Status für Admins. Projekte lassen sich endgültig löschen.
- **Clients:** Angular-Web (wird vom Server ausgeliefert), Desktop-App für Windows (Electron) und Mobile-App (Flutter, Android-APK im Release).

Noch offen: Push-Benachrichtigungen und QR-Scan in der Mobile-App, ein iOS-Build und ein ausführlicher Lauf mit allen echten Anmeldungen (siehe [apps/mobile](apps/mobile/README.md) und [images/runner](images/runner/README.md)). Die Architektur unten beschreibt das Zielbild aus [docs/functional-requirements.md](docs/functional-requirements.md).

## Screenshots

Die Bilder zeigen eine Demo-Instanz mit erfundenen Daten (Workspace «Nordlicht Studio», Projekt «Wetter-App»).

**Übersicht:** Projekte, Hosts mit Auslastung und Team-Vorlagen.

![Übersicht des Workspaces](docs/screenshots/uebersicht.png)

**Projekt-Chat mit Plan:** Der Koordinator legt einen Plan vor, die Teilaufgaben laufen als Jobs mit Abhängigkeiten.

![Projekt-Chat mit Plan des Koordinators](docs/screenshots/chat-plan.png)

**Job-Thread:** Live-Ausgabe, Branch, Modell und Host eines laufenden Jobs.

![Job-Thread mit Live-Ausgabe](docs/screenshots/job-thread.png)

**Change Set:** Pull Request mit Prüfstand, Freigabe und Merge durch einen Menschen.

![Change Set zur Freigabe](docs/screenshots/change-set.png)

**Board:** Gemeinsames Whiteboard neben dem Chat.

![Board mit Notiz, Form und Kommentar](docs/screenshots/board.png)

**Hosts:** Eigene Maschinen und die Anmeldungen der Agents.

![Hosts und Anmeldungen der Agents](docs/screenshots/hosts.png)


## Konzept

**Self-hosted, kein zentraler Cloud-Dienst.** Eine hello-orca-*Instanz* läuft als Docker-Compose-Stack auf einer beliebigen Maschine: eigener Rechner, Heimserver oder VPS. Dort liegen alle Daten (Benutzer, Workspaces, Chat, Jobs, Audit-Log).

**Jeder bringt seine eigene Maschine mit.** Die Agenten laufen nicht auf dem Server, sondern auf den Maschinen der Benutzer. Dort läuft der Daemon `orca-host`, der sich **ausgehend** mit der Instanz verbindet (keine offenen Ports nötig). Die CLI-Logins für Claude und Codex bleiben auf dem Host und werden nie an hello-orca übertragen.

**Runner pro Projekt.** Für ein Projekt startet der Host einen *Runner*, zwingend als eigenen Docker-Container. Der Runner klont alle Repositories des Projekts (aus einem Mirror, den ein kurzlebiger Git-Sidecar-Container mit den Git-Zugangsdaten des Hosts anlegt), bekommt nur die CLI-Logins read-only gemountet und führt Jobs aus. Git-, SSH- und GitHub-Zugangsdaten sieht der Agent nie; Push und `gh` laufen im Sidecar. Der Besitzer legt per Policy fest, wer seinen Runner nutzen darf (`nur eigene Jobs`, `mit Freigabe`, `alle im Projekt`).

**Chat als Steuerzentrale.** Jedes Projekt hat einen Echtzeit-Chat. Per @mention an ein Team oder einen Agenten entsteht ein *Job*. Ein optionaler *Koordinator*-Agent zerlegt grössere Aufgaben und verteilt sie an Teams. Jeder Job hat seinen eigenen Thread mit Live-Output.

**Ablauf eines Jobs:**

1. Ein Mensch, der Koordinator oder ein anderer Agent erstellt einen Job.
2. Der Server plant ihn auf einen Runner ein, der online ist, die nötige Capability hat (`claude`, `codex`, `gpu`, …), freie Kapazität besitzt und dessen Policy den Ersteller zulässt.
3. Der Runner legt pro Repository einen Worktree mit Branch `orca/job-<id>` an und startet die CLI headless (`claude -p` bzw. `codex exec`).
4. Der Output wird live in den Chat gestreamt. Über einen lokalen MCP-Server kann der Agent in den Chat schreiben (`post_message`), Menschen fragen (`ask_human`), Verlauf lesen (`read_messages`) oder andere Teams beauftragen (`request_job`).
5. Nach Erfolg pusht der Runner die Branches, hello-orca erstellt pro geändertem Repository einen PR und fasst sie zu einem *Change Set* zusammen. Gemergt wird nur durch einen berechtigten Menschen.

## Systemarchitektur

```mermaid
flowchart LR
    subgraph Clients["Clients"]
        Browser["Browser<br/>apps/web (Angular)"]
        Mobile["Mobile-App<br/>apps/mobile (Flutter)"]
    end

    subgraph Instanz["hello-orca-Instanz (docker-compose.yml)"]
        Caddy["Caddy<br/>Reverse-Proxy + TLS<br/>:80 / :443"]
        Server["hello-orca-Server<br/>apps/server (NestJS)<br/>Chat · API · Scheduling · Host-Verbindungen"]
        PG[("PostgreSQL 17<br/>Daten + Pub/Sub<br/>(LISTEN/NOTIFY)")]
        Vol[("Volume orca-data<br/>Ablage der Projekte")]
    end

    subgraph Host["Maschine eines Benutzers"]
        Daemon["orca-host Daemon<br/>apps/host"]
        Logins[["CLI-Logins<br/>Claude / Codex"]]
        GitCreds[["Git-Credentials"]]
        Sidecar["Git-Sidecar<br/>kurzlebig, orca-git"]
        subgraph Runner["Runner-Container pro Projekt<br/>images/runner"]
            CLI["Claude Code CLI<br/>Codex CLI"]
            MCP["hello-orca MCP-Server<br/>post_message · ask_human<br/>read_messages · request_job<br/>list_files · read_file · write_file"]
            WT["Worktrees<br/>Branch orca/job-&lt;id&gt;"]
        end
    end

    Git[("Git-Provider<br/>GitHub u. a.")]
    Proto{{"packages/protocol<br/>Zod-Schemas"}}

    Browser -- "HTTPS / WebSocket" --> Caddy
    Mobile -- "HTTPS / WebSocket" --> Caddy
    Caddy -- "reverse_proxy :3000" --> Server
    Server --> PG
    Server --> Vol

    Daemon -- "ausgehende, dauerhafte Verbindung<br/>Capabilities, Heartbeats, Jobs, Output" --> Caddy
    Daemon -- "startet / stoppt" --> Runner
    Logins -. "read-only gemountet" .-> CLI
    GitCreds -.-> Sidecar
    Sidecar -. "Mirror (Volume)" .-> WT
    CLI <--> MCP
    CLI --> WT
    MCP -- "Chat-Tools via Host" --> Daemon
    WT -- "clone / push" --> Git
    Server -- "PRs, Change Sets" --> Git

    Proto -. "gemeinsame Typen" .- Server
    Proto -. "gemeinsame Typen" .- Daemon
    Proto -. "gemeinsame Typen" .- MCP
```

Wichtige Grundsätze aus den Anforderungen:

- Der Server-Container führt **keine** Agenten aus. Soll die Server-Maschine auch Runner betreiben, läuft dort zusätzlich ein normaler `orca-host`.
- Kein fachlicher Zustand nur im Arbeitsspeicher, damit der Server später mit mehreren Replikas laufen kann.
- Fällt die Instanz aus, laufen Jobs lokal zu Ende, der Output wird gepuffert und nach dem Reconnect nachgeliefert.

## Stack

TypeScript durchgängig, pnpm Workspaces (ohne Nx und Turborepo), Node 22.

| Teil | Technik |
|---|---|
| Server | NestJS |
| Web | Angular, Build wird vom Server ausgeliefert |
| Host | Node, später Single-Binary via Bun |
| Protokoll | Zod-Schemas in `@orca/protocol` |
| Datenbank | PostgreSQL 17 |
| Reverse-Proxy | Caddy 2 (automatisches TLS) |
| Runner | Docker-Image auf `node:22-bookworm-slim` mit git und git-lfs |
| Mobile | Flutter (nicht Teil des pnpm-Workspace) |

## Struktur

```
hello-orca/
├── apps/
│   ├── server/      NestJS-Server: Chat, Host-Verbindungen, API
│   ├── web/         Angular-Frontend (Build wird vom Server ausgeliefert)
│   ├── host/        orca-host Daemon: verbindet sich zur Instanz, startet Runner
│   ├── desktop/     hello-orca Desktop: Windows-App (Electron) als Hülle für den Server
│   ├── runner-mcp/  hello-orca-MCP-Server im Runner: Werkzeuge für Agenten (stdio)
│   └── mobile/      Flutter-App (letzte Phase): Workspaces, Projekte, Chats, Freigaben
├── packages/
│   └── protocol/    Gemeinsame Zod-Schemas für Server, Host und Runner
├── images/
│   └── runner/      Container-Image für die Agenten
├── docker/          Dockerfile für den Server und Caddyfile
├── docs/            Funktionale Anforderungen
├── docker-compose.yml
└── .env.example     Vorlage für die Umgebungsvariablen
```

## Schnellstart

```bash
cp .env.example .env     # Werte anpassen (öffentliche URL, Postgres-Zugang, Admin-E-Mail)
docker compose up -d     # startet server, postgres und caddy
```

Danach führt ein Setup-Assistent im Browser durch die Einrichtung. Mitglieder laden weitere Benutzer per Einladungslink ein; eigene Maschinen verbinden sie unter «Hosts» im Workspace mit `orca-host join <link>` (siehe [apps/host](apps/host/README.md)).

Entwicklung:

```bash
pnpm install
pnpm build
```

Das Runner-Image wird aus dem Repository-Wurzelverzeichnis gebaut, weil der hello-orca-MCP-Server aus dem Workspace kommt:

```bash
docker build -f images/runner/Dockerfile -t orca-runner .
```

## Server aus dem Release (ohne Repository)

Jedes Release enthält Installer für den Server und die Docker-Images als Dateien: `orca-server-image-<version>.tar.gz` (Server) und `orca-host-images-<version>.tar.gz` (`orca-host` und `orca-runner`, für Host-Maschinen). Die Images werden zusätzlich nach GHCR gepusht, die Installation braucht das aber nicht. Der Server lässt sich ohne Checkout und ohne Registry-Anmeldung installieren und starten; die Image-Datei vorher von Hand herunterladen:

- **Windows:** `Orca-Server-Setup-<version>.exe` (fragt die Image-Datei ab, vorausgefüllt, wenn sie neben dem Setup liegt; braucht eine Docker-Engine: Docker Desktop, Rancher Desktop mit dockerd oder Podman; fehlt jede, bietet das Setup Docker Desktop mit winget an). Das Setup ist noch nicht signiert, Windows SmartScreen warnt: **Weitere Informationen** → **Trotzdem ausführen**.
- **Linux:** `sudo bash orca-server-install.sh --image-file <pfad>` (installiert bei Bedarf Docker und richtet den systemd-Dienst `orca-server.service` ein).
- **Manuell:** `orca-server-<version>.zip` entpacken, dann `./orca-server.sh install --image-file <pfad>` und `./orca-server.sh start` (unter Windows `.\orca-server.ps1`).

Es braucht weder GitHub-Konto noch Token; die Image-Datei wird mit `docker load` geladen (die Installer erledigen das). Update: neue Image-Datei laden (`update <pfad>`).

Anleitung (Installer, Befehle, Update, Backup, Image-Datei, Host unter Windows): [deploy/server/README.md](deploy/server/README.md).

## Server mit Coolify (VPS)

Coolify baut den Server direkt aus diesem Repository (`docker-compose.coolify.yml`, ohne Caddy, HTTPS macht Coolify). Host und Runner bleiben am eigenen PC. Anleitung: [deploy/coolify/README.md](deploy/coolify/README.md).

## Desktop-App

Für Windows gibt es die Desktop-App [hello-orca Desktop](apps/desktop/README.md). Sie ist eine dünne Hülle: Sie öffnet die Adresse eines hello-orca-Servers (für den lokalen Docker-Stack `http://localhost`) in einem eigenen Fenster. Die App kann auf Wunsch auch einen lokalen hello-orca-Server mit Docker einrichten und starten (**hello-orca → Lokaler Server…**). Der Installer `Orca-Setup-<version>.exe` hängt an jedem GitHub-Release; das Release startet man unter **Actions → Release**. Die App ist noch nicht signiert, Windows SmartScreen warnt deshalb beim ersten Start.

## Begriffe

| Begriff | Bedeutung |
|---|---|
| Instanz | Eine laufende hello-orca-Installation (Server + Datenbank). |
| Workspace | Oberste Einheit mit Mitgliedern, Hosts, Team-Vorlagen und Projekten. |
| Projekt | Arbeitseinheit mit eigenen Repositories, Teams, Chat und Jobs. |
| Host | Maschine eines Benutzers mit `orca-host`. |
| Runner | Docker-Container pro Projekt auf einem Host, führt Jobs aus. |
| Team / Agent | Gruppe von KI-Rollen mit gemeinsamem Prompt; ein Agent nutzt eine CLI. |
| Koordinator | Agent, der Aufgaben zerlegt und an Teams verteilt. |
| Job | Konkreter Auftrag an einen Agenten, mit eigenem Branch. |
| Change Set | Zusammengehörige PRs eines Jobs über mehrere Repositories. |

Details und Prioritäten stehen in [docs/functional-requirements.md](docs/functional-requirements.md).

## Sicherheit

Sicherheitslücken bitte nicht als öffentliches Issue melden, sondern vertraulich: siehe [SECURITY.md](SECURITY.md).

## Lizenz

hello-orca steht unter der [PolyForm Noncommercial License 1.0.0](LICENSE).

- **Erlaubt:** hello-orca benutzen, ausprobieren, anpassen und weitergeben, für private Zwecke, Lernen, Forschung, Hobbyprojekte sowie für gemeinnützige Organisationen, Schulen und Behörden.
- **Nicht erlaubt:** hello-orca für kommerzielle Zwecke einsetzen, also damit Geld verdienen, zum Beispiel als bezahlter Dienst, in einem verkauften Produkt oder im Betrieb eines Unternehmens.
- Wer hello-orca weitergibt, muss die Lizenz und die Zeile «Required Notice» aus [LICENSE](LICENSE) mitgeben.

Damit ist hello-orca *source-available*: Der Quellcode ist offen einsehbar, die Lizenz ist aber keine von der OSI anerkannte Open-Source-Lizenz. Für eine kommerzielle Nutzung bitte über GitHub Kontakt aufnehmen.

Abhängigkeiten von Dritten (npm-, Dart- und Docker-Pakete) behalten ihre eigenen Lizenzen; deren Hinweise gelten weiter.
