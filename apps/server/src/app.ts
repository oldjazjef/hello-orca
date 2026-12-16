import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module.js";
import { securityHeaders } from "./common/security-headers.js";

/** Creates the application including the global prefix; migrations run in `onModuleInit` on `init()`. */
export async function createApp(): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.disable("x-powered-by");
  app.use(securityHeaders);
  app.setGlobalPrefix("api");
  // Behind Caddy/reverse proxy in the private network: client IP from X-Forwarded-For (for the login rate limit).
  app.set("trust proxy", "loopback, linklocal, uniquelocal");
  app.enableShutdownHooks();
  return app;
}
