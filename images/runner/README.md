# Runner-Image

Container-Image, in dem die Agenten laufen. Basis ist `node:22-bookworm-slim` mit `git`, `git-lfs` und `openssh-client` sowie der **Claude Code CLI** (`@anthropic-ai/claude-code`, Version per `--build-arg CLAUDE_CODE_VERSION=…`, Standard `2.1.337`). Codex und der Orca-MCP-Server sind noch offen (TODOs im Dockerfile).

```bash
docker build -t orca-runner images/runner
```

Den Container startet nicht man selbst, sondern `orca-host` (siehe [apps/host](../../apps/host/README.md)), als `orca-runner-<runnerId>`.

## Entrypoint

`entrypoint.sh` ist bewusst ein kleines POSIX-`sh`-Skript (kein eigener TypeScript-Build für drei Schritte). Es braucht nur `node` für das Parsen von JSON:

1. Kopiert die read-only unter `/orca/host-login` gemounteten Logins des Hosts (Claude, Git-Konfiguration, SSH-Schlüssel, `.git-credentials`) in ein beschreibbares `$HOME` und setzt die Rechte (`~/.ssh` 700, Schlüssel 600). Von `~/.claude` werden nur Zugangsdaten und Einstellungen übernommen, nicht der Verlauf.
2. Liest `ORCA_REPOSITORIES` (JSON-Liste aus `{alias, url, defaultBranch}`), prüft jeden Eintrag (Alias `^[a-z0-9][a-z0-9-]{0,62}$`, URL und Branch nicht mit `-` beginnend) und klont nach `/project/<alias>`. Schlägt ein Klon fehl, endet der Container mit Fehlercode, und der Host meldet `failed` samt Log-Auszug.
3. Legt `/tmp/orca-ready` an (Healthcheck: der Host meldet erst dann `running`) und wartet (`sleep infinity`) auf Jobs.

Der Container läuft als Benutzer `runner`; der Host startet ihn zusätzlich mit seiner `uid:gid`, damit gemountete Dateien lesbar sind. Darum sind `/project` und `$HOME` für beliebige uids beschreibbar und `/etc/passwd` ergänzbar (ssh verlangt einen passwd-Eintrag). Das gilt nur innerhalb des Containers.
