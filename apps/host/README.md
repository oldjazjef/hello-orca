# @orca/host

Daemon `orca-host`: Läuft auf der Maschine eines Benutzers, verbindet sich **ausgehend** per WebSocket mit der Orca-Instanz (keine offenen Ports nötig) und startet auf Anweisung pro Projekt einen **Runner als Docker-Container**. Node 22, ESM, TypeScript strict; Single-Binary via Bun ist später geplant.

## Voraussetzungen

- **Docker** (Pflicht, auch Rootless oder Docker Desktop). `orca-host join` prüft das zuerst und meldet fehlendes Docker, fehlende Rechte oder einen toten Daemon auf Deutsch.
- Die **Claude Code CLI** (`claude`), angemeldet. Sie wird beim Beitritt erkannt (`claude --version`) und als Capability `claude` gemeldet; `codex` wird ebenfalls erkannt.
- Das **Runner-Image** `orca-runner`: `docker build -t orca-runner images/runner` (siehe [images/runner](../../images/runner/README.md)).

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

## Jobs (Zwischenstand)

Der Server weist Jobs über `assignJob` zu und bricht sie über `cancelJob` ab. Der Client reicht beides an einen `JobExecutor` weiter (`src/job-executor.ts`). Die Schnittstelle ist fest verdrahtet, die Ausführung aber noch nicht umgesetzt: Der Standard ist `JobExecutorStub`. Er meldet bei `assignJob` zuerst `running` und danach `failed` mit dem Grund «Ausführung folgt in einem späteren Schritt»; `cancelJob` tut nichts. Die echte Ausführung (Worktrees, `claude -p`, Live-Output) ersetzt den Stub über `HostClientOptions.jobs`, ohne die Verbindungslogik zu ändern.

## Was der Runner bekommt

Pro `startRunner` startet der Host `docker run --init --name orca-runner-<runnerId>` mit den Labels `orca.managed`, `orca.runner-id` und `orca.project-id`, den Umgebungsvariablen `ORCA_RUNNER_ID`, `ORCA_PROJECT_ID` und `ORCA_REPOSITORIES` (JSON-Liste aus Alias, URL und Default-Branch), einem Healthcheck (`/tmp/orca-ready`, vom Entrypoint nach dem Klonen angelegt; erst dann meldet der Host `running`) und `--user <uid>:<gid>` des Host-Benutzers (nicht unter Windows). Der Entrypoint klont jedes Repository nach `/project/<alias>`.

Read-only gemountet werden, falls vorhanden (nach `/orca/host-login/…`, der Entrypoint kopiert sie in ein beschreibbares Home im Container):

| Auf dem Host | Zweck |
|---|---|
| `~/.claude/` | Claude-Login (FR-RUN-03); kopiert werden nur `.credentials.json`, `settings*.json`, `CLAUDE.md`, `commands/`, `agents/`, nicht der Verlauf |
| `~/.claude.json` | Kontoeinstellungen der CLI |
| `~/.gitconfig` | Git-Konfiguration (Name, E-Mail) |
| `~/.ssh/` | SSH-Schlüssel zum Klonen privater Repositories (`known_hosts` wird mitgenommen, unbekannte Hosts werden beim ersten Kontakt übernommen) |
| `~/.git-credentials` | HTTPS-Zugangsdaten des `store`-Helpers |

## Sicherheit und Grenzen

- **Logins verlassen den Host nie (FR-HOST-08).** Die Dateien werden nur lokal in den Container gemountet; zum Server gehen ausschliesslich Capabilities, Ressourcen, Versionen und Runner-Zustände. Die Datei `config.json` enthält das Host-Token (Modus `0600`); wer sie liest, kann sich als dieser Host verbinden. Im Web lässt sich das Token jederzeit durch Entfernen des Hosts widerrufen.
- Im Container liegt eine **Kopie** der Zugangsdaten (im beschreibbaren Container-Dateisystem, mit dem Entfernen des Containers weg). Die Mounts selbst sind read-only. Ein Agent im Container kann diese Zugangsdaten also lesen und nutzen; das ist der Preis dafür, dass er in Ihrem Namen arbeitet. Runner anderer Benutzer (Policy `alle im Projekt`, später) laufen mit **Ihren** Zugangsdaten: vorher die Nutzungsbedingungen von Anthropic und OpenAI prüfen.
- Aktualisierte OAuth-Tokens der CLI schreibt der Container nicht auf den Host zurück. Läuft das Token ab, hilft ein erneutes `claude /login` auf dem Host und ein neuer Runner.
- **Nicht unterstützt:** Logins im Betriebssystem-Schlüsselbund (macOS-Keychain), ssh-agent-Weiterleitung, Credential-Helper wie `gh auth` oder `osxkeychain` (nur Dateien werden gemountet), SSH-Schlüssel mit Passphrase (kein interaktives Entsperren). Für private HTTPS-Repositories `~/.git-credentials` oder einen SSH-Schlüssel ohne Passphrase verwenden.
- Der Docker-Zugriff des Daemons entspricht dem Benutzer, der ihn startet; wer Docker bedienen darf, hat auf der Maschine weitreichende Rechte. Die Repository-URLs vom Server werden vor dem Start mit derselben Regel wie im Server geprüft (nur `https`, `ssh`, `git@host:pfad`).
- Docker wird über das `docker`-CLI angesteuert (`child_process.execFile`, keine Shell). Das hält die Typsicherheit (Ausgaben werden mit Zod geparst, keine Abhängigkeit mit lückenhaften Typen) und respektiert `DOCKER_HOST` und Kontexte.

## Skripte

| Skript | Beschreibung |
|---|---|
| `build` | baut `@orca/protocol` und kompiliert nach `dist/` |
| `dev` | Watch-Build |
| `start` | `node dist/index.js` |
| `typecheck`, `lint` | `tsc --noEmit`, ESLint (`strictTypeChecked`) |
| `test` | Vitest: Docker-Adapter, Runner-Verwaltung (Fake-Docker), WebSocket-Client gegen einen Fake-Server (Reconnect, Backoff, Watchdog), CLI und Konfiguration |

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
├── job-executor.ts    JobExecutor (Schnittstelle) und JobExecutorStub (Platzhalter für Jobs)
├── config.ts          Konfigurationsdatei pro Server-URL
└── enroll.ts, link.ts, exec.ts, errors.ts, version.ts
```
