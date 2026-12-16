import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { SchedulesService } from "./schedules.service.js";

const TICK_MS = 30_000;

/** Checks every 30 seconds which schedules are due and starts them (see `SchedulesService.tick`). */
@Injectable()
export class ScheduleRunner implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("ScheduleRunner");
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(private readonly schedules: SchedulesService) {}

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

  /** One pass; a pass that takes longer than the interval is not started twice. */
  private async run(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    try {
      await this.schedules.tick();
    } catch (error: unknown) {
      this.logger.error(`Check of the schedules failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.running = false;
    }
  }
}
