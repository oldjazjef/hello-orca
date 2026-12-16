import { DestroyRef, inject, Injectable, signal } from "@angular/core";
import type { Schedule, ScheduleSettings } from "@orca/protocol";
import type { Subscription } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { ProjectStream } from "../realtime/project-stream";

/**
 * The schedules of one project, for the settings and the jobs flow. Reloads when the server reports `schedulesChanged`
 * or a job of a schedule changes (its last run). Provided per component.
 */
@Injectable()
export class ProjectSchedules {
  private readonly api = inject(ApiClient);
  private readonly stream = inject(ProjectStream);
  private scope: { readonly workspaceId: string; readonly projectId: string } | undefined;
  private release: (() => void) | undefined;
  private events: Subscription | undefined;
  private request: Subscription | undefined;

  readonly schedules = signal<readonly Schedule[]>([]);
  readonly settings = signal<ScheduleSettings | null>(null);
  readonly loaded = signal(false);
  readonly loadError = signal<string | null>(null);

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.stop();
    });
  }

  watch(workspaceId: string, projectId: string): void {
    if (this.scope?.workspaceId === workspaceId && this.scope.projectId === projectId) {
      return;
    }
    this.stop();
    this.scope = { workspaceId, projectId };
    this.release = this.stream.follow(projectId);
    this.events = this.stream.events.subscribe((event) => {
      if (event.projectId !== projectId) {
        return;
      }
      if (event.type === "schedulesChanged" || (event.type === "jobUpdated" && event.job.schedule !== null)) {
        this.reload();
      }
    });
    this.reload();
  }

  reload(): void {
    const scope = this.scope;
    if (scope === undefined) {
      return;
    }
    this.request?.unsubscribe();
    this.request = this.api.listSchedules(scope.workspaceId, scope.projectId).subscribe({
      next: (response) => {
        this.schedules.set(response.schedules);
        this.settings.set(response.settings);
        this.loaded.set(true);
        this.loadError.set(null);
      },
      error: (error: unknown) => {
        this.loaded.set(true);
        this.loadError.set(apiErrorMessage(error, t("schedules.loadFailed")));
      },
    });
  }

  /** Replaces one schedule after a change (the stream brings the rest). */
  upsert(schedule: Schedule): void {
    this.schedules.update((list) => (list.some((entry) => entry.id === schedule.id) ? list.map((entry) => (entry.id === schedule.id ? schedule : entry)) : [...list, schedule]));
  }

  drop(scheduleId: string): void {
    this.schedules.update((list) => list.filter((entry) => entry.id !== scheduleId));
  }

  private stop(): void {
    this.events?.unsubscribe();
    this.request?.unsubscribe();
    this.release?.();
    this.release = undefined;
    this.scope = undefined;
  }
}
