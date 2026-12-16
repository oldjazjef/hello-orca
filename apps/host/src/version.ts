import { readFileSync } from "node:fs";
import { z } from "zod";

const PackageJson = z.object({ version: z.string().min(1) });

/** Version of the `orca-host` software (from `package.json`, one level up from `src/` and `dist/`). */
export function readHostVersion(): string {
  const raw: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  return PackageJson.parse(raw).version;
}
