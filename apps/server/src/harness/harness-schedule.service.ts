import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { parseHarnessState, type ScheduleEntry } from "@orca/protocol";
import { and, eq, sql } from "drizzle-orm";
import { ChatService } from "../chat/chat.service.js";
import { DATABASE, type Database } from "../db/database.module.js";
import { harnessScheduleState, projectHarnessPlugins } from "../db/schema.js";
import { JobScheduler } from "../jobs/job-scheduler.js";
import { JobsService } from "../jobs/jobs.service.js";
import { resolveTarget } from "../plans/coordinator.js";
import { dueSlot } from "./schedule-slots.js";

const TICK_MS = 30_000;

/**
 * Startet die geplanten Jobs (Plugin «Geplante Jobs»). Alle 30 Sekunden prüft jeder Server, welche Einträge fällig sind;
 * ein bedingtes Schreiben in `harness_schedule_state` sorgt dafür, dass bei mehreren Servern genau einer startet.
 */
@Injectable()
export class HarnessScheduleService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("HarnessSchedule");
  private timer: NodeJS.Timeout | undefined;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly chat: ChatService,
    private readonly jobs: JobsService,
    private readonly scheduler: JobScheduler,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      this.tick().catch((error: unknown) => {
        this.logger.error(`Prüfung der geplanten Jobs fehlgeschlagen: ${error instanceof Error ? error.message : String(error)}`);
      });
    }, TICK_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
    }
  }

  /** Startet alle jetzt fälligen Einträge; liefert die Zahl der gestarteten Jobs. */
  async tick(now: Date = new Date()): Promise<number> {
    const rows = await this.db.select().from(projectHarnessPlugins).where(and(eq(projectHarnessPlugins.pluginId, "schedule"), eq(projectHarnessPlugins.enabled, true)));
    let started = 0;
    for (const row of rows) {
      const parsed = parseHarnessState("schedule", true, row.config);
      if (!parsed.ok || parsed.state.id !== "schedule") {
        continue;
      }
      for (const entry of parsed.state.config.entries) {
        if (!entry.enabled) {
          continue;
        }
        const slot = dueSlot(entry, now);
        if (slot !== undefined && (await this.claim(row.projectId, entry.id, slot))) {
          started += (await this.start(row.projectId, entry)) ? 1 : 0;
        }
      }
    }
    return started;
  }

  /**
   * Beansprucht das Zeitfenster. Ein Eintrag, den es noch nie gab, wird nur vermerkt und startet erst im nächsten Fenster:
   * Wer um 15 Uhr «täglich 3 Uhr» einrichtet, will keinen sofortigen Lauf.
   */
  private async claim(projectId: string, entryId: string, slot: string): Promise<boolean> {
    const [existing] = await this.db
      .select({ lastSlot: harnessScheduleState.lastSlot })
      .from(harnessScheduleState)
      .where(and(eq(harnessScheduleState.projectId, projectId), eq(harnessScheduleState.entryId, entryId)))
      .limit(1);
    if (existing === undefined) {
      await this.db.insert(harnessScheduleState).values({ projectId, entryId, lastSlot: slot }).onConflictDoNothing();
      return false;
    }
    const claimed = await this.db
      .update(harnessScheduleState)
      .set({ lastSlot: slot, lastRunAt: sql`now()` })
      .where(and(eq(harnessScheduleState.projectId, projectId), eq(harnessScheduleState.entryId, entryId), sql`${harnessScheduleState.lastSlot} <> ${slot}`))
      .returning({ entryId: harnessScheduleState.entryId });
    return claimed.length > 0;
  }

  private async start(projectId: string, entry: ScheduleEntry): Promise<boolean> {
    try {
      const created = await this.db.transaction(async (tx) => {
        const target = await resolveTarget(tx, projectId, entry.target);
        if (target === undefined) {
          this.logger.warn(`Geplanter Job «${entry.title}»: Das Ziel @${entry.target} gibt es nicht mehr.`);
          return undefined;
        }
        const root = await this.chat.insert(tx, { projectId, threadId: null, chatId: null, kind: "system", body: `Geplanter Job «${entry.title}» an @${target.agent.handle}.` });
        const job = await this.jobs.insertJob(tx, {
          projectId,
          agent: target.agent,
          team: target.team,
          instruction: `${entry.instruction}\n\n(Geplanter Job «${entry.title}»: hello-orca hat ihn automatisch gestartet.)`,
          repositoryAliases: await this.jobs.repositoryAliasesFor(tx, projectId, target.agent),
          createdByUserId: null,
          threadRoot: root,
        });
        return { root, job };
      });
      if (created === undefined) {
        return false;
      }
      await this.chat.announce([created.root]);
      await this.jobs.announce(projectId, created.job.id);
      await this.scheduler.schedule(projectId);
      return true;
    } catch (error: unknown) {
      this.logger.error(`Geplanter Job «${entry.title}» nicht gestartet: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }
}
