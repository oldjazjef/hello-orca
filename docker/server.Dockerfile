# syntax=docker/dockerfile:1
# hello-orca server: multi-stage build (the build context is the repo root, see docker-compose.yml).

# ---- Build ----
FROM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /repo

# Copy only the manifests first so that the install layer is cached.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/host/package.json apps/host/
COPY apps/web/package.json apps/web/
COPY packages/protocol/package.json packages/protocol/
COPY packages/connectors/package.json packages/connectors/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile

COPY packages/protocol packages/protocol
COPY packages/connectors packages/connectors
COPY apps/server apps/server
COPY apps/web apps/web
RUN pnpm --filter @orca/connectors build \
    && pnpm --filter @orca/server exec tsc -p tsconfig.build.json \
    && pnpm --filter @orca/web exec ng build \
    && pnpm --filter @orca/server deploy --prod /out

# ---- Runtime ----
FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
# Version of the image (set by the release workflow `_server.yml`; "dev" locally).
ARG ORCA_VERSION=dev
ENV ORCA_VERSION=$ORCA_VERSION
# The same version once more, under a name that .env does not set: `.env` may say ORCA_VERSION=latest (tag of the
# image to pull), but the server status and the update notice need the real version of the code that runs.
ENV ORCA_BUILD_VERSION=$ORCA_VERSION
WORKDIR /app
# Font for the board image (board_view renders text on the server with resvg).
RUN apt-get update \
    && apt-get install -y --no-install-recommends fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*
COPY --from=build --chown=node:node /out/ ./
# Angular build, served by the server (see WEB_DIST_DIR).
COPY --from=build --chown=node:node /repo/apps/web/dist/web/browser/ ./web/
ENV WEB_DIST_DIR=/app/web
# Files of the server (the projects' file storage); the volume orca-data is mounted here and takes over the owner.
RUN mkdir -p /data && chown node:node /data
ENV ORCA_DATA_DIR=/data
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/main.js"]
