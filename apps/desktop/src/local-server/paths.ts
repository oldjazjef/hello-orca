import { join } from "node:path";

export interface PathInputs {
  isPackaged: boolean;
  /** `process.resourcesPath` (only meaningful in the installed package). */
  resourcesPath: string;
  /** Directory of the compiled files (`dist`). */
  distDir: string;
  userDataDir: string;
}

/**
 * The package contains the bundle files as extraResources under `resources/server`; during
 * development `scripts/copy-static.mjs` copies them to `dist/server-bundle`.
 */
export function resolveServerPaths(input: PathInputs): { bundleDir: string; serverDir: string } {
  return {
    bundleDir: input.isPackaged ? join(input.resourcesPath, "server") : join(input.distDir, "server-bundle"),
    serverDir: join(input.userDataDir, "server"),
  };
}
