import type { AssignJobMessage, CancelJobMessage, JobReportMessage } from "@orca/protocol";
import type { ToolGroup } from "./job-plan.js";

/** Receives messages about a job (status, output, result); the client sends or buffers them. */
export type JobSender = (message: JobReportMessage) => void;

/** Paths in the container: the MCP configuration for Claude and the socket that Codex is given via `-c`. */
export interface AgentPaths {
  readonly mcpConfigPath: string;
  readonly socketPath: string;
}

/**
 * The channel between a job's runner MCP server and the server (FR-MCP-01). `open` sets up the job's socket
 * and returns the paths in the container; `close` removes socket and folder when the job ends.
 */
export interface AgentChannel {
  open(jobId: string, runnerId: string, groups?: readonly ToolGroup[], repositories?: readonly { readonly alias: string; readonly url: string }[], jobNumber?: number): Promise<AgentPaths>;
  close(jobId: string): Promise<void>;
  /** How long the job has waited for humans (questions, reviews); this time does not count towards its time limit. */
  humanWaitMs?(jobId: string): number;
  /**
   * The agent has ended its run although a question or review is still open: waits for the answer and returns it as text
   * for the agent. `undefined` if nothing is open or the job was aborted.
   */
  lateAnswer?(jobId: string, signal: AbortSignal): Promise<string | undefined>;
}

/**
 * Runs jobs on this host (FR-JOB-05/06). The client passes `assignJob` and `cancelJob` on to this interface.
 * `assign` returns as soon as the job is accepted; execution runs in the background and reports back via
 * `send`. This way a long job does not block the processing of `cancelJob`.
 */
export interface JobExecutor {
  /** The server has assigned the job to this runner. */
  assign(job: AssignJobMessage, send: JobSender): Promise<void>;
  /** The server demands cancellation (FR-JOB-08). */
  cancel(job: CancelJobMessage): Promise<void>;
}

export const EXECUTION_NOT_IMPLEMENTED_MESSAGE = "Execution follows in a later step";

/**
 * Placeholder without real execution: reports `running` and then `failed` with an understandable reason. Cancelling is
 * a no-op. The host uses it only when no executor is passed (tests); in operation it is `DockerJobExecutor`.
 */
export class JobExecutorStub implements JobExecutor {
  assign(job: AssignJobMessage, send: JobSender): Promise<void> {
    send({ type: "jobStatus", jobId: job.jobId, status: "running" });
    send({ type: "jobStatus", jobId: job.jobId, status: "failed", error: EXECUTION_NOT_IMPLEMENTED_MESSAGE });
    return Promise.resolve();
  }

  cancel(): Promise<void> {
    return Promise.resolve();
  }
}
