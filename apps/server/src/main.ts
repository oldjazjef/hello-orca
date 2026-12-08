import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { createApp } from "./app.js";
import { ConfigError, loadConfig } from "./config/env.js";

async function bootstrap(): Promise<void> {
  const config = loadConfig(); // bricht mit lesbarer Fehlermeldung ab, bevor Nest startet
  const app = await createApp();
  // init() führt die Datenbank-Migrationen aus, bevor der Server lauscht.
  await app.init();
  await app.listen(config.port);
  new Logger("Bootstrap").log(`hello-orca-Server lauscht auf Port ${String(config.port)}`);
}

bootstrap().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    console.error(error.message);
  } else {
    console.error(error);
  }
  process.exit(1);
});
