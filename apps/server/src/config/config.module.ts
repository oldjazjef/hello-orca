import { Global, Module } from "@nestjs/common";
import { type AppConfig, loadConfig } from "./env.js";

/** Injection-Token für die typisierte Konfiguration: `@Inject(CONFIG) config: AppConfig`. */
export const CONFIG = Symbol("ORCA_CONFIG");

@Global()
@Module({
  providers: [{ provide: CONFIG, useFactory: (): AppConfig => loadConfig() }],
  exports: [CONFIG],
})
export class ConfigModule {}
