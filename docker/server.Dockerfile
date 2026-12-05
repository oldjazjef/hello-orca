# Multi-Stage-Skeleton für den Orca-Server (noch nicht lauffähig).

# Build-Stage
FROM node:22-bookworm-slim AS build
# TODO: pnpm via corepack aktivieren
# TODO: Lockfile und Workspace-Manifeste kopieren, pnpm install --frozen-lockfile
# TODO: pnpm --filter @orca/server build ausführen

# Runtime-Stage
FROM node:22-bookworm-slim
# TODO: nur die Build-Artefakte und Production-Abhängigkeiten übernehmen
WORKDIR /app

CMD ["node", "apps/server/dist/index.js"]
