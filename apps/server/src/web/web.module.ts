import { existsSync } from "node:fs";
import { join } from "node:path";
import { Logger, Module } from "@nestjs/common";
import { ServeStaticModule } from "@nestjs/serve-static";
import { type AppConfig, loadConfig } from "../config/env.js";

/** Pfadmuster (Express 5), das alles unter `/api` vom statischen Ausliefern und vom SPA-Fallback ausnimmt. */
export const API_EXCLUDE_PATTERN = "/api{/*path}";

/** Liefert den Angular-Build aus `WEB_DIST_DIR` aus; fehlt der Ordner, läuft der Server nur als API (Warnung). */
export function webStaticOptions(config: AppConfig, logger: Pick<Logger, "warn" | "log"> = new Logger("Web")) {
  if (!existsSync(join(config.webDistDir, "index.html"))) {
    logger.warn(`Kein Web-Build in ${config.webDistDir} gefunden, der Server läuft nur als API (WEB_DIST_DIR setzen oder apps/web bauen).`);
    return [];
  }
  logger.log(`Web-Oberfläche wird aus ${config.webDistDir} ausgeliefert.`);
  return [{ rootPath: config.webDistDir, exclude: [API_EXCLUDE_PATTERN] }];
}

@Module({
  imports: [ServeStaticModule.forRootAsync({ useFactory: () => webStaticOptions(loadConfig()) })],
})
export class WebModule {}
