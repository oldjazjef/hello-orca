# syntax=docker/dockerfile:1
# orca-host als Container, für Docker Desktop unter Windows (und macOS).
#
# Warum: Der Host spricht mit dem MCP-Server im Runner über Unix-Sockets, die er in einem bind-gemounteten Ordner anlegt.
# Unter Windows kann Node keine Unix-Sockets anlegen (EACCES), und über die Dateifreigabe von Docker Desktop laufen sie
# nicht. Läuft orca-host selbst als Linux-Container in der Docker-VM, liegen Host und Runner im selben Dateisystem.
#
# Bauen (Build-Kontext ist das Repository-Wurzelverzeichnis; vorher das Runner-Image bauen, weil es die Basis ist):
#   docker build -f images/runner/Dockerfile -t orca-runner .
#   docker build -f docker/host.Dockerfile -t orca-host .
# Im Release baut `_server.yml` das Image mit --build-arg RUNNER_IMAGE=ghcr.io/<besitzer>/orca-runner:<version> und hängt
# beide Images als Datei `orca-host-images-<version>.tar.gz` an das Release (`docker load -i …`).
# Starten: siehe apps/host/README.md, Abschnitt «Windows und macOS (Docker Desktop)».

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

# ---- Laufzeit ----
# Basis ist das Runner-Image: Es bringt Node, git sowie die Claude- und Codex-CLI mit, die `orca-host join` als
# Capabilities erkennt (dieselben Versionen, die später im Runner laufen).
FROM ${RUNNER_IMAGE}
USER root
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=build /opt/orca/host /opt/orca/host
RUN printf '#!/bin/sh\nexec node /opt/orca/host/dist/index.js "$@"\n' > /usr/local/bin/orca-host \
    && chmod 0755 /usr/local/bin/orca-host
# Konfiguration (Host-Token) und Job-Sockets. Der Pfad muss in der Docker-VM derselbe sein, weil orca-host ihn den
# Runnern als Bind-Mount übergibt; er muss kurz bleiben (Unix-Socket-Pfade höchstens 100 Zeichen).
ENV ORCA_HOST_CONFIG_DIR=/var/lib/orca-host
WORKDIR /
HEALTHCHECK NONE
ENTRYPOINT ["orca-host"]
CMD ["run"]
