import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import {
  HARNESS_CATEGORY_LABELS,
  HARNESS_PLUGINS,
  HarnessCategory,
  type HarnessPluginId,
  type HarnessPluginInfo,
  type HarnessPluginState,
  type HarnessResponse,
} from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { checkedOf } from "./form-helpers";
import { McpServersPluginForm, MemoryPluginForm, EnvironmentPluginForm, NetworkPluginForm, SandboxPluginForm, SchedulePluginForm, SessionPluginForm, UsagePluginForm, VerifyPluginForm } from "./plugin-forms";

/** Die Konfiguration eines Plugins aus dem Zustand, wenn es dieses Plugin ist (für die Typen in der Vorlage). */
interface Group {
  readonly category: HarnessCategory;
  readonly label: string;
  readonly plugins: readonly { readonly info: HarnessPluginInfo; readonly state: HarnessPluginState }[];
}

/**
 * Harness-Editor: Alles, womit die Agents eines Projekts arbeiten, ist ein Plugin. Hier schalten Owner und Admins die
 * Plugins ein und aus und stellen sie ein. Änderungen gelten für Jobs, die danach starten (wartende Jobs eingeschlossen).
 */
@Component({
  selector: "orca-harness-editor",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [UsagePluginForm, SessionPluginForm, VerifyPluginForm, SandboxPluginForm, NetworkPluginForm, MemoryPluginForm, McpServersPluginForm, EnvironmentPluginForm, SchedulePluginForm],
  template: `
    <section class="stack" aria-labelledby="harness-heading" data-testid="harness-editor">
      <div>
        <h2 id="harness-heading">Harness</h2>
        <p class="hint">Der Harness bestimmt, womit die Agents dieses Projekts arbeiten: Werkzeuge, Umgebung und Prüfungen. Jedes Plugin lässt sich ein- und ausschalten und einstellen. Änderungen gelten für alle Jobs, die danach starten.</p>
      </div>
      @if (loadError(); as message) {
        <p class="field-error" role="alert" data-testid="harness-load-error">{{ message }}</p>
      }
      @for (group of groups(); track group.category) {
        <div class="group" [attr.data-testid]="'harness-group-' + group.category">
          <h3>{{ group.label }}</h3>
          @for (entry of group.plugins; track entry.info.id) {
            <article class="card plugin" [class.off]="!entry.state.enabled" [attr.data-testid]="'plugin-' + entry.info.id">
              <header>
                <div class="title">
                  <strong>{{ entry.info.title }}</strong>
                  @if (entry.info.clis === "claude") {
                    <span class="badge">nur Claude</span>
                  }
                </div>
                <label class="switch">
                  <input
                    type="checkbox"
                    role="switch"
                    [checked]="entry.state.enabled"
                    [disabled]="busy() === entry.info.id"
                    [attr.aria-label]="entry.info.title + ' ein- oder ausschalten'"
                    [attr.data-testid]="'plugin-toggle-' + entry.info.id"
                    (change)="toggle(entry.info.id, checked($event))"
                  />
                  <span>{{ entry.state.enabled ? "An" : "Aus" }}</span>
                </label>
              </header>
              <p class="hint">{{ entry.info.summary }}</p>
              @if (entry.state.enabled) {
                @if (entry.state.id === "usage") {
                  <orca-usage-form [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
                }
                @if (entry.state.id === "session") {
                  <orca-session-form [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
                }
                @if (entry.state.id === "verify") {
                  <orca-verify-form [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
                }
                @if (entry.state.id === "sandbox") {
                  <orca-sandbox-form [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
                }
                @if (entry.state.id === "network") {
                  <orca-network-form [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
                }
                @if (entry.state.id === "memory") {
                  <orca-memory-form [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
                }
                @if (entry.state.id === "mcp-servers") {
                  <orca-mcp-servers-form [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
                }
                @if (entry.state.id === "environment") {
                  <orca-environment-form [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
                }
                @if (entry.state.id === "schedule") {
                  <orca-schedule-form [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
                }
              }
              @if (!hasForm(entry.info.id) && errorId() === entry.info.id && error(); as message) {
                <p class="field-error" role="alert">{{ message }}</p>
              }
            </article>
          }
        </div>
      }
    </section>
  `,
  styles: `
    .group {
      display: grid;
      gap: calc(var(--spacing) * 3);
    }
    h3 {
      margin: 0;
      color: var(--muted-foreground);
      font-size: var(--text-sm);
      font-weight: 600;
      letter-spacing: 0.02em;
      text-transform: uppercase;
    }
    .plugin {
      display: grid;
      gap: calc(var(--spacing) * 3);
    }
    .plugin.off {
      background: var(--muted);
    }
    header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: calc(var(--spacing) * 3);
    }
    .title {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .badge {
      padding: 0 0.5rem;
      border-radius: var(--pill-radius);
      background: var(--neutral-bg);
      color: var(--neutral-fg);
      font-size: var(--text-xs);
      font-weight: 600;
    }
    .switch {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      font-weight: 600;
    }
    .hint {
      margin: 0;
    }
  `,
})
export class HarnessEditor implements OnInit {
  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();

  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly plugins = signal<readonly HarnessPluginState[]>([]);
  protected readonly loadError = signal<string | null>(null);
  protected readonly busy = signal<HarnessPluginId | null>(null);
  protected readonly errorId = signal<HarnessPluginId | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly checked = checkedOf;

  protected readonly groups = computed((): Group[] => {
    const states = this.plugins();
    return HarnessCategory.options.map((category) => ({
      category,
      label: HARNESS_CATEGORY_LABELS[category],
      plugins: HARNESS_PLUGINS.filter((info) => info.category === category).flatMap((info) => {
        const state = states.find((candidate) => candidate.id === info.id);
        return state === undefined ? [] : [{ info, state }];
      }),
    }));
  });

  ngOnInit(): void {
    this.api
      .getHarness(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.plugins.set(response.plugins);
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, "Der Harness konnte nicht geladen werden."));
        },
      });
  }

  /** Ob das Plugin ein Formular hat (sonst zeigt die Karte Fehler des Schalters selbst an). */
  protected hasForm(id: HarnessPluginId): boolean {
    return id !== "scratchpad" && id !== "board" && id !== "browser";
  }

  protected formError(id: HarnessPluginId): string | null {
    return this.errorId() === id ? this.error() : null;
  }

  protected toggle(id: HarnessPluginId, enabled: boolean): void {
    this.send(id, { enabled });
  }

  protected save(id: HarnessPluginId, config: unknown): void {
    this.send(id, { config });
  }

  private send(id: HarnessPluginId, request: { enabled?: boolean; config?: unknown }): void {
    this.busy.set(id);
    this.errorId.set(null);
    this.error.set(null);
    this.api
      .updateHarnessPlugin(this.workspaceId(), this.projectId(), id, request)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response: HarnessResponse) => {
          this.busy.set(null);
          this.plugins.set(response.plugins);
        },
        error: (error: unknown) => {
          this.busy.set(null);
          this.errorId.set(id);
          this.error.set(apiErrorMessage(error, "Das Plugin konnte nicht gespeichert werden."));
          // Der Schalter springt zurück: Der Stand des Servers gilt.
          this.plugins.update((current) => [...current]);
        },
      });
  }
}
