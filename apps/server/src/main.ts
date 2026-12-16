import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { createApp } from "./app.js";
import { ConfigError, loadConfig } from "./config/env.js";

async function bootstrap(): Promise<void> {
  const config = loadConfig(); // aborts with a readable error message before Nest starts
  const app = await createApp();
  // init() runs the database migrations before the server listens.
  await app.init();
  await app.listen(config.port);
  new Logger("Bootstrap").log(`hello-orca server listening on port ${String(config.port)}`);
}

bootstrap().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    console.error(error.message);
  } else {
    console.error(error);
  }
  process.exit(1);
});
