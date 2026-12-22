import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import {
  HARNESS_PLUGINS,
  HarnessCategory,
  type HarnessPluginId,
  type HarnessPluginInfo,
  type HarnessPluginState,
  type HarnessResponse,
} from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { checkedOf } from "./form-helpers";
import { EconomyPluginForm, McpServersPluginForm, MemoryPluginForm, EnvironmentPluginForm, NetworkPluginForm, LimitsPluginForm, SandboxPluginForm, SessionPluginForm, UsagePluginForm, VerifyPluginForm } from "./plugin-forms";

/** A category of the editor with its plugins. */
interface Group {
  readonly category: HarnessCategory;
  readonly label: string;
  readonly plugins: readonly { readonly info: HarnessPluginInfo; readonly state: HarnessPluginState }[];
}

/**
 * Harness editor: everything the agents of a project work with is a plugin. Here owners and admins switch the plugins on
 * and off and configure them. Changes apply to jobs that start afterwards (including waiting jobs).
 */
@Component({
  selector: "orca-harness-editor",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EconomyPluginForm, UsagePluginForm, SessionPluginForm, VerifyPluginForm, LimitsPluginForm, SandboxPluginForm, NetworkPluginForm, MemoryPluginForm, McpServersPluginForm, EnvironmentPluginForm],
  template: `
    <section class="stack" aria-labelledby="harness-heading" data-testid="harness-editor">
      <div>
        <h2 id="harness-heading">{{ t("harness.editor.heading") }}</h2>
        <p class="hint">{{ t("harness.editor.intro") }}</p>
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
                  <strong>{{ pluginTitle(entry.info.id) }}</strong>
                  @if (entry.info.clis === "claude") {
                    <span class="badge">{{ t("harness.editor.claudeOnly") }}</span>
                  }
                </div>
                <label class="switch">
                  <input
                    type="checkbox"
                    role="switch"
                    [checked]="entry.state.enabled"
                    [disabled]="busy() === entry.info.id"
                    [attr.aria-label]="t('harness.editor.toggleLabel', { title: pluginTitle(entry.info.id) })"
                    [attr.data-testid]="'plugin-toggle-' + entry.info.id"
                    (change)="toggle(entry.info.id, checked($event))"
                  />
                  <span>{{ entry.state.enabled ? t("harness.editor.on") : t("harness.editor.off") }}</span>
                </label>
              </header>
              <p class="hint">{{ pluginSummary(entry.info.id) }}</p>
              @if (entry.state.enabled) {
                @if (entry.state.id === "usage") {
                  <orca-usage-form [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
                }
                @if (entry.state.id === "session") {
                  <orca-session-form [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
                }
                @if (entry.state.id === "economy") {
                  <orca-economy-form [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
                }
                @if (entry.state.id === "verify") {
                  <orca-verify-form [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
                }
                @if (entry.state.id === "limits") {
                  <orca-limits-form [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
                }
                @if (entry.state.id === "sandbox") {
                  <orca-sandbox-form [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
                }
                @if (entry.state.id === "network") {
                  <orca-network-form [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
                }
                @if (entry.state.id === "memory") {
                  <orca-memory-form [scope]="{ workspaceId: workspaceId(), projectId: projectId() }" [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
                }
                @if (entry.state.id === "mcp-servers") {
                  <orca-mcp-servers-form [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
                }
                @if (entry.state.id === "environment") {
                  <orca-environment-form [config]="entry.state.config" [saving]="busy() === entry.info.id" [error]="formError(entry.info.id)" (saved)="save(entry.info.id, $event)" />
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
  protected readonly t = t;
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
      label: categoryLabel(category),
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
          this.loadError.set(apiErrorMessage(error, t("harness.editor.loadFailed")));
        },
      });
  }

  /** Whether the plugin has a form (otherwise the card shows errors of the switch itself). */
  protected pluginTitle(id: HarnessPluginId): string {
    return pluginTitle(id);
  }

  protected pluginSummary(id: HarnessPluginId): string {
    return pluginSummary(id);
  }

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
          this.error.set(apiErrorMessage(error, t("harness.editor.saveFailed")));
          // The switch jumps back: the server state wins.
          this.plugins.update((current) => [...current]);
        },
      });
  }
}

function categoryLabel(category: HarnessCategory): string {
  switch (category) {
    case "tools":
      return t("harness.categories.tools");
    case "run":
      return t("harness.categories.run");
    case "safety":
      return t("harness.categories.safety");
  }
}

function pluginTitle(id: HarnessPluginId): string {
  switch (id) {
    case "scratchpad":
      return t("harness.plugins.scratchpad.title");
    case "board":
      return t("harness.plugins.board.title");
    case "browser":
      return t("harness.plugins.browser.title");
    case "mcp-servers":
      return t("harness.plugins.mcpServers.title");
    case "environment":
      return t("harness.plugins.environment.title");
    case "verify":
      return t("harness.plugins.verify.title");
    case "session":
      return t("harness.plugins.session.title");
    case "memory":
      return t("harness.plugins.memory.title");
    case "usage":
      return t("harness.plugins.usage.title");
    case "network":
      return t("harness.plugins.network.title");
    case "sandbox":
      return t("harness.plugins.sandbox.title");
    case "limits":
      return t("harness.plugins.limits.title");
    case "economy":
      return t("harness.plugins.economy.title");
  }
}

function pluginSummary(id: HarnessPluginId): string {
  switch (id) {
    case "scratchpad":
      return t("harness.plugins.scratchpad.summary");
    case "board":
      return t("harness.plugins.board.summary");
    case "browser":
      return t("harness.plugins.browser.summary");
    case "mcp-servers":
      return t("harness.plugins.mcpServers.summary");
    case "environment":
      return t("harness.plugins.environment.summary");
    case "verify":
      return t("harness.plugins.verify.summary");
    case "session":
      return t("harness.plugins.session.summary");
    case "memory":
      return t("harness.plugins.memory.summary");
    case "usage":
      return t("harness.plugins.usage.summary");
    case "network":
      return t("harness.plugins.network.summary");
    case "sandbox":
      return t("harness.plugins.sandbox.summary");
    case "limits":
      return t("harness.plugins.limits.summary");
    case "economy":
      return t("harness.plugins.economy.summary");
  }
}
