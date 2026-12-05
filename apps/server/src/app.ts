import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module.js";

/** Erzeugt die Anwendung inkl. globalem Prefix; Migrationen laufen in `onModuleInit` beim `init()`. */
export async function createApp(): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.setGlobalPrefix("api");
  app.enableShutdownHooks();
  return app;
}
