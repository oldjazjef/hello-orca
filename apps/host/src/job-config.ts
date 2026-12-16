import { JOB_OUTPUT_MAX_BYTES } from "@orca/protocol";
import { z } from "zod";

/**
 * Host defaults for running jobs. Time and round limits come from the server (`assignJob.limits`); only the
 * local fine points of the transfer are here.
 */
export const JobExecutorConfig = z.object({
  /** Interval at which collected output is sent as `jobOutput`. */
  outputBatchIntervalMs: z.number().int().min(50).max(10_000).default(500),
  /** Upper limit per `jobOutput` in UTF-8 bytes; at most the protocol limit. */
  outputMaxBatchBytes: z.number().int().min(256).max(JOB_OUTPUT_MAX_BYTES).default(JOB_OUTPUT_MAX_BYTES),
  /** Wait time between SIGTERM and SIGKILL on cancelling or on a time limit. */
  killGraceMs: z.number().int().min(100).max(120_000).default(10_000),
  /** How many messages about jobs are buffered during an interruption (the oldest output drops first). */
  outboxLimit: z.number().int().min(10).max(100_000).default(2000),
  /** How many finished jobs the host remembers so as not to run them again after another `assignJob`. */
  completedMemory: z.number().int().min(1).max(10_000).default(200),
});
export type JobExecutorConfig = z.infer<typeof JobExecutorConfig>;

export const DEFAULT_JOB_EXECUTOR_CONFIG: JobExecutorConfig = JobExecutorConfig.parse({});
