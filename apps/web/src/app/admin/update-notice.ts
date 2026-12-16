import { DestroyRef, Injectable, computed, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import type { ServerUpdateStatus } from "@orca/protocol";
import { catchError, EMPTY, Subscription, switchMap, timer } from "rxjs";
import { ApiClient } from "../api/api-client";

/** How often the web interface asks its server for the update notice (the server itself checks GitHub less often). */
const REFRESH_MS = 30 * 60 * 1000;

/**
 * Update notice for instance admins: version of this server and the latest hello-orca release. The shell starts it
 * for instance admins (sidebar badge), the server status page shows the details.
 */
@Injectable({ providedIn: "root" })
export class UpdateNotice {
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);
  private watching: Subscription | null = null;

  readonly status = signal<ServerUpdateStatus | null>(null);
  readonly checking = signal(false);
  /** A newer release exists. */
  readonly available = computed(() => this.status()?.state === "available");

  /** Loads the notice now and then every 30 minutes; repeated calls do nothing. */
  watch(): void {
    if (this.watching !== null) {
      return;
    }
    this.watching = timer(0, REFRESH_MS)
      .pipe(
        switchMap(() => this.api.getServerUpdate().pipe(catchError(() => EMPTY))),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((status) => {
        this.status.set(status);
      });
  }

  stop(): void {
    this.watching?.unsubscribe();
    this.watching = null;
    this.status.set(null);
  }

  /** "Check now": asks the server to check GitHub right away. */
  checkNow(): void {
    if (this.checking()) {
      return;
    }
    this.checking.set(true);
    this.api
      .checkServerUpdate()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (status) => {
          this.status.set(status);
          this.checking.set(false);
        },
        error: () => {
          this.checking.set(false);
        },
      });
  }
}
