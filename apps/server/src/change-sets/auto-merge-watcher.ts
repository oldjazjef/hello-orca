import { Inject, Injectable, Logger, type BeforeApplicationShutdown, type OnApplicationBootstrap } from "@nestjs/common";
import { CONFIG } from "../config/config.module.js";
import type { AppConfig } from "../config/env.js";
import { ChangeSetsService } from "./change-sets.service.js";

/**
 * Wächter für den Auto-Merge: Checks und Mergeability ändern sich auf GitHub ohne Zutun von hello-orca. Periodisch
 * (`ORCA_AUTO_MERGE_INTERVAL_MS`, Standard 30 s) lässt er offene Change Sets, die warten, beim Runner neu abfragen;
 * greift die Entscheidung dann, mergt `ChangeSetsService.applyPrStatus`. Läuft über die Datenbank und ist damit auch
 * mit mehreren Replikas harmlos. Der Timer ist `unref`, damit er den Prozess nicht hält; Tests setzen das Intervall
 * über die Umgebungsvariable.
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
      // Ein langsamer Durchlauf wird nicht überholt.
      if (this.running) {
        return;
      }
      this.running = true;
      this.changeSets
        .autoMergeSweep()
        .catch((error: unknown) => {
          this.logger.error(`Auto-Merge-Prüfung fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`);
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
