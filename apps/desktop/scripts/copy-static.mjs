// Kopiert die HTML- und CSS-Dateien des Renderers nach dist/renderer (tsc kopiert nur .ts).
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const from = join(root, "src", "renderer");
const to = join(root, "dist", "renderer");

mkdirSync(to, { recursive: true });
for (const name of readdirSync(from)) {
  if (/\.(html|css)$/.test(name)) {
    copyFileSync(join(from, name), join(to, name));
  }
}
