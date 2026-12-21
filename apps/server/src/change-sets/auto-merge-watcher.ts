import { Inject, Injectable, Logger, type BeforeApplicationShutdown, type OnApplicationBootstrap } from "@nestjs/common";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { ChangeSetsService } from "./change-sets.service.js";

/**
 * Watcher for auto-merge: checks and mergeability change on GitHub without hello-orca's involvement. Periodically
 * (`ORCA_AUTO_MERGE_INTERVAL_MS`, default 30 s) it has open change sets that are waiting re-queried at the runner;
 * if the decision then applies, `ChangeSetsService.applyPrStatus` merges. Without auto-merge, only change sets whose
 * mergeability GitHub had not computed yet are re-queried, so that their approval starts. Works via the database and is therefore harmless
 * even with multiple replicas. The timer is `unref`'d so it does not hold the process; tests set the interval
 * via the environment variable.
 */
@Injectable()
export class AutoMergeWatcher implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger("AutoMergeWatcher");
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly changeSets: ChangeSetsService,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      // A slow pass is not overtaken.
      if (this.running) {
        return;
      }
      this.running = true;
      this.changeSets
        .autoMergeSweep()
        .then(() => this.changeSets.mergeabilitySweep())
        .catch((error: unknown) => {
          this.logger.error(`Change set check failed: ${error instanceof Error ? error.message : String(error)}`);
        })
        .finally(() => {
          this.running = false;
        });
    }, this.config.autoMergeIntervalMs);
    this.timer.unref();
  }

  beforeApplicationShutdown(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
}
