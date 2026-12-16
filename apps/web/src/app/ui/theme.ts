import { DOCUMENT } from "@angular/common";
import { computed, inject, Injectable, signal } from "@angular/core";
import type { MessageKey } from "../i18n/i18n";

export type ThemeMode = "light" | "dark" | "system";

export const THEME_STORAGE_KEY = "orca.theme";

export const THEME_LABEL_KEYS = { light: "shell.theme.light", dark: "shell.theme.dark", system: "shell.theme.system" } as const satisfies Record<ThemeMode, MessageKey>;

function isThemeMode(value: unknown): value is ThemeMode {
  return value === "light" || value === "dark" || value === "system";
}

/** Helles oder dunkles Erscheinungsbild; die Wahl liegt im localStorage, «system» folgt dem Betriebssystem. */
@Injectable({ providedIn: "root" })
export class ThemeService {
  private readonly document = inject(DOCUMENT);
  private readonly modeSignal = signal<ThemeMode>(this.stored());
  private readonly systemDark = signal(this.query()?.matches === true);

  readonly mode = this.modeSignal.asReadonly();
  readonly dark = computed(() => this.modeSignal() === "dark" || (this.modeSignal() === "system" && this.systemDark()));

  constructor() {
    this.query()?.addEventListener("change", (event) => {
      this.systemDark.set(event.matches);
      this.apply();
    });
    this.apply();
  }

  set(mode: ThemeMode): void {
    this.modeSignal.set(mode);
    try {
      this.document.defaultView?.localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch {
      // Ohne Speicher (privater Modus) gilt die Wahl nur bis zum Neuladen.
    }
    this.apply();
  }

  /** Wechselt zwischen hell und dunkel (der Knopf in der Kopfzeile). */
  toggle(): void {
    this.set(this.dark() ? "light" : "dark");
  }

  private apply(): void {
    this.document.documentElement.classList.toggle("dark", this.dark());
  }

  private stored(): ThemeMode {
    try {
      const value = this.document.defaultView?.localStorage.getItem(THEME_STORAGE_KEY);
      return isThemeMode(value) ? value : "system";
    } catch {
      return "system";
    }
  }

  private query(): MediaQueryList | undefined {
    const view = this.document.defaultView;
    // Testumgebungen (jsdom) kennen matchMedia nicht.
    return view !== null && typeof view.matchMedia === "function" ? view.matchMedia("(prefers-color-scheme: dark)") : undefined;
  }
}
