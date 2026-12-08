# hello-orca

hello-orca ist eine selbst gehostete Web-App, in der Menschen und KI-Agenten (Claude Code CLI, Codex CLI) in einem gemeinsamen Chat an Projekten mit gemeinsamen Git-Repositories zusammenarbeiten, einzeln oder in Teams.

> **Status:** Der Server (`apps/server`) läuft als NestJS-Grundgerüst mit typisierter Konfiguration, PostgreSQL-Anbindung (Drizzle, automatische Migrationen), Health-Endpoint, lokalen Konten (Argon2id, Cookie-Sessions) und dem Setup-Assistenten für die Ersteinrichtung. Dazu kommen Workspaces mit Rollen (Owner, Admin, Member), Einladungslinks als einziger Registrierungsweg, Projekte mit Git-Repositories und ein Audit-Log für administrative Aktionen. Das Web-Frontend (`apps/web`, Angular) bietet Setup, Anmeldung, Workspace-Wechsler, Mitglieder- und Einladungsverwaltung, Projekte mit Repositories und die Einladungsseite und wird vom Server ausgeliefert. Der Host-Daemon (`apps/host`) tritt per `orca-host join <link>` bei, verbindet sich ausgehend per WebSocket und startet pro Projekt Runner als Docker-Container (Capabilities `claude` und `codex`, Repositories werden geklont, CLI-Logins read-only gemountet); das Web zeigt Hosts und Runner mit Policy. Dazu kommen Teams und Team-Vorlagen mit Agents, ein Projekt-Chat mit @mentions, Threads und Live-Updates, die Jobs mit Warteschlange und Queue-Grund, die der Host als Docker-Runner ausführt: Live-Ausgabe im Job-Thread, Change Set mit PR- bzw. Vergleichslinks je Repository, Zeit- und Rundenlimit (Watchdog), Abbrechen und erneuter Versuch. Jeder Agent hat einen Berechtigungsmodus (`Nur lesen`, `Dateien ändern` als Standard, `Dateien ändern und freigegebene Befehle ausführen`, `Alles erlaubt`), den der Host in Flags der CLI übersetzt. Agents mit Capability `codex` laufen über `codex exec` mit demselben hello-orca-MCP-Server; `Alles erlaubt` gilt nur in isolierten Runnern. Noch ungeprüft: ein Lauf mit echter Anmeldung und das `docker build` des Runner-Images (siehe [images/runner](images/runner/README.md)). Dazu kommt der Runner-MCP-Server (`apps/runner-mcp`): Er läuft als stdio-Server im Runner-Container und stellt Claude die Werkzeuge `post_message` (Nachricht in den Job-Thread), `ask_human` (Frage an einen Menschen; der Job wartet im Status `waiting_for_input`, bis im Thread geantwortet wird) und `read_messages` (Chatverlauf lesen) bereit. Die Werkzeuge laufen über den Host und den Server; die Fragen erscheinen im Thread hervorgehoben. Dazu kommt die Ablage: ein gemeinsamer Dateispeicher je Projekt auf dem Server, in den alle Runner (auch auf verschiedenen Hosts) per `write_file` Dateien legen und aus dem sie per `list_files`/`read_file` Dateien anderer Agents holen; Menschen sehen, laden hoch und laden herunter im Reiter «Ablage» (siehe [apps/server](apps/server/README.md#ablage-gemeinsame-dateien-eines-projekts)). Dazu kommen Change Sets und Merge (Schritt 7b): Freigabe und Merge durch einen berechtigten Menschen (Owner, Admin, oder der Ersteller bei `members_may_merge`), Merge-Reihenfolge je Projekt, PR-Stand im Thread, Konfliktjob auf dem bestehenden Branch und die Benachrichtigung «Change Set #n ist bereit zur Freigabe»; die Befehle `gh` laufen im Runner des Job-Besitzers. Dazu kommen Koordinator und Pläne (Schritt 7c): Jedes Projekt hat einen Koordinator `@koordinator`, der per `request_job` Aufträge an Teams und Agents stellt und per `propose_plan` einen Plan mit Teilaufgaben und Abhängigkeiten vorlegt. Pläne brauchen standardmässig eine Freigabe durch einen Menschen (Freigabe, Ablehnung, Bearbeitung vor der Freigabe, Live-Stand je Teilaufgabe). Jobs können auf andere Jobs warten (Queue-Grund «Wartet auf #n»), wartende Jobs lassen sich einem anderen Agent zuweisen, und der Koordinator-Prompt ist je Projekt einstellbar. Das Drahtprotokoll steht bei Version 7, die Migration `0009_coordinator_plans.sql` ist die einzige in diesem Schritt. Die Mobile-App (`apps/mobile`, Flutter, letzte Phase) ist als erster Stand umgesetzt: Instanzadresse (oder Einladungslink) und Anmeldung, mehrere gespeicherte Instanzen, Workspaces und Projekte, Projekt-Chat mit Job-Threads, @mention-Vervollständigung und Live-Updates über `/api/projects/stream` (mit Wiederverbinden), Job- und Runner-Status nur lesend sowie Freigaben von Plänen und Change Sets ("Freigeben und mergen") und Antworten auf Agent-Fragen im Thread. Noch offen: Push-Benachrichtigungen (FR-MOB-07), QR-Scan, Annahme einer Einladung in der App, und ein Build für iOS und Android (siehe [apps/mobile/README.md](apps/mobile/README.md)). Die Architektur unten beschreibt das Zielbild aus [docs/functional-requirements.md](docs/functional-requirements.md).

## Konzept

**Self-hosted, kein zentraler Cloud-Dienst.** Eine hello-orca-*Instanz* läuft als Docker-Compose-Stack auf einer beliebigen Maschine: eigener Rechner, Heimserver oder VPS. Dort liegen alle Daten (Benutzer, Workspaces, Chat, Jobs, Audit-Log).

**Jeder bringt seine eigene Maschine mit.** Die Agenten laufen nicht auf dem Server, sondern auf den Maschinen der Benutzer. Dort läuft der Daemon `orca-host`, der sich **ausgehend** mit der Instanz verbindet (keine offenen Ports nötig). Die CLI-Logins für Claude und Codex bleiben auf dem Host und werden nie an hello-orca übertragen.

**Runner pro Projekt.** Für ein Projekt startet der Host einen *Runner*, zwingend als eigenen Docker-Container. Der Runner klont alle Repositories des Projekts, bekommt die CLI-Logins read-only gemountet und führt Jobs aus. Der Besitzer legt per Policy fest, wer seinen Runner nutzen darf (`nur eigene Jobs`, `mit Freigabe`, `alle im Projekt`).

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
        Mobile["Mobile-App<br/>apps/mobile (Flutter, letzte Phase)"]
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
    GitCreds -.-> WT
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

## Schnellstart (sobald lauffähig)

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

- **Windows:** `Orca-Server-Setup-<version>.exe` (fragt die Image-Datei ab, vorausgefüllt, wenn sie neben dem Setup liegt; Docker Desktop nötig; fehlt es, bietet das Setup die Installation mit winget an). Das Setup ist noch nicht signiert, Windows SmartScreen warnt: **Weitere Informationen** → **Trotzdem ausführen**.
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
