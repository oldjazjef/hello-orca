# Runner-Image

Container-Image, in dem die Agenten laufen. Basis ist `node:22-bookworm-slim` mit `git`, `git-lfs`, `openssh-client` und der **GitHub-CLI** `gh` sowie die beiden Agenten-CLIs: die **Claude Code CLI** (`@anthropic-ai/claude-code`, Version per `--build-arg CLAUDE_CODE_VERSION=…`, Standard `2.1.337`) und die **Codex CLI** (`@openai/codex`, Version per `--build-arg CODEX_VERSION=…`, Standard `0.174.0`). Beide Versionen sind fest gepinnt. Eingebaut ist ausserdem der hello-orca-MCP-Server `apps/runner-mcp` (Werkzeuge `post_message`, `ask_human`, `read_messages`), den Claude und Codex gleichermassen nutzen.

**Eingebauter Browser:** [Playwright MCP](https://github.com/microsoft/playwright-mcp) (`@playwright/mcp`, Version per `--build-arg PLAYWRIGHT_MCP_VERSION=…`, Standard `0.0.86`, global als `playwright-mcp`) und dazu nur die **Chromium Headless Shell** samt Systembibliotheken (`playwright-mcp install-browser --with-deps --only-shell chromium`), kein voller Chromium. Die Browser liegen unter `/opt/orca/browsers` (`PLAYWRIGHT_BROWSERS_PATH`); `/usr/local/bin/orca-headless-shell` zeigt fest auf die Headless Shell, damit der Host ihren Pfad ohne Playwright-Revision und Architektur kennt. Der Host startet je Job einen eigenen Browser (siehe [apps/host](../../apps/host/README.md)). Das Image wird dadurch etwa 300 MB grösser (Schätzung, nicht gemessen). Der Download kommt von `cdn.playwright.dev`.

**`gh`** kommt aus dem offiziellen GitHub-apt-Repository (`cli.github.com/packages`, signiert mit dessen Schlüssel). Es installiert die jeweils aktuelle Version dieses Repositories; eine feste Version wäre `apt-get install gh=<version>` (Paketversion mit Debian-Suffix, z. B. `2.x.y-1`). Die Claude-CLI ist dagegen fest auf `2.1.337` gepinnt. `gh` ist nur für Pull Requests da: `gh pr create` läuft, wenn der Host `~/.config/gh` gemountet hat und das Remote auf GitHub liegt (siehe [apps/host](../../apps/host/README.md)).

```bash
docker build -f images/runner/Dockerfile -t orca-runner .
```

Der Build-Kontext ist das Repository-Wurzelverzeichnis, weil der MCP-Server aus dem pnpm-Workspace stammt. `.dockerignore` lässt davon nur `images/runner` und die Pakete durch, die die Build-Stufe braucht. Die erste Stufe `runner-mcp-build` installiert pnpm (`npm install -g pnpm@9.15.0`), baut `@orca/runner-mcp` mit `@orca/protocol` und kopiert ihn mit `pnpm deploy --prod` nach `/opt/orca/runner-mcp`. Die Laufzeitstufe übernimmt diesen Ordner; der Server startet als `node /opt/orca/runner-mcp/dist/index.js`, der Host setzt dafür den Socket über `ORCA_MCP_SOCKET`.

Den Container startet nicht man selbst, sondern `orca-host` (siehe [apps/host](../../apps/host/README.md)), als `orca-runner-<runnerId>`.

## Entrypoint

`entrypoint.sh` ist bewusst ein kleines POSIX-`sh`-Skript (kein eigener TypeScript-Build für drei Schritte). Es braucht nur `node` für das Parsen von JSON:

1. Kopiert die read-only unter `/orca/host-login` gemounteten Logins des Hosts (Claude, Codex, Git-Konfiguration, SSH-Schlüssel, `.git-credentials`, GitHub-CLI) in ein beschreibbares `$HOME` und setzt die Rechte (`~/.ssh` 700, Schlüssel 600, `~/.config/gh` 700 mit Dateien 600). Von `~/.claude` werden nur Zugangsdaten und Einstellungen übernommen, nicht der Verlauf. Von `~/.codex` werden nur `auth.json` und `config.toml` (Modus 600) übernommen, nicht Sitzungen oder Logs. Vor jedem Job übernimmt `orca-host` die Logins erneut (neuere Dateien aus dem Mount bzw. den hello-orca-Login), siehe `apps/host/README.md`.
2. Liest `ORCA_REPOSITORIES` (JSON-Liste aus `{alias, url, defaultBranch}`), prüft jeden Eintrag (Alias `^[a-z0-9][a-z0-9-]{0,62}$`, URL und Branch nicht mit `-` beginnend) und klont nach `/project/<alias>`. Schlägt ein Klon fehl, endet der Container mit Fehlercode, und der Host meldet `failed` samt Log-Auszug.
3. Legt `/tmp/orca-ready` an (Healthcheck: der Host meldet erst dann `running`) und wartet (`sleep infinity`).

Codex registriert den hello-orca-MCP-Server nicht über eine Datei im Image, sondern per `-c`-Überschreibung beim Start (siehe apps/host). `CODEX_HOME` bleibt der Standard `~/.codex`.

Jobs laufen nicht über den Entrypoint: Der Host startet sie per `docker exec` (Benutzer des Containers, Argumentlisten ohne Shell). Dafür legt das Image `/work` an (beschreibbar für beliebige uids). Dort liegen die Worktrees der Jobs (`/work/job-<n>/<alias>`); die Klone unter `/project/<alias>` bleiben bestehen und liefern die Git-Historie.

Der Container läuft als Benutzer `runner`; der Host startet ihn zusätzlich mit seiner `uid:gid`, damit gemountete Dateien lesbar sind. Darum sind `/project`, `/work` und `$HOME` für beliebige uids beschreibbar und `/etc/passwd` ergänzbar (ssh verlangt einen passwd-Eintrag). Das gilt nur innerhalb des Containers.

## Prüfung

- Das Dockerfile ist für `docker build -f images/runner/Dockerfile -t orca-runner .` gedacht; die apt-Quellen brauchen Netzzugang zu `deb.debian.org` und `cli.github.com`, npm braucht `registry.npmjs.org`.
- Die Startbefehle der CLI wurden gegen `@anthropic-ai/claude-code@2.1.337` geprüft: `--max-turns`, `--permission-mode acceptEdits|dontAsk`, `--tools Read,Glob,Grep`, `--dangerously-skip-permissions` und `--output-format stream-json --verbose` werden akzeptiert (ein Lauf ohne Anmeldung zeigt im `init`-Ereignis die Werkzeugliste und den Modus).
- Die Codex-Flags wurden gegen `@openai/codex@0.174.0` (`codex exec --help`) geprüft: `--json`, `--cd`, `--sandbox read-only|workspace-write`, `--add-dir`, `--dangerously-bypass-approvals-and-sandbox`, `-c` für `approval_policy` und `mcp_servers.orca.*`. Ein Lauf ohne Anmeldung hat die Argumente akzeptiert.
- **Browser-Prüfung in CI:** `.github/workflows/runner-image-check.yml` baut das Image bei Änderungen daran und startet im Container `playwright-mcp` mit denselben Argumenten wie der Host; die Prüfung verlangt ein Bild als Antwort auf `browser_take_screenshot`.
- **Geprüft (Docker Desktop 29.9, Windows):** `docker build` des Images inklusive apt-Schritt für `gh`.
- **Codex-Sandbox:** Sie (`workspace-write`, `read-only`) braucht im Container Benutzer-Namensräume (bubblewrap). Das Standard-seccomp-Profil von Docker verbietet das (`bwrap: No permissions to create a new namespace`), jeder Befehl in einem Codex-Job scheitert dann. Mit `seccomp=unconfined` läuft sie; dafür hat `orca-host join` die Option `--security-opt` (siehe [apps/host](../../apps/host/README.md)).
