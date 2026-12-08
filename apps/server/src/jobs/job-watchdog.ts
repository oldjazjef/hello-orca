import { Inject, Injectable, Logger, type BeforeApplicationShutdown, type OnApplicationBootstrap } from "@nestjs/common";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { JobsService } from "./jobs.service.js";

/**
 * Zeitwächter für Jobs (FR-JOB-09): prüft periodisch, ob ein Job beim Host das Zeitlimit überschritten hat und ob Nutzungslimits abgelaufen sind (wartende Jobs starten dann wieder). Läuft
 * über die Datenbank und ist damit auch mit mehreren Replikas idempotent.
 */
@Injectable()
export class JobWatchdog implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger("JobWatchdog");
  private timer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly jobs: JobsService,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      this.jobs.expireOverdue().catch((error: unknown) => {
        this.logger.error(`Zeitlimit-Prüfung fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`);
      });
      this.jobs.releaseUsageLimits().catch((error: unknown) => {
        this.logger.error(`Freigabe der Nutzungslimits fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, this.config.jobWatchdogIntervalMs);
    this.timer.unref();
  }

  beforeApplicationShutdown(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
    }
  }
}
