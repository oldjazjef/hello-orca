import { DestroyRef, inject, Injectable, signal } from "@angular/core";

/** Current time as a signal, renewed every 30 seconds; for running time displays (runtime of a job). */
@Injectable({ providedIn: "root" })
export class Clock {
  readonly now = signal(Date.now());

  constructor() {
    const timer = setInterval(() => {
      this.now.set(Date.now());
    }, 30_000);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(timer);
    });
  }
}
