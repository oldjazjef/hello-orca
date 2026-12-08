# syntax=docker/dockerfile:1
# hello-orca-Server: Multi-Stage-Build (Build-Kontext ist das Repo-Root, siehe docker-compose.yml).

# ---- Build ----
FROM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /repo

# Zuerst nur Manifeste kopieren, damit der Install-Layer gecacht wird.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/host/package.json apps/host/
COPY apps/web/package.json apps/web/
COPY packages/protocol/package.json packages/protocol/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile

COPY packages/protocol packages/protocol
COPY apps/server apps/server
COPY apps/web apps/web
RUN pnpm --filter @orca/protocol build \
    && pnpm --filter @orca/server exec tsc -p tsconfig.build.json \
    && pnpm --filter @orca/web exec ng build \
    && pnpm --filter @orca/server deploy --prod /out

# ---- Runtime ----
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
# Version des Images (setzt der Release-Workflow `_server.yml`; lokal «dev»).
ARG ORCA_VERSION=dev
ENV ORCA_VERSION=$ORCA_VERSION
WORKDIR /app
# Schrift für das Bild des Boards (board_view rendert Texte serverseitig mit resvg).
RUN apt-get update \
    && apt-get install -y --no-install-recommends fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build --chown=node:node /out/ ./
# Angular-Build, wird vom Server ausgeliefert (siehe WEB_DIST_DIR).
COPY --from=build --chown=node:node /repo/apps/web/dist/web/browser/ ./web/
ENV WEB_DIST_DIR=/app/web
# Dateien des Servers (Ablage der Projekte); das Volume orca-data wird hier gemountet und übernimmt den Besitzer.
RUN mkdir -p /data && chown node:node /data
ENV ORCA_DATA_DIR=/data
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
