import { join } from "node:path";

export interface PathInputs {
  isPackaged: boolean;
  /** `process.resourcesPath` (nur im installierten Paket sinnvoll). */
  resourcesPath: string;
  /** Verzeichnis der kompilierten Dateien (`dist`). */
  distDir: string;
  userDataDir: string;
}

/**
 * Das Paket enthält die Bundle-Dateien als extraResources unter `resources/server`; in der
 * Entwicklung kopiert `scripts/copy-static.mjs` sie nach `dist/server-bundle`.
 */
export function resolveServerPaths(input: PathInputs): { bundleDir: string; serverDir: string } {
  return {
    bundleDir: input.isPackaged ? join(input.resourcesPath, "server") : join(input.distDir, "server-bundle"),
    serverDir: join(input.userDataDir, "server"),
  };
}
