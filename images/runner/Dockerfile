# Runner-Image: Hier laufen die Agenten (Claude Code CLI) mit den geklonten Repositories des Projekts.
# Bauen (Build-Kontext ist dieser Ordner):  docker build -t orca-runner images/runner
FROM node:22-bookworm-slim

# Version der Claude Code CLI; bei Bedarf mit --build-arg CLAUDE_CODE_VERSION=<x.y.z> überschreiben.
ARG CLAUDE_CODE_VERSION=2.1.337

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
    && npm install -g "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}" \
    && npm cache clean --force

# Nicht-root-Benutzer. Der Host startet den Container zusätzlich mit seiner eigenen uid:gid (docker run --user), damit die
# read-only gemounteten Logins lesbar sind. Deshalb sind /project und das Home-Verzeichnis für beliebige uids beschreibbar
# und /etc/passwd darf der Entrypoint um einen Eintrag für diese uid ergänzen (ssh verlangt einen passwd-Eintrag).
RUN usermod --login runner --home /home/runner --move-home node \
    && groupmod --new-name runner node \
    && mkdir -p /project /orca /work \
    && chmod 0777 /project /work /home/runner \
    && chmod 0666 /etc/passwd

# Jobs laufen nicht über den Entrypoint, sondern per `docker exec` (orca-host): Worktrees liegen unter /work.
# TODO: Codex CLI installieren
# TODO: Orca MCP-Server installieren

COPY entrypoint.sh /usr/local/bin/orca-runner-entrypoint
RUN chmod 0755 /usr/local/bin/orca-runner-entrypoint

USER runner
ENV HOME=/home/runner
WORKDIR /project

# Der Host setzt einen eigenen Healthcheck; dieser ist die Vorgabe für manuelles `docker run`.
HEALTHCHECK --interval=5s --timeout=3s --retries=3 CMD test -f /tmp/orca-ready

ENTRYPOINT ["/usr/local/bin/orca-runner-entrypoint"]
