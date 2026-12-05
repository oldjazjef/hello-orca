FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends git git-lfs ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# TODO: Claude Code CLI installieren
# TODO: Codex CLI installieren
# TODO: Orca MCP-Server installieren

WORKDIR /project
