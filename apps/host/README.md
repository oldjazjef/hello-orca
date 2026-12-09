# @orca/host

Daemon `orca-host`: Läuft auf der Maschine eines Benutzers, verbindet sich **ausgehend** per WebSocket mit der hello-orca-Instanz (keine offenen Ports nötig) und startet auf Anweisung pro Projekt einen **Runner als Docker-Container**. Node 22, ESM, TypeScript strict; Single-Binary via Bun ist später geplant.

## Voraussetzungen

- **Docker** (Pflicht, auch Rootless oder Docker Desktop). `orca-host join` prüft das zuerst und meldet fehlendes Docker, fehlende Rechte oder einen toten Daemon auf Deutsch.
- Die **Claude Code CLI** (`claude`), angemeldet. Sie wird beim Beitritt erkannt (`claude --version`) und als Capability `claude` gemeldet.
- Optional die **Codex CLI** (`codex`), angemeldet. Sie wird ebenso erkannt (`codex --version`, Ausgabe `codex-cli 0.174.0`) und als Capability `codex` gemeldet. Fehlt sie, wird keine Capability gemeldet und Codex-Agents bleiben in der Queue (mit Grund).
- Das **Runner-Image** `orca-runner`: `docker build -f images/runner/Dockerfile -t orca-runner .` aus dem Repository-Wurzelverzeichnis (der hello-orca-MCP-Server wird aus dem Workspace gebaut; siehe [images/runner](../../images/runner/README.md)).

## Installation

```bash
pnpm install
pnpm --filter @orca/host build        # nach apps/host/dist
node apps/host/dist/index.js --help   # oder: pnpm --filter @orca/host exec orca-host --help
```

`package.json` enthält den `bin`-Eintrag `orca-host` (`dist/index.js`); ein globaler Aufruf als `orca-host` geht z. B. mit `pnpm link --global` im Ordner `apps/host`.

## Windows (Docker Desktop)

Unter Windows läuft `orca-host` nicht direkt: Node kann dort keine Unix-Sockets anlegen (`listen EACCES`), und der MCP-Server im Runner erreicht den Host nur über einen solchen Socket. Darum läuft `orca-host` unter Windows selbst als Linux-Container in der Docker-VM; Host und Runner teilen sich dann ein Linux-Dateisystem (`/var/lib/orca-host` in der VM).

```powershell
docker build -f images/runner/Dockerfile -t orca-runner .
docker build -f docker/host.Dockerfile -t orca-host .
.\docker\orca-host.ps1 join <link>     # Link aus «Hosts» im Web
.\docker\orca-host.ps1 run             # Container «orca-host», startet mit Docker Desktop neu
.\docker\orca-host.ps1 status          # oder: logs, stop
```

- Läuft die Instanz per `docker compose` auf derselben Maschine, hängt das Skript den Container ins Compose-Netz `hello-orca_default`. Der Link muss dann auf `http://server:3000/hosts/join/<token>` zeigen (Host-Teil des Links ersetzen), weil `localhost` im Container der Container selbst ist.
- Die Logins werden aus dem Windows-Home read-only gemountet, unter dem Pfad, den der Docker-Daemon dafür kennt (`/run/desktop/mnt/host/c/Users/<name>`); `orca-host` bekommt diesen Pfad als `HOME`. Die GitHub-CLI speichert unter Windows in `%APPDATA%\GitHub CLI`; das Skript mountet den Ordner unter seinem Daemon-Pfad und setzt `GH_CONFIG_DIR` für `orca-host`, der ihn von dort in den **Git-Sidecar** mountet (nie in den Runner des Agents; dort `~/.config/gh`). Ihr Token muss in der Datei stehen, nicht im Windows-Anmeldeinformationsspeicher: `gh auth login --insecure-storage`. Ist `gh` angemeldet, dient es im Sidecar auch als Git-Credential-Helper für github.com. Runner und Sidecar nutzen benannte Docker-Volumes (kein zusätzlicher Bind-Mount), das funktioniert auch mit Rancher Desktop.
- Das Claude-Login liegt in `%USERPROFILE%\.claude\.credentials.json`. Ist es abgelaufen, im Web-UI unter **Hosts › Anmeldungen der Agents** «Anmelden» wählen (siehe unten). Ein neuer Login im Terminal (`claude`, `/login`) wird ebenfalls übernommen, vor dem nächsten Job, ohne Neustart des Runners.
- Der Daemon läuft als uid 1000 mit der Gruppe `root` (Zugriff auf `/var/run/docker.sock` der VM); die Runner erben uid 1000.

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
- `--security-opt <opt>`: geht als `docker run --security-opt` an jeden Runner, mehrfach möglich (in der Konfiguration `runnerSecurityOpts`, dort auch von Hand änderbar; wirkt auf neu gestartete Runner). Die Codex-CLI braucht `--security-opt seccomp=unconfined`: Ihre Sandbox (bubblewrap) legt Benutzer-Namensräume an, was das Standard-seccomp-Profil von Docker verbietet (`bwrap: No permissions to create a new namespace`). Ohne die Option scheitert in Codex-Jobs jeder Befehl. Die Option schaltet den Syscall-Filter des Runner-Containers ab und schwächt damit dessen Abschottung; ohne Codex-Agents nicht setzen.

**`run`** (FR-SRV-09): Verbindet sich, meldet Capabilities, Ressourcen und Runner-Stand (`hello`), sendet alle 15 s Heartbeats und führt `startRunner`/`stopRunner` aus. Bei Verbindungsabbruch zeigt er den Status (`getrennt, versucht erneut …`) und verbindet mit exponentiellem Backoff neu (1 s, 2 s, 4 s … höchstens 60 s, mit Zufallsanteil). Wird der Host abgewiesen (falsches Token, entfernt, inkompatible Protokollversion), endet er mit einer Erklärung. Mit Strg+C beendet er sich; laufende Runner-Container bleiben bestehen und werden beim nächsten Start übernommen. Das Limit gleichzeitiger Runner (`max_runners`, im Web einstellbar) wird zusätzlich lokal durchgesetzt.

**`status`**: Docker, beigetretene Instanzen, Verbindungsstand eines laufenden `run` (über `state-*.json` im Konfigurationsordner) und dessen Runner.

**Mehrere Instanzen (FR-SRV-10):** Die Konfiguration ist pro Server-URL aufgebaut; `join` mit einem Link einer weiteren Instanz fügt einen Eintrag hinzu. Gibt es mehrere, wählt `run --server <url>` die Instanz (ein Daemon pro Instanz).

## Jobs

Der Server weist Jobs per `assignJob` zu (Protokollversion 5: mit `capability` des Agents, seinem `permissions` (Modus und freigegebene Befehle), `limits` für Zeit und Runden sowie dem Commit-Trailer `Orca-Job: #<n>`) und bricht sie per `cancelJob` ab. `DockerJobExecutor` (`src/docker-job-executor.ts`) führt sie im Runner-Container aus (FR-JOB-05 bis 09, FR-MERGE-01, FR-AUD-02). Welche CLI startet, entscheidet die Capability des Agents über den `CliAdapter` (`src/cli-adapter.ts`): `claude` → `claude -p`, `codex` → `codex exec`. Eine andere Capability hat keine CLI; der Job scheitert dann vor dem Start mit einer Meldung.

1. **Worktrees:** Je Repository `git fetch origin` und `git worktree add -B orca/job-<n> /work/job-<n>/<alias> origin/<start>`. Start ist der Branch des Jobs (`branch`), wenn es ihn auf `origin` schon gibt, sonst der Standard-Branch. Lokal arbeitet jeder Job auf `orca/job-<n>`, auch wenn er auf einen gemeinsamen Branch veröffentlicht (Plan: `orca/plan-<n>`): Git erlaubt einen Branch nur in einem Worktree. Den Commit danach merkt sich hello-orca als Startpunkt. Reste eines früheren Laufs werden vorher entfernt.
2. **CLI headless:** Der Prompt besteht aus Team-Prompt, Agent-Prompt, Auftrag und einem hello-orca-Hinweis (Ordnerstruktur, Trailer, Werkzeuge, kein Push; bei `read_only` stattdessen «nichts ändern, nichts committen»). Arbeitsverzeichnis ist der Worktree bei einem Repository, sonst `/work/job-<n>` mit einem Unterordner je Repository. Jedes Argument ist ein eigener Eintrag der Argumentliste; es gibt keine Shell.

   **Claude** (`claude -p`, Capability `claude`):
   `claude -p --output-format stream-json --verbose --max-turns <n> <Modusflags> --mcp-config <mcp.json> <Browser-JSON> --strict-mcp-config --allowedTools <Werkzeuge> -- <prompt>`, mit `MCP_TOOL_TIMEOUT=3600000` (eine Stunde, damit ein Frageaufruf nicht vorzeitig abbricht). Das Rundenlimit setzt Claude selbst durch (`--max-turns`).

   **Codex** (`codex exec`, Capability `codex`, Codex CLI 0.174.0):
   `codex exec --json --cd <Arbeitsverzeichnis> <Modusflags> -c approval_policy="never" -c mcp_servers.orca.command="node" -c mcp_servers.orca.args=["/opt/orca/runner-mcp/dist/index.js"] -c mcp_servers.orca.env={ORCA_MCP_SOCKET="<Socket>"} -c mcp_servers.orca.tool_timeout_sec=3600 -c mcp_servers.orca.default_tools_approval_mode="approve" -c mcp_servers.browser.command="playwright-mcp" -c mcp_servers.browser.args=[…] -c mcp_servers.browser.default_tools_approval_mode="approve" [--add-dir <repo>/.git] -- <prompt>`. Der hello-orca-MCP-Server wird also per `-c` registriert, nicht über eine Datei. `default_tools_approval_mode="approve"` ist nötig, weil Codex mit `approval_policy="never"` sonst jeden Aufruf der hello-orca-Werkzeuge als «braucht Freigabe» ablehnt. Die Codex-CLI kennt kein Rundenlimit; hello-orca zählt die Ereignisse `turn.started` mit und bricht bei Überschreitung mit «Das Rundenlimit von <n> Runden wurde erreicht.» ab. Nutzt die Konfiguration aus `~/.codex/config.toml` weitere MCP-Server, laufen sie mit (Codex kennt kein `--strict-mcp-config`).

   **Modell je Agent (FR-TEAM-02):** Gibt der Agent ein Modell vor, trägt `assignJob` es im Feld `model` (Protokollversion 8), und der Host setzt `--model <name>` vor den Prompt, bei Claude wie bei Codex (`claudeModelArgs`, `codexModelArgs`). Ohne Modell fehlt das Flag und die CLI nimmt ihren Standard. Der Name geht unverändert an die CLI: Aliase wie `sonnet` oder `opus` (Claude) und volle Namen wie `claude-sonnet-5-5` oder `gpt-6.2-sol` (Codex). Die Weboberfläche schlägt je Capability passende Namen vor (`AGENT_MODEL_SUGGESTIONS` in `@orca/protocol`), nimmt aber jeden gültigen Namen; einen unbekannten Namen meldet erst die CLI beim Start als Fehler des Jobs.

   **Berechtigungsmodus je Agent (FR-TEAM-02)**, pro Job aus dem Agent übernommen:

   | Modus | Claude | Codex |
   |---|---|---|
   | `read_only` (Nur lesen) | `--tools Read,Glob,Grep,WebSearch,WebFetch,Agent,TodoWrite --permission-mode dontAsk`: Bash, Edit, Write und MultiEdit stehen der CLI gar nicht zur Verfügung. Kein Commit, kein Push. | `--sandbox read-only`. Kein Commit, kein Push. |
   | `edit` (Dateien ändern) | `--permission-mode acceptEdits` und `Bash` in `--allowedTools`: die ganze Shell im isolierten Runner. | `--sandbox workspace-write` mit `sandbox_workspace_write.network_access=true` (Netzwerk für `npm install` u. ä.; schreibbar sind das Arbeitsverzeichnis und das `.git` jedes Repositories per `--add-dir`). |
   | `edit_and_run` (Dateien ändern und freigegebene Befehle ausführen) | `--permission-mode acceptEdits`, aber nur je freigegebenem Befehl `--allowedTools Bash(<Befehl>:*)`, z. B. `Bash(pnpm test:*)`. | Nicht unterstützt: Der Host lehnt den Job ab, der Server verhindert die Einstellung für Codex-Agents. |
   | `full` (Alles erlaubt) | `--dangerously-skip-permissions` (kein `--permission-mode`). | `--dangerously-bypass-approvals-and-sandbox`. Nur in isolierten Runnern verwenden. |
   | Koordinator (`assignJob.coordinator`, Modus `read_only`) | `--dangerously-skip-permissions` und `--disallowedTools Bash(git push:*) Bash(gh pr create:*) Bash(gh pr merge:*)`: Shell, Dateien, Web und Unteragents wie Claude Code, damit er kleine Aufgaben (ausprobieren, Screenshots, Board) selbst erledigt. Kein Commit, kein Push. | `--dangerously-bypass-approvals-and-sandbox`. Kein Commit, kein Push. |

   Dazu in jedem Modus: bei Claude `WebSearch`, `WebFetch`, `Agent` (Unteragents) und `TodoWrite` in `--allowedTools`, bei Codex `-c web_search="live"`.

   Die hello-orca-Werkzeuge (`mcp__orca__post_message`, `mcp__orca__ask_human`, `mcp__orca__read_messages`) und der eingebaute Browser (`mcp__browser`, alle seine Werkzeuge) bleiben in allen Modi erlaubt. Freigegebene Befehle sind Prefixe nach der Regelsyntax von Claude: `Bash(pnpm test:*)` gilt für Aufrufe, die mit `pnpm test` beginnen, nicht für `pnpm install`. Nicht geprüft ist, wie Claude zusammengesetzte Befehle (`&&`, `;`) gegen eine Prefix-Regel bewertet; deshalb sind Shell-Operatoren, Anführungszeichen und Zeilenumbrüche schon bei der Eingabe ausgeschlossen (siehe `AllowedCommand` in `@orca/protocol`). Die Flags sind gegen `claude --help` und `codex exec --help` der Version 2.1.337 bzw. 0.174.0 gewählt; ein Probelauf ohne Anmeldung hat die Flags akzeptiert (kein Parserfehler), ein Lauf mit Anmeldung ist noch offen.
3. **Ausgabe (FR-JOB-06):** Jede Zeile von stdout wird als JSON gelesen. Claude: `system`, `assistant`, `result`; Codex (`src/codex-stream.ts`): `thread.started`, `turn.started`, `turn.completed`, `turn.failed`, `item.started`/`item.completed` (Agent-Nachricht, Befehl, MCP-Aufruf, Dateiänderung) und `error` (Verbindungsmeldungen «Reconnecting …» gelten als Status, nicht als Fehler). Bekannte Ereignisse werden übersetzt; unbekannte werden als Status-Eintrag mit ihrem Namen weitergereicht, nicht verworfen. Erkennt eine der beiden CLIs ein erreichtes Nutzungslimit, steht «Nutzungslimit» im Fehlertext. Die Ausgabe geht gesammelt als `jobOutput` mit fortlaufender `seq` je Job (alle 500 ms oder bei 16 KB). Stderr erscheint als Fehler (bei Codex als Status, weil dort das Verbindungsprotokoll landet).
4. **Nach Exit 0:** Bei `read_only` endet der Job hier als `succeeded`, ohne Commit und Push. Sonst je Repository mit Änderungen `git add -A` und ein Commit «Orca-Job #<n>: <erste Zeile des Auftrags>» mit dem Trailer. Danach zählt hello-orca die eigenen Commits seit dem Startpunkt; bei mehr als 0 wird `git push origin HEAD:refs/heads/<branch>` ausgeführt (`HEAD`, damit auch Commits auf einem eigenen Branch des Agents ankommen). Ohne eigene Commits (z. B. eine reine Prüfung) gibt es keinen Push und keinen PR (FR-MERGE-01). Weist `origin` den Push ab, weil ein paralleler Job desselben Plans schon gepusht hat, holt hello-orca den Branch, führt ihn zusammen und versucht es bis zu dreimal; ein Konflikt ist ein Fehler des Repositories. Ist `gh` im Container angemeldet und das Remote auf `github.com`, sucht hello-orca den offenen PR des Branches (`gh pr list --head <branch> --state open`) und erstellt sonst einen (`gh pr create`); gemeldet wird dessen URL. Sonst bzw. bei einem Fehler von `gh` gibt es einen Vergleichslink: GitHub (`compare`), GitLab (neue Merge-Request), Gitea/Forgejo (`compare`). Remotes als `https://`, `ssh://` und `git@host:pfad` werden gleich behandelt.
5. **Ergebnis:** Ein `jobResult` mit Status, Fehler, Kurzfassung der CLI und je Repository Branch, Push, Commit-Zahl, PR- bzw. Vergleichslink. Danach werden die Worktrees entfernt; der Branch bleibt.

**Eingebauter Browser:** Jeder Job bekommt neben dem hello-orca-MCP-Server einen zweiten MCP-Server `browser`: [Playwright MCP](https://github.com/microsoft/playwright-mcp) (`playwright-mcp`, im Runner-Image) mit der Chromium Headless Shell. Damit kann jeder Agent, ob Claude oder Codex, Seiten öffnen, klicken, Formulare ausfüllen, Seiten-Snapshots lesen und Screenshots machen (Werkzeuge `mcp__browser__browser_navigate`, `…_click`, `…_take_screenshot` usw.). Die Argumente stehen in `browserMcpArgs` (`src/job-plan.ts`): `--headless --isolated --no-sandbox --executable-path /usr/local/bin/orca-headless-shell --output-dir /work/job-<n>/.browser`. `--isolated` hält das Profil nur im Speicher, kein Job sieht Cookies eines anderen; jeder Job startet seinen eigenen Browser, auch wenn mehrere Jobs im selben Runner laufen. `--no-sandbox`, weil Chromiums Sandbox Benutzer-Namensräume braucht, die das Standard-seccomp-Profil von Docker verbietet; die Isolation übernimmt der Container. Der Ausgabeordner liegt im Job-Ordner, aber ausserhalb der Worktrees (nie in einem Commit) und wird mit ihm aufgeräumt. Der Browser läuft im Runner-Container, also erreicht er einen Dev-Server, den der Agent dort startet, unter `http://localhost:<port>`, und das Netz so weit, wie der Container es darf. Claude bekommt die Konfiguration als JSON-Zeichenkette als zweiten Wert von `--mcp-config` (die CLI nimmt Dateien und Zeichenketten), Codex per `-c`. Geprüft mit Claude Code 2.1.337 (das `init`-Ereignis zeigt `browser` als `connected` mit 25 Werkzeugen, auch mit `--tools Read,Glob,Grep`), Codex 0.174.0 (`codex mcp list` mit den `-c`-Werten) und Playwright MCP 0.0.86 (Navigation und Screenshot über stdio). Ein Agentenlauf mit Anmeldung ist noch offen. Die Screenshots gehen als Bild an das Modell zurück; sie im Chat zu zeigen, ist noch nicht eingebaut.

**Werkzeuge für Agenten (FR-MCP-01 bis 05):** Jeder Job bekommt einen Unix-Socket, über den der MCP-Server im Container (`/opt/orca/runner-mcp/dist/index.js`, Paket `apps/runner-mcp`) seine Werkzeugaufrufe weitergibt. `AgentRelay` (`src/agent-relay.ts`) legt dafür vor dem Start einen Ordner mit zufälligem Namen unter `<Konfigurationsordner>/run/<runnerId>/` an (Modus `0700`), schreibt darin `mcp.json` (Modus `0600`) für Claude mit dem Server `orca`, der die Umgebungsvariable `ORCA_MCP_SOCKET` auf den Socket im Container setzt, und öffnet den Socket (Zeilen mit JSON, Protokoll `agentRequest`/`agentResponse`, Protokollversion 5). Codex bekommt denselben Socket über `-c` (siehe Schritt 2). Die `open`-Methode liefert beide Pfade. Der Host leitet jede Anfrage an den Server weiter und gibt die Antwort an die wartende Verbindung zurück. Ist die Verbindung gerissen, sendet er offene Anfragen nach dem nächsten `welcome` erneut; der Server antwortet dann mit dem gespeicherten Ergebnis, ohne doppelt zu schreiben. Nach dem Job wird der Socket geschlossen und der Ordner entfernt. Der Socketpfad darf höchstens 100 Zeichen lang sein; sonst bricht der Job mit einer Meldung ab.

Die Mounts sind je Runner, nicht je Job, weil sich Mounts an einem laufenden Container nicht mehr ändern lassen: Der Ordner `run/<runnerId>` ist im Container als `/orca/jobs` eingebunden. Daraus folgen zwei Grenzen. Erstens sehen alle Jobs desselben Runners die Socket-Ordner der anderen Jobs (Namen und Sockets), weil sie im selben Container als derselbe Benutzer laufen. Zweitens funktionieren Unix-Sockets über Bind-Mounts unter Docker Desktop (macOS, Windows) möglicherweise nicht; das ist dort nicht geprüft. Der Start des Claude-Aufrufs mit `--mcp-config` und `--strict-mcp-config` ist gegen die Flags der CLI `2.1.337` geprüft, ein echter Lauf mit Anmeldung ist noch offen.

**Limits und Abbruch (FR-JOB-08/09):** `limits.timeoutMs` gilt für den ganzen Lauf. Bei Zeitüberschreitung und bei `cancelJob` wird die Prozessgruppe der CLI im Container mit SIGTERM beendet, nach `killGraceMs` (10 s) mit SIGKILL. Abbruch ergibt `cancelled` ohne Commit und Push; Zeitüberschreitung ergibt `failed` mit Begründung. Ein erreichtes Rundenlimit ist ein Fehler (bei Codex zählt hello-orca die Runden selbst, siehe Schritt 2). Startet Claude `setsid`-gestützt in eigener Prozessgruppe, erreichen Signale auch Kindprozesse (etwa Werkzeuge der CLI).

**Nutzungslimit (FR-RUN-09):** Meldet die CLI ihr Nutzungslimit (Claude: «usage limit reached» u. ä.; Codex: «You've hit your usage limit»), endet der Job als `failed` mit einem Fehlertext, der «Nutzungslimit» enthält. Der Server wertet das noch nicht aus.

**Fehlschlag:** Endet die CLI mit Fehler, wird nichts committet. Ungesicherte Änderungen im Worktree gehen dann beim Aufräumen verloren; Commits eines früheren Laufs bleiben im Container auf dem Branch, bis der Container entfernt wird.

**Verbindungsabbruch (FR-SRV-09):** Job-Nachrichten, die ohne Verbindung entstehen, werden gepuffert (höchstens 2000; bei Überlauf fällt die älteste Live-Ausgabe weg) und nach dem nächsten `welcome` in Reihenfolge gesendet. Nachrichten, die schon auf einer gerissenen Verbindung lagen, werden nicht erneut gesendet, weil der Server noch nicht bestätigt; das folgt mit dem Teil B. Wird ein bereits beendeter Job erneut zugewiesen, läuft er nicht noch einmal, sondern sein Ergebnis wird nochmals gesendet.

**Einstellungen** (`src/job-config.ts`, fest im Code): Batch-Intervall 500 ms, höchstens 16 KB je `jobOutput`, Wartezeit vor SIGKILL 10 s, Puffer 2000 Nachrichten, 200 abgeschlossene Jobs im Gedächtnis.

**Praxistest Git-Trennung (Docker 29, Testimage aus Entrypoint, `orca-git` und `gh` auf `node:22-bookworm`; die echten CLIs und der apt-Schritt des Dockerfiles waren in der Sandbox nicht erreichbar):** Mit den Klassen des Hosts (`RunnerManager`, `DockerGitSidecar`, `DockerJobExecutor`) gegen einen https-Git-Server mit Basic-Auth (`git http-backend`) und einen sshd (Schlüssel aus einem gemounteten `~/.ssh`) geprüft: Mirror-Clone im Sidecar, Klon im Agent vom Mirror, zwei parallele Jobs auf demselben Branch (Push-Rejected, Fetch, Merge, zweiter Push), Push per https und ssh, Commit-Identität des Hosts, ein simulierter böswilliger Agent (setzt `credential.helper`, `core.sshCommand`, `pushurl`, `insteadOf`, `core.hooksPath` und Hooks in seinem Repository: keine Anfrage ausserhalb des Repositories, keine mit Zugangsdaten auf fremde Pfade), im Agent keine Zugangsdaten (`~/.ssh`, `~/.git-credentials`, gh-Konfiguration, Umgebung, Dateisystemsuche), `/orca/host-login` nur mit den erlaubten Claude-/Codex-Dateien, `/etc/passwd` nicht beschreibbar, `su` ohne setuid, `NoNewPrivs: 1`, Aufräumen der Volumes bei `stopRunner`; mit uid 1000 und mit fremder uid (4242).

**Praxistest (Jobs):** Der Ablauf wurde gegen einen echten Container (`node:22-bookworm` mit Git, lokales Bare-Repository als `origin`, eine Fake-CLI an Stelle von `claude`) geprüft: Erfolg mit Commit und Push, keine Änderungen, Zeitlimit, Nutzungslimit und Abbruch. Die echte Claude-CLI und `gh` waren dabei nicht verfügbar.

## Koordinator und Abhängigkeiten (Schritt 7c)

- **Werkzeuge:** Alle hello-orca-Werkzeuge, auch `request_job` und `propose_plan`, stehen in `--allowedTools` (`ORCA_TOOLS` ist das Enum `AgentToolName` des Protokolls). Der Prompt erklärt `request_job` nur mit dem Hinweis, es sparsam zu nutzen. Ob ein Job den Plan vorlegen darf, entscheidet der Server (nur der Koordinator).
- **Protokoll:** Der Host meldet Version 7 (`HOST_PROTOCOL_VERSION`). Die neuen Werkzeuge laufen über den bekannten `agentRequest`-Weg; der Host ändert dafür nichts an der Ausführung.
- **Tests:** `test/job-plan.test.ts` (Hinweis zu `request_job`, Werkzeugliste) und `test/permissions-argv.test.ts` (`--allowedTools` mit den neuen Werkzeugen).

## Change Sets und Merge (Schritt 7b)

- **Merge (`mergeChangeSet`):** `ChangeSetExecutor` (`src/change-set-executor.ts`) führt die `gh`-Befehle im **Git-Sidecar** aus (kurzlebiger Container mit den Zugangsdaten des Host-Besitzers, ohne Checkout und nie im Container des Agents), als Argumentliste ohne Shell mit `--repo [HOST/]OWNER/REPO`, abgeleitet aus der Adresse des Pull Requests (`ghRepoOfPullRequest`). Zuerst prüft er **alle** PRs mit `gh pr view <n> --json state,mergeable,mergeStateStatus`. Ist einer in Konflikt (`CONFLICTING` oder `DIRTY`), endet der Lauf mit `conflict`; ist einer blockiert (z. B. `BLOCKED`, `DRAFT`, `UNKNOWN`) oder nicht offen, endet er mit `failed`. In beiden Fällen wird nichts gemergt. Nur wenn alle mergebar sind, mergt er in der Reihenfolge `mergeOrder` mit `gh pr merge <n> --<methode> --delete-branch=false`.
- **Teilerfolg:** Schlägt ein Merge nach dem ersten fehl, endet der Lauf mit `partially_merged` (sonst `failed`, wenn noch nichts gemergt war). GitHub kann Merges über mehrere Repositories nicht atomar ausführen; das ist die bekannte Grenze. Der Bericht nennt je Repository den Zustand und den Merge-Commit (aus `gh pr view <n> --json state,mergeCommit`, fehlt er, bleibt er weg).
- **PR-Stand (`refreshChangeSet`):** Dieselbe Einstufung ohne Merge; der Bericht geht als `prStatus` an den Server. Ein Fehler oder eine unerwartete Antwort betrifft nur das Repository (Zustand `unknown` mit Grund).
- **Gh-Antworten:** Jede Antwort von `gh` wird mit Zod geprüft (`GhPrView`, `GhMergedPrView`, `GhPrUrl`), auch die Ausgabe `--json`. Eine nicht passende Antwort ist ein Fehler, kein Stillstand.
- **Konfliktjob:** Bei `assignJob` mit `existingBranch` muss `origin/<branch>` existieren; der Job setzt ihn fort und aktualisiert den bestehenden PR (wie jeder Job, dessen Branch es schon gibt: Plan, Folgeauftrag, erneuter Versuch).
- **Ablage:** `DockerJobExecutor` und `ChangeSetExecutor` teilen sich den `DockerGitSidecar` (`src/git-sidecar.ts`); `DockerJobExecutor` und `RunnerManager` nutzen ihn auch für Mirror und Push. Ohne Change-Set-Ausführung im Client meldet der Host `failed` mit «Dieser Host kann Change Sets nicht mergen.».
- **Tests:** `test/change-set-executor.test.ts` (Vorab-Prüfung, Reihenfolge, Konflikt, Blockade, Teilerfolg, unerwartete Ausgabe), `test/change-set-plan.test.ts` (Einstufung, Argumentlisten, Zod-Parsing), `test/docker-job-executor.test.ts` (Konfliktjob auf bestehendem Branch).

## Was der Runner bekommt

Der Host trennt zwei Container: den **Runner** (hier laufen die Agents mit voller Shell; das Netz ist standardmässig auf eine Allowlist beschränkt, siehe «Netzwerk-Allowlist») und den kurzlebigen **Git-Sidecar** (nur dort liegen die Git-, SSH- und GitHub-Zugangsdaten des Host-Besitzers). Der Agent kann sie nicht lesen, weder per Dateisystem noch über `/proc` (eigener PID-Namensraum, nichts geteilt ausser drei Docker-Volumes).

Pro `startRunner` legt der Host zuerst die Volumes `orca-mirror-<runnerId>`, `orca-project-<runnerId>` und `orca-work-<runnerId>` an und lässt den Sidecar (`docker run --rm --entrypoint /usr/local/bin/orca-git …`) je Repository einen **Mirror** `/orca/mirror/<alias>.git` von der echten URL anlegen (mit den Zugangsdaten). Dann startet er `docker run --init --name orca-runner-<runnerId>` mit den Labels `orca.managed`, `orca.runner-id`, `orca.project-id`, `orca.layout=3` und `orca.egress` (`allowlist` oder `open`), den Umgebungsvariablen `ORCA_RUNNER_ID`, `ORCA_PROJECT_ID`, `ORCA_REPOSITORIES` (JSON-Liste aus Alias und Default-Branch, **ohne URL**), `GIT_AUTHOR_NAME`/`GIT_AUTHOR_EMAIL`/`GIT_COMMITTER_NAME`/`GIT_COMMITTER_EMAIL` (aus `git config --global user.name/user.email` des Hosts, sonst «hello-orca»), einem Healthcheck (`/tmp/orca-ready`, vom Entrypoint nach dem Klonen angelegt; erst dann meldet der Host `running`), `--security-opt no-new-privileges` (zusätzlich zu `runnerSecurityOpts`) und `--user <uid>:<gid>` des Host-Benutzers (nicht unter Windows). Der Entrypoint klont jedes Repository vom Mirror (lokaler Pfad, ohne Zugangsdaten) nach `/project/<alias>`; `origin` ist der Mirror.

| Volume | Runner (Agent) | Git-Sidecar |
|---|---|---|
| `orca-mirror-<runnerId>` → `/orca/mirror` | read-only | schreibend (nur er schreibt den Mirror und dessen Konfiguration) |
| `orca-project-<runnerId>` → `/project` (Klone) | schreibend | read-only (Worktrees verweisen per `.git`-Datei auf `/project/<alias>/.git`) |
| `orca-work-<runnerId>` → `/work` (Worktrees der Jobs) | schreibend | read-only |

Der Ablauf eines Jobs:

1. **Fetch:** Der Sidecar aktualisiert den Mirror (`orca-git mirror-sync`), der Agent-Container holt daraus (`git fetch origin`) und legt den Worktree an.
2. **Push:** Der Agent committet im Worktree (Identität aus der Umgebung). Danach holt der Sidecar `HEAD` des Worktrees in seinen **eigenen** Mirror und pusht von dort gehärtet an die ausdrückliche Repository-URL (`orca-git push`). Repo-lokale Konfiguration des Agents (`credential.<url>.helper`, `core.sshCommand`, `core.hooksPath`, `url.*.insteadOf`, `remote.*.pushurl`, Hooks) kann den Push nicht umleiten oder Zugangsdaten abgreifen, weil mit Zugangsdaten nie ein Git-Befehl in einem Repository des Agents läuft. Weist das Remote ab (paralleler Job auf demselben Branch), aktualisiert der Host den Mirror, der Agent holt den Stand, führt ihn zusammen, und der Push wird wiederholt (bis zu dreimal).
3. **Pull Requests:** `gh auth status`, `pr list`, `pr create` laufen im Sidecar mit `--repo <owner>/<name>` und `--head <branch>`.

Zusätzlich wird der Ordner `run/<runnerId>` des Konfigurationsordners als `/orca/jobs` (beschreibbar) eingebunden; er enthält die Job-Sockets (siehe Abschnitt Jobs).

**CLI-Logins im Runner:** Read-only nach `/orca/host-login/…` gemountet wird ein Staging-Ordner (`host-login/` im Konfigurationsordner, `src/mounts.ts`), in den der Host vor jedem Runner-Start und jedem Job nur diese Einträge kopiert (Änderungszeiten bleiben erhalten, damit der Abgleich im Container neuere Dateien erkennt). Der Entrypoint kopiert sie in ein beschreibbares Home im Container:

| Auf dem Host | Zweck |
|---|---|
| `~/.claude/.credentials.json`, `settings.json`, `settings.local.json`, `CLAUDE.md`, `commands/`, `agents/` | Claude-Login und -Einstellungen (FR-RUN-03); **nicht** der Rest von `~/.claude` (`projects/` mit Sitzungsverläufen, `history`, …) |
| `~/.claude.json` | Kontoeinstellungen der CLI |
| `~/.codex/auth.json`, `config.toml` | Codex-Login (FR-HOST-08); nicht Sitzungen oder Logs |

**Zugangsdaten nur im Sidecar** (read-only, jeweils nur wenn vorhanden; der Sidecar kopiert sie in ein flüchtiges Home):

| Auf dem Host | Zweck |
|---|---|
| `~/.ssh/` | SSH-Schlüssel zum Klonen und Push (`known_hosts` wird mitgenommen, unbekannte Hosts werden beim ersten Kontakt übernommen) |
| `~/.git-credentials` | HTTPS-Zugangsdaten des `store`-Helpers |
| `~/.config/gh/` bzw. `GH_CONFIG_DIR` | Login der GitHub-CLI für Pull Requests (FR-MERGE-01) und als Credential-Helper für github.com; ein in hello-orca angemeldeter GitHub-Login (Hosts › Anmeldungen) hat Vorrang und kommt per Standardeingabe |

`~/.gitconfig` wird nicht mehr gemountet: nur `user.name` und `user.email` werden gelesen (siehe oben). Für fremde uids (alles ausser 1000) mountet der Host eine ergänzte `/etc/passwd` read-only über `/etc/passwd` (`src/passwd.ts`), weil `ssh` im Sidecar einen passwd-Eintrag verlangt und `/etc/passwd` im Image nicht mehr beschreibbar ist.

**Aufräumen und Übernahme:** `stopRunner` entfernt den Container und alle drei Volumes (ebenso ein von Docker beendeter Runner, dessen Container verschwunden ist). Beim Start übernimmt `orca-host` nur Container mit dem Label `orca.layout=3`; Container aus einer älteren Version (Zugangsdaten im Container des Agents, keine Volumes) werden **nicht** übernommen, sondern entfernt, damit diese Zugangsdaten nicht weiterleben. Laufende Jobs darauf gehen verloren; der Server startet den Runner bei Bedarf neu.

**Bekannte Grenzen der Trennung:** Submodule privater Repositories können im Agent nicht geklont werden, Git-LFS-Objekte werden nicht geladen (Zeiger-Dateien statt Inhalt), `git fetch` im Agent kennt nur den Stand des Mirrors (aktualisiert der Host vor jedem Job und vor jedem Push-Retry). Ein Agent kann den Mirror nicht manipulieren (read-only).

## Netzwerk-Allowlist (Plugin «Netzwerk»)

`startRunner` trägt `network` (`{ mode: "open" }` oder `{ mode: "allowlist", allow: [...] }`, Protokollversion 12). Die Allowlist ist die eingebaute Liste (`NETWORK_DEFAULT_ALLOW` im Protokoll: Anthropic, OpenAI/Codex, Paketquellen, GitHub lesend) plus die Hosts des Projekts. Der Server berechnet sie beim Start des Runners; Änderungen im Plugin gelten ab dem nächsten Start. Ältere Hosts (Version < 12) weist der Server wie bisher mit `incompatible_version` ab.

**Offen** (Plugin ausgeschaltet): wie bisher, Standardnetzwerk, kein Proxy.

**Allowlist:** Pro Runner legt der Host an, nur mit dem `docker`-CLI (`network create --internal`, `run --network`, `network connect`; keine iptables, keine Änderungen am Host, läuft so auch mit Docker Desktop und Rancher Desktop):

1. `docker network create --internal orca-net-<runnerId>`: ein Netzwerk ohne Route nach draussen (Labels `orca.egress-network`, `orca.runner-id`).
2. Den **Egress-Proxy** `orca-proxy-<runnerId>` (gleiches Image, `--entrypoint node /opt/orca/egress-proxy/dist/index.js`, Quelltext in `apps/egress-proxy`): am internen Netzwerk und zusätzlich am Standardnetzwerk (`docker network connect bridge`), `--cap-drop ALL`, `no-new-privileges`, `--read-only`, 128 MB, 128 Prozesse, ohne Label `orca.managed` (zählt also nicht als Runner). Die Allowlist steht als JSON in `ORCA_EGRESS_ALLOW`.
3. Den Runner **nur** am internen Netzwerk, mit `HTTP_PROXY`/`HTTPS_PROXY`/`http_proxy`/`https_proxy=http://orca-proxy-<runnerId>:3128` und `NO_PROXY=localhost,127.0.0.1`. Claude Code, Codex, npm, pip und curl nutzen den Proxy; der eingebaute Browser bekommt `--proxy-server` (`browserMcpArgs`). Was den Proxy ignoriert, hat keine Route: Sogar die DNS-Auflösung externer Namen scheitert im Runner.

Der Proxy ist ein HTTP-Forward-Proxy für `http://` (Port 80) und `CONNECT host:443` (Tunnel, kein TLS-Abfangen). Er lässt einen Host zu, wenn er exakt oder per `*.suffix` (jede Subdomain, nicht der Suffix selbst) in der Allowlist steht. Er lehnt IP-Literale ab (auch Dezimal-/Hex- und IPv6-Schreibweisen) und andere Ports, löst den Namen selbst auf und lehnt ab, wenn **eine** Adresse Loopback, privat (RFC 1918, `fc00::/7`), Link-Local (`169.254/16` samt Cloud-Metadaten, `fe80::/10`), CGNAT (`100.64/10`), Multicast, reserviert oder `0.0.0.0` ist. Verbunden wird mit der geprüften Adresse (keine zweite Auflösung, kein DNS-Rebinding). Abgelehnte Anfragen bekommen `403` mit kurzem deutschem Grund; jede Entscheidung ist eine JSON-Zeile auf der Standardausgabe des Proxys.

**Blockierte Hosts anzeigen:** Am Ende jedes Jobs liest der Host die Ablehnungen seit dem Start des Jobs (`docker logs --since`, Zeitmarke von der Uhr des Docker-Daemons) und hängt, falls es welche gab, eine Zeile an die Jobausgabe an: «Netzwerk: blockiert wurden example.com (3×) … — im Plugin «Netzwerk» freigeben». Grundsätzlich gesperrtes (IP-Adressen, interne Adressen, andere Ports) steht getrennt davon.

**Aufräumen und Übernahme:** `stopRunner`, ein fehlgeschlagener Start, ein verschwundener oder beendeter Runner entfernen Proxy-Container und Netzwerk (nach dem Runner-Container, der am Netzwerk hängt), wie die Volumes. Beim Start des Daemons übernimmt `orca-host` einen Runner mit `orca.egress=allowlist` nur, wenn sein Proxy noch läuft; sonst wird er samt Proxy, Netzwerk und Volumes entfernt. Proxy-Container und Netzwerke ohne übernommenen Runner räumt er auf. `RUNNER_LAYOUT` ist 3: Container aus Layout 2 hatten offenes Netzwerk und werden nicht übernommen. Der Git-Sidecar und der Anmelde-Ablauf bleiben im Standardnetzwerk (vertrauenswürdig, brauchen GitHub und OAuth).

**Grenzen:** Erlaubte Hosts bleiben ein Weg nach draussen (Abfluss von Quellcode, Projektvariablen und dem eigenen Login ist dorthin möglich). Der Tunnel wird nicht entschlüsselt: Ein erlaubter Host mit gemeinsamer CDN-Infrastruktur («Domain Fronting») lässt sich nicht von einem anderen unterscheiden. Der Proxy lauscht auch am Standardnetzwerk; andere Container dort könnten ihn nutzen, kämen damit aber nur an erlaubte Hosts. Webzugriff der Agents (WebFetch, Browser) erreicht nur erlaubte Hosts; die Websuche läuft serverseitig bei Anthropic und funktioniert weiter.

**Praxistest Netzwerk-Allowlist (Docker 29, Testimage aus `node:22-bookworm` mit Entrypoint und Proxy; das echte Runner-Image war in der Sandbox nicht baubar):** Mit `RunnerManager` und `CliDocker` geprüft: Der Runner hängt nur am `--internal`-Netzwerk; erlaubte Hosts per HTTP und HTTPS-CONNECT (ein Testserver in einem Docker-Netzwerk mit der Dokumentationsadresse 198.51.100.0/24, dem Proxy per `docker network connect` zugänglich) und `*.suffix` gehen durch, der Suffix selbst nicht; nicht erlaubte Hosts, IP-Literale (`169.254.169.254`, Docker-Gateway, Dezimalform, `::1`) und ein erlaubter Name mit privater Adresse (`10.77.0.5`) ergeben 403; `curl --noproxy '*'`, `net.connect` und DNS-Auflösung im Runner scheitern ohne Route; `docker logs --since` liefert die blockierten Hosts; `adoptExisting` übernimmt Runner samt Proxy; `stopRunner` entfernt Container, Netzwerk und Volumes. Der Offen-Modus bleibt am Standardnetzwerk ohne Proxy.

## Sicherheit und Grenzen

### Anmelden aus hello-orca (FR-HOST-09)

Unter **Hosts › Anmeldungen der Agents** sieht jedes Mitglied den Status je Host und Anbieter; der Besitzer kann sich dort anmelden oder erneuern:

- **Claude:** `claude setup-token` läuft in einem kurzlebigen Container aus dem Runner-Image. hello-orca zeigt den Link auf claude.ai, danach den dort angezeigten Code in hello-orca einfügen. Ergebnis ist ein Token für ein Jahr ohne Refresh-Token: Es kann den Login im Terminal nicht entwerten und umgekehrt. Der Runner bekommt es pro Job als `CLAUDE_CODE_OAUTH_TOKEN`.
- **Codex:** `codex login --device-auth` (Link und Gerätecode). In den ChatGPT-Einstellungen muss die Anmeldung per Gerätecode erlaubt sein. Codex erneuert sein Token selbst; der neuere Stand wird nach jedem Job zurück auf den Host übernommen.
- **GitHub:** `gh auth login --web` (Link und Gerätecode); dient auch als Git-Credential-Helper.

Die Zugangsdaten liegen in `agent-logins/` im Konfigurationsordner (Ordner 0700, Dateien 0600), gehen per Standardeingabe in den Container (nie als Argument) und nie an den Server. Über den Server laufen nur Status, Link, Gerätecode und der Bestätigungscode von Claude (nur durchgereicht, nicht gespeichert). Ohne hello-orca-Login gilt der Login der CLI auf dem Rechner; er wird vor jedem Job frisch aus dem Mount übernommen, sobald er neuer ist. Weist ein Anbieter die CLI ab, meldet der Host den Login als abgelaufen und der Job wartet auf die neue Anmeldung. «Erneut prüfen» vergisst die Abweisung, z. B. nach einer Anmeldung im Terminal.

- **Logins verlassen den Host nie (FR-HOST-08).** Die Dateien werden nur lokal in den Container gemountet; zum Server gehen ausschliesslich Capabilities, Ressourcen, Versionen und Runner-Zustände. Die Datei `config.json` enthält das Host-Token (Modus `0600`); wer sie liest, kann sich als dieser Host verbinden. Im Web lässt sich das Token jederzeit durch Entfernen des Hosts widerrufen.
- Im Container des Agents liegt eine **Kopie** des Claude- und Codex-Logins (im beschreibbaren Container-Dateisystem, mit dem Entfernen des Containers weg). Die Mounts selbst sind read-only. **Restrisiko:** Ein Agent im Container kann diese beiden CLI-Logins lesen und nutzen (die CLIs brauchen sie zum Arbeiten), und sein Netz ist nicht eingeschränkt; Mitglieder oder eine Prompt-Injection (Webseite, Issue, Repository) können sie also nach aussen schicken. Git-, SSH- und GitHub-Zugangsdaten sind dagegen **nicht** im Container des Agents (siehe «Was der Runner bekommt»). Runner anderer Benutzer (Policy `alle im Projekt`, später) laufen mit **Ihren** Zugangsdaten: vorher die Nutzungsbedingungen von Anthropic und OpenAI prüfen.
- Aktualisierte OAuth-Tokens der CLI schreibt der Container nicht auf den Host zurück. Läuft das Token ab, hilft ein erneutes `claude /login` auf dem Host und ein neuer Runner.
- **Repositories hinzufügen:** Nur Owner und Admins (`POST/DELETE …/repositories`), weil der Host jede eingetragene URL mit den Zugangsdaten des Host-Besitzers klont. Die URLs werden vor dem Start mit derselben Regel wie im Server geprüft.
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
| `test` | Vitest: Docker-Adapter, Runner-Verwaltung (Fake-Docker), WebSocket-Client gegen einen Fake-Server (Reconnect, Backoff, Watchdog, Puffer), Job-Ausführung gegen einen Fake-Container-Exec (Worktrees, Argumente, Modi, Commit/Push/PR, Abbruch, Zeit- und Rundenlimit, CLI-Auswahl), Argumente je Modus und CLI (`permissions-argv.test.ts`), Codex-JSONL (`codex-stream.test.ts`), Capability-Erkennung, Agent-Relay mit echten Unix-Sockets, Stream-JSON, Batching, CLI und Konfiguration |

## Aufbau

```
src/
├── index.ts           Einstieg (Shebang, Signale)
├── cli.ts             Argumente mit node:util parseArgs
├── commands.ts        join, run, status
├── client.ts          WebSocket-Client: hello, Heartbeat, Reconnect mit Backoff
├── runner-manager.ts  Runner-Container starten, überwachen, stoppen, Limit; Mirror anlegen, Volumes aufräumen
├── egress.ts          Netzwerk-Allowlist: blockierte Hosts aus dem Proxy-Log lesen, Hinweis am Jobende
├── git-sidecar.ts     Git-Sidecar (`docker run --rm`, `orca-git`): Mirror, Push, gh
├── mounts.ts          CLI-Login-Staging (Agent) und Zugangsdaten-Mounts (nur Sidecar)
├── git-identity.ts    Commit-Identität aus der Git-Konfiguration des Hosts
├── passwd.ts          ergänzte /etc/passwd für fremde uids
├── docker.ts          DockerAdapter (Schnittstelle) und CliDocker
├── capabilities.ts    claude/codex erkennen, eigene Capabilities
├── job-executor.ts    JobExecutor (Schnittstelle) und JobExecutorStub (Platzhalter für Tests)
├── docker-job-executor.ts  Jobs im Container: Worktrees, CLI, Commit, Push, PR, Aufräumen
├── cli-adapter.ts     CliAdapter (Schnittstelle), Claude- und Codex-Adapter, Auswahl nach Capability
├── container-exec.ts  Befehle im Container (docker exec ohne Shell)
├── job-plan.ts        Pfade, Prompt, Claude-Argumente und Modusflags, MCP-Konfiguration, Commit- und Vergleichslinks (rein)
├── codex-plan.ts      Codex-Argumente, Sandbox- und Freigabeflags je Modus, MCP-Überschreibungen (rein)
├── agent-relay.ts     Socket je Job: Werkzeugaufrufe an den Server weiterleiten, Wiederholung nach Reconnect
├── stream-json.ts     Zod-Schemas für die Stream-Ausgabe von Claude, Zeilenzerlegung, Nutzungslimit
├── codex-stream.ts    Zod-Schemas für die JSONL-Ausgabe von `codex exec --json`
├── output-batcher.ts  jobOutput bündeln (Intervall, 16 KB, seq)
├── outbox.ts          Puffer für Job-Nachrichten während einer Unterbrechung
├── job-config.ts      Vorgaben für Ausgabe, Wartezeiten und Puffer
├── config.ts          Konfigurationsdatei pro Server-URL
└── enroll.ts, link.ts, exec.ts, errors.ts, version.ts
```
