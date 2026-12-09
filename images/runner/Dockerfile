# Runner-Image: Hier laufen die Agenten (Claude Code CLI) mit den geklonten Repositories des Projekts.
# Bauen (Build-Kontext ist das Repository-Wurzelverzeichnis, weil der hello-orca-MCP-Server aus dem Workspace gebaut wird):
#   docker build -f images/runner/Dockerfile -t orca-runner .

# Build-Stufe: den hello-orca-MCP-Server (apps/runner-mcp) bauen und mit seinen Produktionsabhängigkeiten nach
# /opt/orca/runner-mcp kopieren. Nur diese Pfade gehen in die Stufe; der Rest des Repositories bleibt draussen.
FROM node:22-bookworm-slim AS runner-mcp-build
RUN npm install -g pnpm@9.15.0 && npm cache clean --force
WORKDIR /build
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages/protocol packages/protocol
COPY apps/runner-mcp apps/runner-mcp
RUN pnpm install --frozen-lockfile --filter @orca/runner-mcp... \
    && pnpm --filter @orca/runner-mcp build \
    && pnpm --filter @orca/runner-mcp deploy --prod /opt/orca/runner-mcp

# Build-Stufe: den Egress-Proxy (apps/egress-proxy, ohne Laufzeitabhängigkeiten) bauen und nach /opt/orca/egress-proxy kopieren.
FROM node:22-bookworm-slim AS egress-proxy-build
RUN npm install -g pnpm@9.15.0 && npm cache clean --force
WORKDIR /build
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY apps/egress-proxy apps/egress-proxy
RUN pnpm install --frozen-lockfile --filter @orca/egress-proxy... \
    && pnpm --filter @orca/egress-proxy build \
    && mkdir -p /opt/orca/egress-proxy \
    && cp -r apps/egress-proxy/dist apps/egress-proxy/package.json /opt/orca/egress-proxy/

FROM node:22-bookworm-slim

# Version der Claude Code CLI; bei Bedarf mit --build-arg CLAUDE_CODE_VERSION=<x.y.z> überschreiben.
ARG CLAUDE_CODE_VERSION=2.1.337
# Version der Codex CLI (@openai/codex); bei Bedarf mit --build-arg CODEX_VERSION=<x.y.z> überschreiben.
ARG CODEX_VERSION=0.174.0
# Version von Playwright MCP (@playwright/mcp) für den eingebauten Browser; bringt seine eigene Playwright-Version mit.
ARG PLAYWRIGHT_MCP_VERSION=0.0.86

# GitHub CLI (gh) aus dem offiziellen GitHub-apt-Repository, signiert mit dessen Schlüssel. Die Version folgt dem
# jeweils aktuellen Paket dieses Repositories; für eine feste Version `gh=<version>` in apt-get install schreiben.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git git-lfs openssh-client ca-certificates wget \
    && mkdir -p -m 755 /etc/apt/keyrings \
    && wget -nv -O /etc/apt/keyrings/githubcli-archive-keyring.gpg https://cli.github.com/packages/githubcli-archive-keyring.gpg \
    && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends gh \
    && rm -rf /var/lib/apt/lists/* \
    && npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" "@openai/codex@${CODEX_VERSION}" \
    && npm cache clean --force

# Eingebauter Browser: Playwright MCP und dazu nur die Chromium Headless Shell (ohne vollen Chromium, kleiner) samt ihren
# Systembibliotheken (`--with-deps`). Die Browser liegen unter /opt/orca/browsers, lesbar für jede uid. Die Headless Shell
# bekommt eine feste Verknüpfung, damit der Host ihren Pfad unabhängig von Playwright-Revision und Architektur kennt.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/orca/browsers
RUN npm install -g "@playwright/mcp@${PLAYWRIGHT_MCP_VERSION}" \
    && playwright-mcp install-browser --with-deps --only-shell --no-progress chromium \
    && shell="$(find /opt/orca/browsers -type f -name chrome-headless-shell | head -n 1)" \
    && test -n "$shell" \
    && ln -s "$shell" /usr/local/bin/orca-headless-shell \
    && chmod -R a+rX /opt/orca/browsers \
    && rm -rf /var/lib/apt/lists/* \
    && npm cache clean --force

# Nicht-root-Benutzer. Der Host startet den Container zusätzlich mit seiner eigenen uid:gid (docker run --user), damit die
# read-only gemounteten CLI-Logins lesbar sind. Deshalb sind /project, /work, /orca/mirror (Volumes bzw. Mount-Punkte; Docker
# übernimmt beim Anlegen eines Volumes die Rechte dieser Ordner) und das Home-Verzeichnis für beliebige uids beschreibbar.
# /etc/passwd bleibt dagegen root-eigen und unveränderbar (kein `chmod 0666`: Sonst könnte der Agent einen uid-0-Benutzer
# eintragen und per `su` root werden). Eine uid ohne passwd-Eintrag (ssh im Git-Sidecar verlangt einen) bekommt ihren Eintrag
# vom Host: Er legt eine passwd-Datei mit dieser uid an und mountet sie read-only über /etc/passwd (apps/host/src/passwd.ts).
RUN usermod --login runner --home /home/runner --move-home node \
    && groupmod --new-name runner node \
    && mkdir -p /project /orca/mirror /work \
    && chmod 0777 /project /orca/mirror /work /home/runner

# Jobs laufen nicht über den Entrypoint, sondern per `docker exec` (orca-host): Worktrees liegen unter /work.
# Claude (`claude -p`) und Codex (`codex exec`) sind installiert; der Host wählt je Agent die CLI über seine Capability.

# hello-orca-MCP-Server für Claude und Codex (Start: node /opt/orca/runner-mcp/dist/index.js, siehe apps/host job-plan).
COPY --from=runner-mcp-build /opt/orca/runner-mcp /opt/orca/runner-mcp

# Egress-Proxy für Runner mit Netzwerk-Allowlist: gleiches Image, anderer Start (`docker run --entrypoint node … /opt/orca/egress-proxy/dist/index.js`), siehe README.
COPY --from=egress-proxy-build /opt/orca/egress-proxy /opt/orca/egress-proxy

COPY images/runner/entrypoint.sh /usr/local/bin/orca-runner-entrypoint
# Git-Sidecar: gleiches Image, anderer Entrypoint (`docker run --entrypoint /usr/local/bin/orca-git`), siehe README.
COPY images/runner/orca-git.sh /usr/local/bin/orca-git
RUN chmod 0755 /usr/local/bin/orca-runner-entrypoint /usr/local/bin/orca-git \
    # Keine setuid/setgid-Programme (su, mount, passwd, …): Der Agent soll sich im Container nicht erhöhen können.
    && find / -xdev -perm /6000 -type f -exec chmod a-s {} +

USER runner
ENV HOME=/home/runner
WORKDIR /project

# Der Host setzt einen eigenen Healthcheck; dieser ist die Vorgabe für manuelles `docker run`.
HEALTHCHECK --interval=5s --timeout=3s --retries=3 CMD test -f /tmp/orca-ready

ENTRYPOINT ["/usr/local/bin/orca-runner-entrypoint"]
