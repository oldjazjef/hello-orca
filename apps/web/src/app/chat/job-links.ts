import { InjectionToken } from "@angular/core";

/** Opens jobs referenced in a text (`#12`, `@job:12`); provided where a project's chat is shown. */
export interface JobLinks {
  /** Whether a job with this number is known in the project (only those become links). */
  has(jobNumber: number): boolean;
  /** Opens the job's thread (a sub-task opens in its work's thread with the step in focus). */
  open(jobNumber: number): void;
}

export const JOB_LINKS = new InjectionToken<JobLinks>("JobLinks");
