import { existsSync } from "node:fs";
import { join } from "node:path";
import { Logger, Module } from "@nestjs/common";
import { ServeStaticModule } from "@nestjs/serve-static";
import { type AppConfig, loadConfig } from "../config/env.js";

/** Path pattern (Express 5), which exempts everything under `/api` from static serving and from the SPA fallback. */
export const API_EXCLUDE_PATTERN = "/api{/*path}";

/** Serves the Angular build from `WEB_DIST_DIR`; if the folder is missing, the server runs as an API only (warning). */
export function webStaticOptions(config: AppConfig, logger: Pick<Logger, "warn" | "log"> = new Logger("Web")) {
  if (!existsSync(join(config.webDistDir, "index.html"))) {
    logger.warn(`No web build found in ${config.webDistDir}, the server runs as an API only (set WEB_DIST_DIR or build apps/web).`);
    return [];
  }
  logger.log(`Web UI is served from ${config.webDistDir}.`);
  return [{ rootPath: config.webDistDir, exclude: [API_EXCLUDE_PATTERN] }];
}

@Module({
  imports: [ServeStaticModule.forRootAsync({ useFactory: () => webStaticOptions(loadConfig()) })],
})
export class WebModule {}
