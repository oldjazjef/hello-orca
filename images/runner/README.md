# Runner-Image

Container-Image, in dem die Agenten laufen. Basis ist `node:22-bookworm-slim` mit `git`, `git-lfs`, `openssh-client` und der **GitHub-CLI** `gh` sowie die beiden Agenten-CLIs: die **Claude Code CLI** (`@anthropic-ai/claude-code`, Version per `--build-arg CLAUDE_CODE_VERSION=…`, Standard `2.1.337`) und die **Codex CLI** (`@openai/codex`, Version per `--build-arg CODEX_VERSION=…`, Standard `0.174.0`). Beide Versionen sind fest gepinnt. Eingebaut ist ausserdem der hello-orca-MCP-Server `apps/runner-mcp` (Werkzeuge `post_message`, `ask_human`, `read_messages`), den Claude und Codex gleichermassen nutzen.

**Eingebauter Browser:** [Playwright MCP](https://github.com/microsoft/playwright-mcp) (`@playwright/mcp`, Version per `--build-arg PLAYWRIGHT_MCP_VERSION=…`, Standard `0.0.86`, global als `playwright-mcp`) und dazu nur die **Chromium Headless Shell** samt Systembibliotheken (`playwright-mcp install-browser --with-deps --only-shell chromium`), kein voller Chromium. Die Browser liegen unter `/opt/orca/browsers` (`PLAYWRIGHT_BROWSERS_PATH`); `/usr/local/bin/orca-headless-shell` zeigt fest auf die Headless Shell, damit der Host ihren Pfad ohne Playwright-Revision und Architektur kennt. Der Host startet je Job einen eigenen Browser (siehe [apps/host](../../apps/host/README.md)). Das Image wird dadurch etwa 300 MB grösser (Schätzung, nicht gemessen). Der Download kommt von `cdn.playwright.dev`.

**`gh`** kommt aus dem offiziellen GitHub-apt-Repository (`cli.github.com/packages`, signiert mit dessen Schlüssel). Es installiert die jeweils aktuelle Version dieses Repositories; eine feste Version wäre `apt-get install gh=<version>` (Paketversion mit Debian-Suffix, z. B. `2.x.y-1`). Die Claude-CLI ist dagegen fest auf `2.1.337` gepinnt. `gh` ist nur für Pull Requests da und läuft ausschliesslich im Git-Sidecar (siehe unten), nie im Container des Agents.

```bash
docker build -f images/runner/Dockerfile -t orca-runner .
```

Der Build-Kontext ist das Repository-Wurzelverzeichnis, weil der MCP-Server aus dem pnpm-Workspace stammt. `.dockerignore` lässt davon nur `images/runner` und die Pakete durch, die die Build-Stufe braucht. Die erste Stufe `runner-mcp-build` installiert pnpm (`npm install -g pnpm@9.15.0`), baut `@orca/runner-mcp` mit `@orca/protocol` und kopiert ihn mit `pnpm deploy --prod` nach `/opt/orca/runner-mcp`. Die Laufzeitstufe übernimmt diesen Ordner; der Server startet als `node /opt/orca/runner-mcp/dist/index.js`, der Host setzt dafür den Socket über `ORCA_MCP_SOCKET`.

Den Container startet nicht man selbst, sondern `orca-host` (siehe [apps/host](../../apps/host/README.md)), als `orca-runner-<runnerId>`.

## Egress-Proxy

Dasselbe Image enthält unter `/opt/orca/egress-proxy` den Egress-Proxy (Quelltext `apps/egress-proxy`, ohne Laufzeitabhängigkeiten, in der Build-Stufe `egress-proxy-build` gebaut). Der Host startet ihn bei Runnern mit Netzwerk-Allowlist als eigenen Container: `docker run --entrypoint node … orca-runner /opt/orca/egress-proxy/dist/index.js`, mit der Allowlist als JSON in `ORCA_EGRESS_ALLOW` (Port 3128, `ORCA_EGRESS_PORT`). Regeln und Aufbau: [apps/host](../../apps/host/README.md), Abschnitt «Netzwerk-Allowlist». Die CI (`runner-image-check.yml`) prüft, dass der Proxy im gebauten Image startet und nicht erlaubte Hosts sowie IP-Adressen mit 403 abweist.

## Zwei Container, zwei Rollen

Dasselbe Image dient für zwei Aufgaben. Der Host startet beide; die Git-, SSH- und GitHub-Zugangsdaten des Host-Besitzers gibt es nur in der zweiten.

| | Runner (Container des Agents) | Git-Sidecar |
|---|---|---|
| Start | `docker run --detach … orca-runner-<runnerId>`, läuft, solange der Runner lebt | `docker run --rm --entrypoint /usr/local/bin/orca-git …`, pro Befehl kurzlebig |
| Entrypoint | `orca-runner-entrypoint` | `orca-git` |
| Darin läuft | Claude/Codex mit voller Shell; Netz nur über den Egress-Proxy (Allowlist) | nur `git` und `gh` mit festen, vom Host gebauten Argumenten |
| CLI-Logins (Claude, Codex) | ja, nur die erlaubten Dateien | nein |
| `~/.ssh`, `~/.git-credentials`, gh-Login | **nein** | ja, read-only gemountet und flüchtig nach `$HOME` kopiert |
| Mirror `/orca/mirror` | read-only | schreibend |
| `/project`, `/work` | schreibend (Volumes) | read-only (dieselben Volumes) |
| PID-Namensraum, Dateisystem | eigene | eigene (nichts geteilt, nur die drei Volumes) |

Je Runner gibt es drei Docker-Volumes: `orca-mirror-<runnerId>`, `orca-project-<runnerId>` (`/project`) und `orca-work-<runnerId>` (`/work`). Sie werden mit dem Runner entfernt.

## Entrypoint des Runners

`entrypoint.sh` ist bewusst ein kleines POSIX-`sh`-Skript (kein eigener TypeScript-Build für drei Schritte). Es braucht nur `node` für das Parsen von JSON:

1. Kopiert die read-only unter `/orca/host-login` gemounteten **CLI-Logins** des Hosts (nur Claude und Codex) in ein beschreibbares `$HOME`. Von `~/.claude` sind dort nur `.credentials.json`, `settings.json`, `settings.local.json`, `CLAUDE.md`, `commands/` und `agents/` sichtbar (der Host kopiert sie in einen eigenen Staging-Ordner; `~/.claude/projects` mit den Sitzungsverläufen etc. fehlt), dazu `~/.claude.json`. Von `~/.codex` sind nur `auth.json` und `config.toml` sichtbar (Modus 600). Vor jedem Job übernimmt `orca-host` die Logins erneut (neuere Dateien aus dem Mount bzw. den hello-orca-Login), siehe `apps/host/README.md`. Git-Konfiguration, SSH-Schlüssel, `.git-credentials` und der gh-Login gehören nicht dazu.
2. Liest `ORCA_REPOSITORIES` (JSON-Liste aus `{alias, defaultBranch}`, ohne URL), prüft jeden Eintrag (Alias `^[a-z0-9][a-z0-9-]{0,62}$`, Branch nicht mit `-` beginnend) und klont nach `/project/<alias>` **vom Mirror** `/orca/mirror/<alias>.git` (lokaler Pfad, ohne Zugangsdaten; `origin` ist der Mirror). Den Mirror hat der Git-Sidecar vorher mit den Zugangsdaten des Hosts von der echten URL angelegt. Schlägt ein Klon fehl, endet der Container mit Fehlercode, und der Host meldet `failed` samt Log-Auszug.
3. Legt `/tmp/orca-ready` an (Healthcheck: der Host meldet erst dann `running`) und wartet (`sleep infinity`).

Die Commit-Identität kommt nicht aus einer `.gitconfig`, sondern aus den Umgebungsvariablen `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME` und `GIT_COMMITTER_EMAIL`, die der Host aus `git config --global user.name/user.email` liest (ohne Konfiguration: «hello-orca» / `noreply@hello-orca.invalid`). `git lfs install` läuft nicht mehr: LFS-Dateien erscheinen als Zeiger-Dateien (kein LFS-Server hinter dem lokalen Mirror).

Codex registriert den hello-orca-MCP-Server nicht über eine Datei im Image, sondern per `-c`-Überschreibung beim Start (siehe apps/host). `CODEX_HOME` bleibt der Standard `~/.codex`.

Jobs laufen nicht über den Entrypoint: Der Host startet sie per `docker exec` (Benutzer des Containers, Argumentlisten ohne Shell). Dafür legt das Image `/work` an (beschreibbar für beliebige uids). Dort liegen die Worktrees der Jobs (`/work/job-<n>/<alias>`); die Klone unter `/project/<alias>` bleiben bestehen und liefern die Git-Historie.

Der Container läuft als Benutzer `runner`; der Host startet ihn zusätzlich mit seiner `uid:gid`, damit gemountete Dateien lesbar sind. Darum sind `/project`, `/work`, `/orca/mirror` und `$HOME` für beliebige uids beschreibbar (nur innerhalb des Containers). `/etc/passwd` ist dagegen **nicht** beschreibbar (kein `chmod 0666` mehr: Sonst könnte der Agent einen uid-0-Benutzer eintragen und per `su` root werden). Kennt das Image die uid des Host-Benutzers nicht (alles ausser 1000), legt der Host eine um diese uid ergänzte Kopie von `/etc/passwd` in seinem Konfigurationsordner an und mountet sie read-only über `/etc/passwd`; `ssh` im Sidecar verlangt einen passwd-Eintrag.

## Härtung des Images

- Keine setuid-/setgid-Dateien: Der letzte Build-Schritt läuft `find / -xdev -perm /6000 -type f -exec chmod a-s {} +`. `su`, `mount` und Verwandte geben dem Agent keine Rechte.
- Der Host startet Runner **und** Sidecar immer mit `--security-opt no-new-privileges` (zusätzlich zu den konfigurierten `securityOpts`); der Sidecar ausserdem mit `--cap-drop ALL`.
- Ein Agent kann seine Rechte im Container also nicht erhöhen, und `/etc/passwd` ist unveränderbar.

## Git-Sidecar (`orca-git`)

`orca-git.sh` (im Image als `/usr/local/bin/orca-git`) kennt drei Befehle; alle Argumente liefert der Host (sie werden trotzdem geprüft: Alias, Branch, URL-Form, Jobnummer):

- `mirror-sync <alias> <url> <standard-branch>`: legt `/orca/mirror/<alias>.git` (bare) an und holt `refs/heads/*` und `refs/tags/*` von der echten URL (`git fetch <url> '+refs/heads/*:refs/heads/*'`, die URL steht nicht in der Konfiguration des Mirrors). Der Host ruft das beim Start des Runners und vor jedem Fetch eines Jobs auf.
- `push <jobnr> <alias> <url> <branch>`: holt `HEAD` des Worktrees `/work/job-<jobnr>/<alias>` in den **eigenen** Mirror (`refs/orca/push/job-<n>`, nur Dateiprotokoll, ohne Zugangsdaten und ohne Hooks) und pusht von dort an die ausdrückliche URL. Es läuft nie ein Git-Befehl mit Zugangsdaten in einem Repository, das der Agent verändern kann: Repo-lokale Konfiguration (`credential.<url>.helper`, `core.sshCommand`, `core.hooksPath`, `url.*.insteadOf`, `remote.*.pushurl`, Hooks) bleibt wirkungslos. Gehärtet mit `-c core.hooksPath=/dev/null -c core.fsmonitor=false -c protocol.allow=never -c protocol.https.allow=always -c protocol.ssh.allow=always -c push.gpgSign=false`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null`, `GIT_TERMINAL_PROMPT=0` und `GIT_SSH_COMMAND="ssh -o StrictHostKeyChecking=accept-new -o BatchMode=yes"`. Credential-Helper: zuerst zurückgesetzt, dann `store --file=<Kopie von ~/.git-credentials>` und, falls ein gh-Login da ist, `gh auth git-credential` für github.com (wie früher `gh auth setup-git`). Wird der Push abgewiesen (paralleler Job auf demselben Branch), aktualisiert der Host den Mirror, der Agent holt den Stand, führt ihn zusammen, und der Host pusht erneut.
- `gh auth status | pr list | pr view | pr create | pr merge …`: GitHub-CLI ohne Checkout; der Host übergibt `--repo <owner>/<name>` aus der Repository-URL (`https://github.com/o/r(.git)`, `git@github.com:o/r(.git)`, `ssh://git@github.com/o/r(.git)`) bzw. der Adresse des Pull Requests. Die gh-Konfiguration wird in ein flüchtiges `$HOME` kopiert; der in hello-orca angemeldete GitHub-Login kommt per Standardeingabe (`ORCA_GH_HOSTS_STDIN=1`).

Der Sidecar läuft mit der `uid:gid` des Hosts, `$HOME` ist `/home/runner`; die kopierten Schlüssel und Zugangsdaten werden beim Beenden gelöscht (der Container verschwindet ohnehin mit `--rm`).

## Restrisiko

- **Der Agent kann seinen eigenen Claude-/Codex-Login lesen.** Die CLIs brauchen ihn, um zu arbeiten (`~/.claude/.credentials.json`, `~/.claude.json`, `~/.codex/auth.json`, ein in hello-orca gespeichertes Claude-Token als `CLAUDE_CODE_OAUTH_TOKEN`). Wer einen Agent steuern kann (Mitglied oder Prompt-Injection über eine Webseite, ein Issue oder ein Repository), kann diesen Login auslesen und nutzen. Verkleinert: Er sieht nur die für die CLI nötigen Dateien, nicht deren Verläufe.
- **Das Netz des Agents ist standardmässig auf eine Allowlist beschränkt** (Plugin «Netzwerk», erzwungen: Der Runner hängt nur an einem internen Docker-Netzwerk und erreicht das Netz allein über den Egress-Proxy; siehe [apps/host](../../apps/host/README.md)). Restrisiko: Was der Agent lesen darf (Quellcode des Projekts, die genannten Logins, Projektvariablen), kann er an **erlaubte Hosts** schicken (Anthropic, OpenAI, Paketquellen, GitHub lesend und die Hosts, die das Projekt freigibt); der Tunnel wird nicht entschlüsselt (kein Schutz vor Domain Fronting über gemeinsame CDNs). Ist das Plugin «Netzwerk» ausgeschaltet, ist das Netz offen wie zuvor.
- Der Agent kann seinen Claude-/Codex-Login weiterhin lesen, ihn mit der Allowlist aber nur noch an erlaubte Hosts senden oder dort nutzen. Achtung: Hosts, auf denen jeder mit eigenem Konto schreiben kann (github.com, npm, PyPI), taugen mit fremden Zugangsdaten eines Angreifers trotzdem als Abfluss; wer das ausschliessen will, nimmt solche Hosts nicht in die Projektliste und deaktiviert den Bedarf an Paketquellen.
- Den Login ganz aus dem Container zu nehmen (Token-Injektion durch den Proxy) ist für Abo-Logins (Claude Pro/Max, ChatGPT) nicht sauber möglich: Die CLIs brauchen das OAuth-Token selbst und erneuern es; ein Proxy, der das übernimmt, müsste einen undokumentierten Ablauf nachbauen. Mit API-Schlüsseln wäre es möglich (`ANTHROPIC_BASE_URL` auf einen Proxy, der den Schlüssel einsetzt), ist aber noch nicht gebaut.
- Git-, SSH- und GitHub-Zugangsdaten sind dagegen im Container des Agents nicht vorhanden. Eine Prompt-Injection kann aber weiterhin Commits im Job-Branch schreiben, die der Host mit den Zugangsdaten **pusht**; der Branch (`orca/job-<n>` bzw. Plan-Branch) bleibt ein Branch im Repository, der erst per Pull Request in den Standard-Branch kommt. Der Push läuft über den Sidecar und nur an die Repository-URL des Projekts; wer Repository-URLs ändern darf, bestimmt, wohin die Zugangsdaten gehen (Owner und Admins).
- Submodule privater Repositories lassen sich im Agent nicht klonen (keine Zugangsdaten), und LFS-Objekte werden nicht geladen.

## Prüfung

- Das Dockerfile ist für `docker build -f images/runner/Dockerfile -t orca-runner .` gedacht; die apt-Quellen brauchen Netzzugang zu `deb.debian.org` und `cli.github.com`, npm braucht `registry.npmjs.org`.
- Die Startbefehle der CLI wurden gegen `@anthropic-ai/claude-code@2.1.337` geprüft: `--max-turns`, `--permission-mode acceptEdits|dontAsk`, `--tools Read,Glob,Grep`, `--dangerously-skip-permissions` und `--output-format stream-json --verbose` werden akzeptiert (ein Lauf ohne Anmeldung zeigt im `init`-Ereignis die Werkzeugliste und den Modus).
- Die Codex-Flags wurden gegen `@openai/codex@0.174.0` (`codex exec --help`) geprüft: `--json`, `--cd`, `--sandbox read-only|workspace-write`, `--add-dir`, `--dangerously-bypass-approvals-and-sandbox`, `-c` für `approval_policy` und `mcp_servers.orca.*`. Ein Lauf ohne Anmeldung hat die Argumente akzeptiert.
- **Browser-Prüfung in CI:** `.github/workflows/runner-image-check.yml` baut das Image bei Änderungen daran und startet im Container `playwright-mcp` mit denselben Argumenten wie der Host; die Prüfung verlangt ein Bild als Antwort auf `browser_take_screenshot`.
- **Geprüft (Docker Desktop 29.9, Windows):** `docker build` des Images inklusive apt-Schritt für `gh` (vor der Trennung in Runner und Sidecar).
- **Ende-zu-Ende-Prüfung der Trennung** (Mirror, Klon, Commit, Push über https mit `store`-Helper und über ssh mit Schlüssel, Push-Retry, gh im Sidecar, fehlende Zugangsdaten im Agent, schreibgeschütztes `/etc/passwd`, keine setuid-Dateien): siehe Abschnitt «Sicherheit und Grenzen» in [apps/host](../../apps/host/README.md).
- **Codex-Sandbox:** Sie (`workspace-write`, `read-only`) braucht im Container Benutzer-Namensräume (bubblewrap). Das Standard-seccomp-Profil von Docker verbietet das (`bwrap: No permissions to create a new namespace`), jeder Befehl in einem Codex-Job scheitert dann. Mit `seccomp=unconfined` läuft sie; dafür hat `orca-host join` die Option `--security-opt` (siehe [apps/host](../../apps/host/README.md)).
