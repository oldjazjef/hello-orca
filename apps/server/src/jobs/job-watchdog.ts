import { Inject, Injectable, Logger, type BeforeApplicationShutdown, type OnApplicationBootstrap } from "@nestjs/common";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { JobScheduler } from "./job-scheduler.js";
import { JobsService } from "./jobs.service.js";

/**
 * Time watchdog for jobs (FR-JOB-09): periodically checks whether a job at the host has exceeded the time limit and whether usage limits have expired (waiting jobs then start again). Works
 * via the database and is therefore idempotent even with multiple replicas.
 */
@Injectable()
export class JobWatchdog implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger("JobWatchdog");
  private timer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly jobs: JobsService,
    private readonly scheduler: JobScheduler,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      this.jobs.expireOverdue().catch((error: unknown) => {
        this.logger.error(`Time limit check failed: ${error instanceof Error ? error.message : String(error)}`);
      });
      this.jobs.releaseUsageLimits().catch((error: unknown) => {
        this.logger.error(`Release of the usage limits failed: ${error instanceof Error ? error.message : String(error)}`);
      });
      this.scheduler.scheduleResumes().catch((error: unknown) => {
        this.logger.error(`Continuing answered jobs failed: ${error instanceof Error ? error.message : String(error)}`);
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
