# @orca/host

Daemon `orca-host`: Läuft auf der Maschine eines Benutzers, verbindet sich **ausgehend** per WebSocket mit der Orca-Instanz (keine offenen Ports nötig) und startet auf Anweisung pro Projekt einen **Runner als Docker-Container**. Node 22, ESM, TypeScript strict; Single-Binary via Bun ist später geplant.

## Voraussetzungen

- **Docker** (Pflicht, auch Rootless oder Docker Desktop). `orca-host join` prüft das zuerst und meldet fehlendes Docker, fehlende Rechte oder einen toten Daemon auf Deutsch.
- Die **Claude Code CLI** (`claude`), angemeldet. Sie wird beim Beitritt erkannt (`claude --version`) und als Capability `claude` gemeldet; `codex` wird ebenfalls erkannt.
- Das **Runner-Image** `orca-runner`: `docker build -f images/runner/Dockerfile -t orca-runner .` aus dem Repository-Wurzelverzeichnis (der Orca-MCP-Server wird aus dem Workspace gebaut; siehe [images/runner](../../images/runner/README.md)).

## Installation

```bash
pnpm install
pnpm --filter @orca/host build        # nach apps/host/dist
node apps/host/dist/index.js --help   # oder: pnpm --filter @orca/host exec orca-host --help
```

`package.json` enthält den `bin`-Eintrag `orca-host` (`dist/index.js`); ein globaler Aufruf als `orca-host` geht z. B. mit `pnpm link --global` im Ordner `apps/host`.

## Befehle

```text
orca-host join <link> [--name <name>] [--capability <name[=version]>]... [--image <image>]
orca-host run [--server <url>]
orca-host status
```

**`join <link>`** (FR-SRV-07, FR-HOST-02/03): Den Link `https://<server>/hosts/join/<token>` erzeugt jedes Mitglied im Web unter «Hosts» des Workspace (einmalig verwendbar, 1 Stunde gültig). Der Befehl prüft Docker, erkennt `claude` und `codex`, tauscht den Token gegen Host-ID und langlebiges Host-Token und speichert sie in `~/.config/orca-host/config.json` (Datei Modus `0600`, Ordner `0700`; `$XDG_CONFIG_HOME` und `$ORCA_HOST_CONFIG_DIR` werden beachtet).

- `--name`: Anzeigename des Hosts (Standard: Hostname).
- `--capability gpu` / `--capability comfyui=1.2`: eigene Capabilities (FR-HOST-03b), mehrfach möglich. Sie stehen danach im Eintrag `capabilities` der Konfigurationsdatei und lassen sich dort von Hand ändern; sie werden bei jedem Verbinden neu gemeldet.
- `--image`: anderes Runner-Image (Standard `orca-runner`, auch als `runnerImage` in der Konfiguration).

**`run`** (FR-SRV-09): Verbindet sich, meldet Capabilities, Ressourcen und Runner-Stand (`hello`), sendet alle 15 s Heartbeats und führt `startRunner`/`stopRunner` aus. Bei Verbindungsabbruch zeigt er den Status (`getrennt, versucht erneut …`) und verbindet mit exponentiellem Backoff neu (1 s, 2 s, 4 s … höchstens 60 s, mit Zufallsanteil). Wird der Host abgewiesen (falsches Token, entfernt, inkompatible Protokollversion), endet er mit einer Erklärung. Mit Strg+C beendet er sich; laufende Runner-Container bleiben bestehen und werden beim nächsten Start übernommen. Das Limit gleichzeitiger Runner (`max_runners`, im Web einstellbar) wird zusätzlich lokal durchgesetzt.

**`status`**: Docker, beigetretene Instanzen, Verbindungsstand eines laufenden `run` (über `state-*.json` im Konfigurationsordner) und dessen Runner.

**Mehrere Instanzen (FR-SRV-10):** Die Konfiguration ist pro Server-URL aufgebaut; `join` mit einem Link einer weiteren Instanz fügt einen Eintrag hinzu. Gibt es mehrere, wählt `run --server <url>` die Instanz (ein Daemon pro Instanz).

## Jobs

Der Server weist Jobs per `assignJob` zu (mit `limits` für Zeit und Runden sowie dem Commit-Trailer `Orca-Job: #<n>`) und bricht sie per `cancelJob` ab. `DockerJobExecutor` (`src/docker-job-executor.ts`) führt sie im Runner-Container aus (FR-JOB-05 bis 09, FR-MERGE-01, FR-AUD-02):

1. **Worktrees:** Je Repository `git fetch origin` und `git worktree add -B orca/job-<n> /work/job-<n>/<alias> origin/<default>`. Reste eines früheren Laufs werden vorher entfernt.
2. **Claude headless:** `claude -p --output-format stream-json --verbose --max-turns <n> --permission-mode acceptEdits --mcp-config <mcp.json> --strict-mcp-config --allowedTools mcp__orca__post_message mcp__orca__ask_human mcp__orca__read_messages -- <prompt>`, mit der Umgebungsvariablen `MCP_TOOL_TIMEOUT=3600000` (eine Stunde, damit ein Frageaufruf nicht vorzeitig abbricht). Arbeitsverzeichnis ist der Worktree bei einem Repository, sonst `/work/job-<n>` mit einem Unterordner je Repository. Der Prompt besteht aus Team-Prompt, Agent-Prompt, Auftrag und einem Orca-Hinweis (Ordnerstruktur, Trailer, Werkzeuge, kein Push). Jedes Argument ist ein eigener Eintrag der Argumentliste; es gibt keine Shell.
3. **Ausgabe (FR-JOB-06):** Jede Zeile von stdout wird als JSON gelesen. Bekannte Ereignisse (`system`, `assistant`, `result`) werden übersetzt; unbekannte werden als Status-Eintrag mit ihrem Typ weitergereicht, nicht verworfen. Die Ausgabe geht gesammelt als `jobOutput` mit fortlaufender `seq` je Job (alle 500 ms oder bei 16 KB). Stderr erscheint als Fehler.
4. **Nach Exit 0:** Je Repository mit Änderungen `git add -A` und ein Commit «Orca-Job #<n>: <erste Zeile des Auftrags>» mit dem Trailer. Danach zählt Orca die Commits gegenüber `origin/<default>`; bei mehr als 0 wird `git push -u origin orca/job-<n>` ausgeführt. Ohne Commits gibt es keinen Push und keinen PR (FR-MERGE-01). Ist `gh` im Container angemeldet und das Remote auf `github.com`, erstellt `gh pr create` den PR und meldet dessen URL. Sonst bzw. bei einem Fehler von `gh` gibt es einen Vergleichslink: GitHub (`compare`), GitLab (neue Merge-Request), Gitea/Forgejo (`compare`). Remotes als `https://`, `ssh://` und `git@host:pfad` werden gleich behandelt.
5. **Ergebnis:** Ein `jobResult` mit Status, Fehler, Kurzfassung der CLI und je Repository Branch, Push, Commit-Zahl, PR- bzw. Vergleichslink. Danach werden die Worktrees entfernt; der Branch bleibt.

**Werkzeuge für Agenten (FR-MCP-01 bis 05):** Jeder Job bekommt einen Unix-Socket, über den der MCP-Server im Container (`/opt/orca/runner-mcp/dist/index.js`, Paket `apps/runner-mcp`) seine Werkzeugaufrufe weitergibt. `AgentRelay` (`src/agent-relay.ts`) legt dafür vor dem Start einen Ordner mit zufälligem Namen unter `<Konfigurationsordner>/run/<runnerId>/` an (Modus `0700`), schreibt darin `mcp.json` (Modus `0600`) mit dem Server `orca`, der die Umgebungsvariable `ORCA_MCP_SOCKET` auf den Socket im Container setzt, und öffnet den Socket (Zeilen mit JSON, Protokoll `agentRequest`/`agentResponse`, Protokollversion 4). Der Host leitet jede Anfrage an den Server weiter und gibt die Antwort an die wartende Verbindung zurück. Ist die Verbindung gerissen, sendet er offene Anfragen nach dem nächsten `welcome` erneut; der Server antwortet dann mit dem gespeicherten Ergebnis, ohne doppelt zu schreiben. Nach dem Job wird der Socket geschlossen und der Ordner entfernt. Der Socketpfad darf höchstens 100 Zeichen lang sein; sonst bricht der Job mit einer Meldung ab.

Die Mounts sind je Runner, nicht je Job, weil sich Mounts an einem laufenden Container nicht mehr ändern lassen: Der Ordner `run/<runnerId>` ist im Container als `/orca/jobs` eingebunden. Daraus folgen zwei Grenzen. Erstens sehen alle Jobs desselben Runners die Socket-Ordner der anderen Jobs (Namen und Sockets), weil sie im selben Container als derselbe Benutzer laufen. Zweitens funktionieren Unix-Sockets über Bind-Mounts unter Docker Desktop (macOS, Windows) möglicherweise nicht; das ist dort nicht geprüft. Der Start des Claude-Aufrufs mit `--mcp-config` und `--strict-mcp-config` ist gegen die Flags der CLI `2.1.337` geprüft, ein echter Lauf mit Anmeldung ist noch offen.

**Limits und Abbruch (FR-JOB-08/09):** `limits.timeoutMs` gilt für den ganzen Lauf. Bei Zeitüberschreitung und bei `cancelJob` wird die Prozessgruppe von Claude im Container mit SIGTERM beendet, nach `killGraceMs` (10 s) mit SIGKILL. Abbruch ergibt `cancelled` ohne Commit und Push; Zeitüberschreitung ergibt `failed` mit Begründung. Ein erreichtes Rundenlimit ist ein Fehler. Startet Claude `setsid`-gestützt in eigener Prozessgruppe, erreichen Signale auch Kindprozesse (etwa Werkzeuge der CLI).

**Nutzungslimit (FR-RUN-09):** Meldet die CLI ihr Nutzungslimit, endet der Job als `failed` mit einem Fehlertext, der «Nutzungslimit» enthält. Der Server wertet das noch nicht aus.

**Fehlschlag:** Endet Claude mit Fehler, wird nichts committet. Ungesicherte Änderungen im Worktree gehen dann beim Aufräumen verloren; Commits eines früheren Laufs bleiben im Container auf dem Branch, bis der Container entfernt wird.

**Verbindungsabbruch (FR-SRV-09):** Job-Nachrichten, die ohne Verbindung entstehen, werden gepuffert (höchstens 2000; bei Überlauf fällt die älteste Live-Ausgabe weg) und nach dem nächsten `welcome` in Reihenfolge gesendet. Nachrichten, die schon auf einer gerissenen Verbindung lagen, werden nicht erneut gesendet, weil der Server noch nicht bestätigt; das folgt mit dem Teil B. Wird ein bereits beendeter Job erneut zugewiesen, läuft er nicht noch einmal, sondern sein Ergebnis wird nochmals gesendet.

**Einstellungen** (`src/job-config.ts`, fest im Code): Batch-Intervall 500 ms, höchstens 16 KB je `jobOutput`, Wartezeit vor SIGKILL 10 s, Puffer 2000 Nachrichten, 200 abgeschlossene Jobs im Gedächtnis.

**Praxistest:** Der Ablauf wurde gegen einen echten Container (`node:22-bookworm` mit Git, lokales Bare-Repository als `origin`, eine Fake-CLI an Stelle von `claude`) geprüft: Erfolg mit Commit und Push, keine Änderungen, Zeitlimit, Nutzungslimit und Abbruch. Die echte Claude-CLI und `gh` waren dabei nicht verfügbar.

## Was der Runner bekommt

Pro `startRunner` startet der Host `docker run --init --name orca-runner-<runnerId>` mit den Labels `orca.managed`, `orca.runner-id` und `orca.project-id`, den Umgebungsvariablen `ORCA_RUNNER_ID`, `ORCA_PROJECT_ID` und `ORCA_REPOSITORIES` (JSON-Liste aus Alias, URL und Default-Branch), einem Healthcheck (`/tmp/orca-ready`, vom Entrypoint nach dem Klonen angelegt; erst dann meldet der Host `running`) und `--user <uid>:<gid>` des Host-Benutzers (nicht unter Windows). Der Entrypoint klont jedes Repository nach `/project/<alias>`.

Zusätzlich wird der Ordner `run/<runnerId>` des Konfigurationsordners als `/orca/jobs` (beschreibbar) eingebunden; er enthält die Job-Sockets (siehe Abschnitt Jobs).

Read-only gemountet werden, falls vorhanden (nach `/orca/host-login/…`, der Entrypoint kopiert sie in ein beschreibbares Home im Container):

| Auf dem Host | Zweck |
|---|---|
| `~/.claude/` | Claude-Login (FR-RUN-03); kopiert werden nur `.credentials.json`, `settings*.json`, `CLAUDE.md`, `commands/`, `agents/`, nicht der Verlauf |
| `~/.claude.json` | Kontoeinstellungen der CLI |
| `~/.gitconfig` | Git-Konfiguration (Name, E-Mail) |
| `~/.ssh/` | SSH-Schlüssel zum Klonen privater Repositories (`known_hosts` wird mitgenommen, unbekannte Hosts werden beim ersten Kontakt übernommen) |
| `~/.git-credentials` | HTTPS-Zugangsdaten des `store`-Helpers |
| `~/.config/gh/` | Login der GitHub-CLI für Pull Requests (FR-MERGE-01); der Entrypoint kopiert sie nach `~/.config/gh` im Container |

## Sicherheit und Grenzen

- **Logins verlassen den Host nie (FR-HOST-08).** Die Dateien werden nur lokal in den Container gemountet; zum Server gehen ausschliesslich Capabilities, Ressourcen, Versionen und Runner-Zustände. Die Datei `config.json` enthält das Host-Token (Modus `0600`); wer sie liest, kann sich als dieser Host verbinden. Im Web lässt sich das Token jederzeit durch Entfernen des Hosts widerrufen.
- Im Container liegt eine **Kopie** der Zugangsdaten (im beschreibbaren Container-Dateisystem, mit dem Entfernen des Containers weg). Die Mounts selbst sind read-only. Ein Agent im Container kann diese Zugangsdaten also lesen und nutzen; das ist der Preis dafür, dass er in Ihrem Namen arbeitet. Runner anderer Benutzer (Policy `alle im Projekt`, später) laufen mit **Ihren** Zugangsdaten: vorher die Nutzungsbedingungen von Anthropic und OpenAI prüfen.
- Aktualisierte OAuth-Tokens der CLI schreibt der Container nicht auf den Host zurück. Läuft das Token ab, hilft ein erneutes `claude /login` auf dem Host und ein neuer Runner.
- **Nicht unterstützt:** Logins im Betriebssystem-Schlüsselbund (macOS-Keychain, `gh auth` mit Schlüsselbund-Speicher), ssh-agent-Weiterleitung, Credential-Helper wie `osxkeychain` (nur Dateien werden gemountet), SSH-Schlüssel mit Passphrase (kein interaktives Entsperren). Für `gh` muss das Token in `~/.config/gh/hosts.yml` stehen (`gh auth login --insecure-storage`). Für private HTTPS-Repositories `~/.git-credentials` oder einen SSH-Schlüssel ohne Passphrase verwenden.
- Der Docker-Zugriff des Daemons entspricht dem Benutzer, der ihn startet; wer Docker bedienen darf, hat auf der Maschine weitreichende Rechte. Die Repository-URLs vom Server werden vor dem Start mit derselben Regel wie im Server geprüft (nur `https`, `ssh`, `git@host:pfad`).
- Docker wird über das `docker`-CLI angesteuert (`child_process.execFile`, keine Shell). Das hält die Typsicherheit (Ausgaben werden mit Zod geparst, keine Abhängigkeit mit lückenhaften Typen) und respektiert `DOCKER_HOST` und Kontexte.

## Skripte

| Skript | Beschreibung |
|---|---|
| `build` | baut `@orca/protocol` und kompiliert nach `dist/` |
| `dev` | Watch-Build |
| `start` | `node dist/index.js` |
| `typecheck`, `lint` | `tsc --noEmit`, ESLint (`strictTypeChecked`) |
| `test` | Vitest: Docker-Adapter, Runner-Verwaltung (Fake-Docker), WebSocket-Client gegen einen Fake-Server (Reconnect, Backoff, Watchdog, Puffer), Job-Ausführung gegen einen Fake-Container-Exec (Worktrees, Argumente, Commit/Push/PR, Abbruch, Zeitlimit), Agent-Relay mit echten Unix-Sockets, Stream-JSON, Batching, CLI und Konfiguration |

## Aufbau

```
src/
├── index.ts           Einstieg (Shebang, Signale)
├── cli.ts             Argumente mit node:util parseArgs
├── commands.ts        join, run, status
├── client.ts          WebSocket-Client: hello, Heartbeat, Reconnect mit Backoff
├── runner-manager.ts  Runner-Container starten, überwachen, stoppen, Limit
├── docker.ts          DockerAdapter (Schnittstelle) und CliDocker
├── mounts.ts          Login-Mounts
├── capabilities.ts    claude/codex erkennen, eigene Capabilities
├── job-executor.ts    JobExecutor (Schnittstelle) und JobExecutorStub (Platzhalter für Tests)
├── docker-job-executor.ts  Jobs im Container: Worktrees, Claude, Commit, Push, PR, Aufräumen
├── container-exec.ts  Befehle im Container (docker exec ohne Shell)
├── job-plan.ts        Pfade, Argumentlisten, Prompt, MCP-Konfiguration, Commit- und Vergleichslinks (rein)
├── agent-relay.ts     Socket je Job: Werkzeugaufrufe an den Server weiterleiten, Wiederholung nach Reconnect
├── stream-json.ts     Zod-Schemas für die Stream-Ausgabe der CLI, Zeilenzerlegung, Nutzungslimit
├── output-batcher.ts  jobOutput bündeln (Intervall, 16 KB, seq)
├── outbox.ts          Puffer für Job-Nachrichten während einer Unterbrechung
├── job-config.ts      Vorgaben für Ausgabe, Wartezeiten und Puffer
├── config.ts          Konfigurationsdatei pro Server-URL
└── enroll.ts, link.ts, exec.ts, errors.ts, version.ts
```
