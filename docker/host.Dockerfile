# syntax=docker/dockerfile:1
# orca-host as a container, for Docker Desktop on Windows (and macOS).
#
# Why: the host talks to the MCP server in the runner over Unix sockets that it creates in a bind-mounted folder.
# On Windows Node cannot create Unix sockets (EACCES), and they do not work over Docker Desktop's file sharing
# either. If orca-host itself runs as a Linux container in the Docker VM, host and runner share the same file system.
#
# Build (the build context is the repository root; build the runner image first because it is the base):
#   docker build -f images/runner/Dockerfile -t orca-runner .
#   docker build -f docker/host.Dockerfile -t orca-host .
# In the release `_server.yml` builds the image with --build-arg RUNNER_IMAGE=ghcr.io/<owner>/orca-runner:<version> and attaches
# both images as the file `orca-host-images-<version>.tar.gz` to the release (`docker load -i …`).
# Start: see apps/host/README.md, the section on Windows and macOS (Docker Desktop).

ARG RUNNER_IMAGE=orca-runner

# ---- Build ----
FROM node:22-bookworm-slim AS build
RUN npm install -g pnpm@9.15.0 && npm cache clean --force
WORKDIR /build
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json tsconfig.base.json ./
COPY packages/protocol packages/protocol
COPY apps/host apps/host
RUN pnpm install --frozen-lockfile --filter @orca/host... \
    && pnpm --filter @orca/host build \
    && pnpm --filter @orca/host deploy --prod /opt/orca/host

# ---- Docker-CLI ----
FROM docker:27-cli AS docker-cli

# ---- Runtime ----
# The base is the runner image: it brings Node, git and the Claude and Codex CLIs, which `orca-host join` detects as
# capabilities (the same versions that later run in the runner).
FROM ${RUNNER_IMAGE}
USER root
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=build /opt/orca/host /opt/orca/host
RUN printf '#!/bin/sh\nexec node /opt/orca/host/dist/index.js "$@"\n' > /usr/local/bin/orca-host \
    && chmod 0755 /usr/local/bin/orca-host
# Configuration (host token) and job sockets. The path must be the same in the Docker VM because orca-host passes it to the
# runners as a bind mount; it has to stay short (Unix socket paths at most 100 characters).
ENV ORCA_HOST_CONFIG_DIR=/var/lib/orca-host
WORKDIR /
HEALTHCHECK NONE
ENTRYPOINT ["orca-host"]
CMD ["run"]
