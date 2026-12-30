# Runner image: the agents (Claude Code CLI) run here with the project's cloned repositories.
# Build (the build context is the repository root because the hello-orca MCP server is built from the workspace):
#   docker build -f images/runner/Dockerfile -t orca-runner .

# Build stage: build the hello-orca MCP server (apps/runner-mcp) and copy it with its production dependencies to
# /opt/orca/runner-mcp. Only these paths go into the stage; the rest of the repository stays out.
FROM node:22-bookworm-slim AS runner-mcp-build
RUN npm install -g pnpm@9.15.0 && npm cache clean --force
WORKDIR /build
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages/protocol packages/protocol
COPY apps/runner-mcp apps/runner-mcp
RUN pnpm install --frozen-lockfile --filter @orca/runner-mcp... \
    && pnpm --filter @orca/runner-mcp build \
    && pnpm --filter @orca/runner-mcp deploy --prod /opt/orca/runner-mcp

# Build stage: build the egress proxy (apps/egress-proxy, without runtime dependencies) and copy it to /opt/orca/egress-proxy.
FROM node:22-bookworm-slim AS egress-proxy-build
RUN npm install -g pnpm@9.15.0 && npm cache clean --force
WORKDIR /build
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY apps/egress-proxy apps/egress-proxy
RUN pnpm install --frozen-lockfile --filter @orca/egress-proxy... \
    && pnpm --filter @orca/egress-proxy build \
    && mkdir -p /opt/orca/egress-proxy \
    && cp -r apps/egress-proxy/dist apps/egress-proxy/package.json /opt/orca/egress-proxy/

# Build stage: the connector runtime (packages/connectors) runs knowledge connectors in their own container of this image
# (`docker run --entrypoint node … /opt/orca/connectors/dist/main.js`, see docs/knowledge.md). Production dependencies included.
FROM node:22-bookworm-slim AS connectors-build
RUN npm install -g pnpm@9.15.0 && npm cache clean --force
WORKDIR /build
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages/protocol packages/protocol
COPY packages/connectors packages/connectors
RUN pnpm install --frozen-lockfile --filter @orca/connectors... \
    && pnpm --filter @orca/connectors build \
    && pnpm --filter @orca/connectors deploy --prod /opt/orca/connectors

FROM node:22-bookworm-slim

# Version of the Claude Code CLI; override with --build-arg CLAUDE_CODE_VERSION=<x.y.z> if needed.
ARG CLAUDE_CODE_VERSION=2.1.337
# Version of the Codex CLI (@openai/codex); override with --build-arg CODEX_VERSION=<x.y.z> if needed.
ARG CODEX_VERSION=0.174.0
# Version of Playwright MCP (@playwright/mcp) for the built-in browser; it brings its own Playwright version.
ARG PLAYWRIGHT_MCP_VERSION=0.0.86
# Version of sharp (image tool for agents, see below).
ARG SHARP_VERSION=0.34.5

# GitHub CLI (gh) from the official GitHub apt repository, signed with its key. The version follows the
# current package of that repository; for a fixed version write `gh=<version>` in apt-get install.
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

# Built-in browser: Playwright MCP and only the Chromium Headless Shell (without full Chromium, smaller) with its
# system libraries (`--with-deps`). The browsers live under /opt/orca/browsers, readable for every uid. The Headless Shell
# gets a fixed link so that the host knows its path independently of the Playwright revision and architecture.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/orca/browsers
RUN npm install -g "@playwright/mcp@${PLAYWRIGHT_MCP_VERSION}" \
    && playwright-mcp install-browser --with-deps --only-shell --no-progress chromium \
    && shell="$(find /opt/orca/browsers -type f -name chrome-headless-shell | head -n 1)" \
    && test -n "$shell" \
    && ln -s "$shell" /usr/local/bin/orca-headless-shell \
    && chmod -R a+rX /opt/orca/browsers \
    && rm -rf /var/lib/apt/lists/* \
    && npm cache clean --force

# Image tool for agents (collages, resizing screenshots): `sharp` (Node, prebuilt libvips), global, found via NODE_PATH.
ENV NODE_PATH=/usr/local/lib/node_modules
RUN npm install -g "sharp@${SHARP_VERSION}" \
    && npm cache clean --force

# Python 3 with Pillow and `cwebp` for asset scripts of projects (Debian packages, so they follow its security updates).
# Further packages go into a virtual environment per job; `--system-site-packages` keeps Pillow available there.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-pip python3-venv python3-pil webp \
    && rm -rf /var/lib/apt/lists/*

# Non-root user. The host additionally starts the container with its own uid:gid (docker run --user) so that the
# read-only mounted CLI logins are readable. That is why /project, /work, /orca/mirror (volumes or mount points; Docker
# takes over the permissions of these folders when creating a volume) and the home directory are writable for arbitrary uids.
# /etc/passwd, in contrast, stays root-owned and immutable (no `chmod 0666`: otherwise the agent could add a uid-0 user
# and become root via `su`). A uid without a passwd entry (ssh in the git sidecar requires one) gets its entry
# from the host: it creates a passwd file with this uid and mounts it read-only over /etc/passwd (apps/host/src/passwd.ts).
RUN usermod --login runner --home /home/runner --move-home node \
    && groupmod --new-name runner node \
    && mkdir -p /project /orca/mirror /work \
    && chmod 0777 /project /orca/mirror /work /home/runner

# Jobs do not run through the entrypoint but via `docker exec` (orca-host): worktrees live under /work.
# Claude (`claude -p`) and Codex (`codex exec`) are installed; the host picks the CLI per agent via its capability.

# hello-orca MCP server for Claude and Codex (start: node /opt/orca/runner-mcp/dist/index.js, see apps/host job-plan).
COPY --from=runner-mcp-build /opt/orca/runner-mcp /opt/orca/runner-mcp

# Egress proxy for runners with a network allowlist: same image, different start (`docker run --entrypoint node … /opt/orca/egress-proxy/dist/index.js`), see the README.
COPY --from=egress-proxy-build /opt/orca/egress-proxy /opt/orca/egress-proxy

# Connector runtime for the knowledge base (same image, different entrypoint), see docs/knowledge.md.
COPY --from=connectors-build /opt/orca/connectors /opt/orca/connectors

COPY images/runner/entrypoint.sh /usr/local/bin/orca-runner-entrypoint
# Git sidecar: same image, different entrypoint (`docker run --entrypoint /usr/local/bin/orca-git`), see the README.
COPY images/runner/orca-git.sh /usr/local/bin/orca-git
RUN chmod 0755 /usr/local/bin/orca-runner-entrypoint /usr/local/bin/orca-git \
    # No setuid/setgid programs (su, mount, passwd, …): the agent must not be able to escalate inside the container.
    && find / -xdev -perm /6000 -type f -exec chmod a-s {} +

USER runner
ENV HOME=/home/runner
WORKDIR /project

# The host sets its own healthcheck; this one is the default for a manual `docker run`.
HEALTHCHECK --interval=5s --timeout=3s --retries=3 CMD test -f /tmp/orca-ready

ENTRYPOINT ["/usr/local/bin/orca-runner-entrypoint"]
