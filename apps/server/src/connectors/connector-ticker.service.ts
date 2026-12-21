import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { ConnectorSyncService } from "./connector-sync.service.js";
import { KnowledgeMaintenanceService } from "./knowledge-maintenance.service.js";

const TICK_MS = 30_000;

/** Every 30 seconds: due syncs, waiting extractions, stuck runs and due knowledge maintenance. */
@Injectable()
export class ConnectorTicker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("ConnectorTicker");
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly sync: ConnectorSyncService,
    private readonly maintenance: KnowledgeMaintenanceService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      void this.run();
    }, TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
    }
  }

  /** One pass; a pass that takes longer than the interval is not started twice. Also called by tests. */
  async run(now: Date = new Date()): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      await this.sync.tick(now);
      await this.maintenance.tickDue(now);
    } catch (error: unknown) {
      this.logger.error(`Check of the connectors failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
