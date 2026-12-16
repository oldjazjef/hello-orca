// Copies the HTML and CSS files of the renderer to dist/renderer (tsc only emits .ts) and the
// files of the server bundle to dist/server-bundle. The bundle files come from deploy/server and
// docker/ of the repository; the package (electron-builder) places them as extraResources under resources/server.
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
    throw new Error(`Bundle file missing: ${source}`);
  }
  copyFileSync(source, join(bundleTo, name));
}
