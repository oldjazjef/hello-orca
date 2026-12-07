// Kopiert die HTML- und CSS-Dateien des Renderers nach dist/renderer (tsc kopiert nur .ts) und die
// Dateien des Server-Bundles nach dist/server-bundle. Die Bundle-Dateien kommen aus deploy/server und
// docker/ des Repositorys; das Paket (electron-builder) legt sie als extraResources unter resources/server ab.
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repo = resolve(root, "..", "..");
const from = join(root, "src", "renderer");
const to = join(root, "dist", "renderer");

mkdirSync(to, { recursive: true });
for (const name of readdirSync(from)) {
  if (/\.(html|css)$/.test(name)) {
    copyFileSync(join(from, name), join(to, name));
  }
}

const bundleTo = join(root, "dist", "server-bundle");
const bundleFiles = [
  [join(repo, "deploy", "server", "docker-compose.yml"), "docker-compose.yml"],
  [join(repo, "deploy", "server", ".env.example"), ".env.example"],
  [join(repo, "docker", "Caddyfile"), "Caddyfile"],
];
mkdirSync(bundleTo, { recursive: true });
for (const [source, name] of bundleFiles) {
  if (!existsSync(source)) {
    throw new Error(`Bundle-Datei fehlt: ${source}`);
  }
  copyFileSync(source, join(bundleTo, name));
}
