import { readFileSync } from "node:fs";
import { z } from "zod";

const PackageJson = z.object({ version: z.string().min(1) });

/** Version der `orca-host`-Software (aus `package.json`, liegt von `src/` und `dist/` aus eine Ebene höher). */
export function readHostVersion(): string {
  const raw: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  return PackageJson.parse(raw).version;
}
