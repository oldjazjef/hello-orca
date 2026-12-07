import { DestroyRef, inject, Injectable, signal } from "@angular/core";

/** Aktuelle Zeit als Signal, alle 30 Sekunden erneuert; für laufende Zeitangaben (Laufzeit eines Jobs). */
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
