import { JOB_OUTPUT_MAX_BYTES } from "@orca/protocol";
import { z } from "zod";

/**
 * Vorgaben des Hosts für die Ausführung von Jobs. Zeit- und Rundenlimit kommen vom Server (`assignJob.limits`); hier
 * stehen nur die lokalen Feinheiten der Übertragung.
 */
export const JobExecutorConfig = z.object({
  /** Abstand, in dem gesammelte Ausgabe als `jobOutput` gesendet wird. */
  outputBatchIntervalMs: z.number().int().min(50).max(10_000).default(500),
  /** Obergrenze je `jobOutput` in UTF-8-Bytes; höchstens die Protokollgrenze. */
  outputMaxBatchBytes: z.number().int().min(256).max(JOB_OUTPUT_MAX_BYTES).default(JOB_OUTPUT_MAX_BYTES),
  /** Wartezeit zwischen SIGTERM und SIGKILL beim Abbrechen oder bei einem Zeitlimit. */
  killGraceMs: z.number().int().min(100).max(120_000).default(10_000),
  /** Wie viele Nachrichten zu Jobs während einer Unterbrechung gepuffert werden (älteste Ausgabe fällt zuerst weg). */
  outboxLimit: z.number().int().min(10).max(100_000).default(2000),
  /** Wie viele abgeschlossene Jobs der Host merkt, um sie nach einem erneuten `assignJob` nicht noch einmal auszuführen. */
  completedMemory: z.number().int().min(1).max(10_000).default(200),
});
export type JobExecutorConfig = z.infer<typeof JobExecutorConfig>;

export const DEFAULT_JOB_EXECUTOR_CONFIG: JobExecutorConfig = JobExecutorConfig.parse({});
