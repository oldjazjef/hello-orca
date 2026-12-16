import { ChangeDetectionStrategy, Component, computed, Directive, effect, input, output, signal, untracked } from "@angular/core";
import { type CustomMcpServer, type EnvVariable, MEMORY_MAX_CHARS, NETWORK_ALLOW_MAX, NETWORK_DEFAULT_ALLOW, type ScheduleEntry, VERIFY_MAX_REPAIR_ROUNDS } from "@orca/protocol";
import type { HarnessConfigInputs, HarnessConfigs } from "@orca/protocol";
import { t } from "../i18n/i18n";
import { checkedOf, linesOf, numberOrNull, textOf } from "./form-helpers";

// The forms of the plugins in the harness editor. Each gets the stored configuration, keeps changes locally and emits the
// new configuration on save; the server validates it (the same Zod schemas as in the protocol).

const FORM_STYLES = `
  :host {
    display: grid;
    gap: calc(var(--spacing) * 3);
  }
  .row {
    display: grid;
    gap: calc(var(--spacing) * 2);
    grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
    align-items: end;
  }
  .item {
    display: grid;
    gap: calc(var(--spacing) * 2);
    padding: calc(var(--spacing) * 3);
    border: var(--border-width) solid var(--border);
    border-radius: var(--control-radius);
    background: var(--background);
  }
  label {
    display: grid;
    gap: calc(var(--spacing) * 1);
    font-weight: 500;
  }
  label.checkbox {
    display: flex;
    align-items: center;
    gap: calc(var(--spacing) * 2);
    font-weight: 400;
  }
  textarea {
    min-block-size: 5rem;
    font-family: var(--font-mono, monospace);
  }
  .actions {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: calc(var(--spacing) * 3);
  }
`;

/** Shared inputs of the forms. */
@Directive()
abstract class PluginForm {
  protected readonly t = t;
  readonly saving = input(false);
  readonly error = input<string | null>(null);
}

@Component({
  selector: "orca-usage-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      <label>
        {{ t("harness.usage.limitLabel") }}
        <input type="text" inputmode="decimal" [value]="limit()" (input)="limit.set(text($event))" [placeholder]="t('harness.usage.limitPlaceholder')" data-testid="usage-limit-input" />
      </label>
      <p class="hint">{{ t("harness.usage.hint") }}</p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">{{ t("harness.form.save") }}</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: FORM_STYLES,
})
export class UsagePluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["usage"]>();
  readonly saved = output<HarnessConfigInputs["usage"]>();
  protected readonly limit = signal("");
  protected readonly text = textOf;

  constructor() {
    super();
    effect(() => {
      const value = this.config().maxCostUsdPerJob;
      untracked(() => {
        this.limit.set(value === null ? "" : String(value));
      });
    });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.saved.emit({ maxCostUsdPerJob: numberOrNull(this.limit()) });
  }
}

@Component({
  selector: "orca-session-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      <label class="checkbox"><input type="checkbox" [checked]="onRetry()" (change)="onRetry.set(checked($event))" data-testid="session-retry" /> {{ t("harness.session.onRetry") }}</label>
      <label class="checkbox"><input type="checkbox" [checked]="onFollowUp()" (change)="onFollowUp.set(checked($event))" data-testid="session-follow-up" /> {{ t("harness.session.onFollowUp") }}</label>
      <p class="hint">{{ t("harness.session.hint") }}</p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">{{ t("harness.form.save") }}</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: FORM_STYLES,
})
export class SessionPluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["session"]>();
  readonly saved = output<HarnessConfigInputs["session"]>();
  protected readonly onRetry = signal(true);
  protected readonly onFollowUp = signal(true);
  protected readonly checked = checkedOf;

  constructor() {
    super();
    effect(() => {
      const value = this.config();
      untracked(() => {
        this.onRetry.set(value.onRetry);
        this.onFollowUp.set(value.onFollowUp);
      });
    });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.saved.emit({ onRetry: this.onRetry(), onFollowUp: this.onFollowUp() });
  }
}

@Component({
  selector: "orca-verify-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      <label>
        {{ t("harness.verify.command") }}
        <input type="text" [value]="command()" (input)="command.set(text($event))" [placeholder]="t('harness.verify.commandPlaceholder')" autocomplete="off" data-testid="verify-command" />
      </label>
      <label class="checkbox"><input type="checkbox" [checked]="autoDetect()" (change)="autoDetect.set(checked($event))" data-testid="verify-auto" /> {{ t("harness.verify.autoDetect") }}</label>
      <div class="row">
        <label>
          {{ t("harness.verify.rounds") }}
          <input type="number" min="0" [max]="maxRounds" [value]="rounds()" (input)="rounds.set(text($event))" data-testid="verify-rounds" />
        </label>
        <label>
          {{ t("harness.verify.timeout") }}
          <input type="number" min="30" max="3600" [value]="timeout()" (input)="timeout.set(text($event))" data-testid="verify-timeout" />
        </label>
      </div>
      <label class="checkbox"><input type="checkbox" [checked]="failIfRed()" (change)="failIfRed.set(checked($event))" data-testid="verify-fail" /> {{ t("harness.verify.failIfRed") }}</label>
      <p class="hint">{{ t("harness.verify.hint") }}</p>
      <p class="hint">{{ t("harness.verify.detected") }}</p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">{{ t("harness.form.save") }}</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: FORM_STYLES,
})
export class VerifyPluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["verify"]>();
  readonly saved = output<HarnessConfigInputs["verify"]>();
  protected readonly maxRounds = VERIFY_MAX_REPAIR_ROUNDS;
  protected readonly command = signal("");
  protected readonly autoDetect = signal(true);
  protected readonly rounds = signal("2");
  protected readonly timeout = signal("600");
  protected readonly failIfRed = signal(false);
  protected readonly text = textOf;
  protected readonly checked = checkedOf;

  constructor() {
    super();
    effect(() => {
      const value = this.config();
      untracked(() => {
        this.command.set(value.command ?? "");
        this.autoDetect.set(value.autoDetect);
        this.rounds.set(String(value.maxRepairRounds));
        this.timeout.set(String(value.timeoutSec));
        this.failIfRed.set(value.failIfRed);
      });
    });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    const command = this.command().trim();
    this.saved.emit({
      command: command === "" ? null : command,
      autoDetect: this.autoDetect(),
      maxRepairRounds: numberOrNull(this.rounds()) ?? 0,
      timeoutSec: numberOrNull(this.timeout()) ?? 600,
      failIfRed: this.failIfRed(),
    });
  }
}

@Component({
  selector: "orca-limits-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      <div class="row">
        <label>
          {{ t("harness.limits.jobs") }}
          <input type="text" inputmode="numeric" [value]="jobs()" (input)="jobs.set(text($event))" [placeholder]="t('harness.limits.empty')" data-testid="limits-jobs" />
        </label>
        <label>
          {{ t("harness.limits.runtime") }}
          <input type="text" inputmode="numeric" [value]="runtime()" (input)="runtime.set(text($event))" [placeholder]="t('harness.limits.empty')" data-testid="limits-runtime" />
        </label>
        <label>
          {{ t("harness.limits.cost") }}
          <input type="text" inputmode="decimal" [value]="cost()" (input)="cost.set(text($event))" [placeholder]="t('harness.limits.empty')" data-testid="limits-cost" />
        </label>
        <label>
          {{ t("harness.limits.tokens") }}
          <input type="text" inputmode="numeric" [value]="tokens()" (input)="tokens.set(text($event))" [placeholder]="t('harness.limits.empty')" data-testid="limits-tokens" />
        </label>
      </div>
      <p class="hint">{{ t("harness.limits.hint") }}</p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">{{ t("harness.form.save") }}</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: FORM_STYLES,
})
export class LimitsPluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["limits"]>();
  readonly saved = output<HarnessConfigInputs["limits"]>();
  protected readonly jobs = signal("");
  protected readonly runtime = signal("");
  protected readonly cost = signal("");
  protected readonly tokens = signal("");
  protected readonly text = textOf;

  constructor() {
    super();
    effect(() => {
      const value = this.config();
      untracked(() => {
        this.jobs.set(value.maxJobs === null ? "" : String(value.maxJobs));
        this.runtime.set(value.maxRuntimeMinutes === null ? "" : String(value.maxRuntimeMinutes));
        this.cost.set(value.maxCostUsd === null ? "" : String(value.maxCostUsd));
        this.tokens.set(value.maxTokens === null ? "" : String(value.maxTokens));
      });
    });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.saved.emit({
      maxJobs: numberOrNull(this.jobs()),
      maxRuntimeMinutes: numberOrNull(this.runtime()),
      maxCostUsd: numberOrNull(this.cost()),
      maxTokens: numberOrNull(this.tokens()),
    });
  }
}

@Component({
  selector: "orca-sandbox-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      <div class="row">
        <label>
          {{ t("harness.sandbox.cpus") }}
          <input type="text" inputmode="decimal" [value]="cpus()" (input)="cpus.set(text($event))" [placeholder]="t('harness.sandbox.cpusPlaceholder')" data-testid="sandbox-cpus" />
        </label>
        <label>
          {{ t("harness.sandbox.memory") }}
          <input type="text" inputmode="numeric" [value]="memory()" (input)="memory.set(text($event))" [placeholder]="t('harness.sandbox.memoryPlaceholder')" data-testid="sandbox-memory" />
        </label>
        <label>
          {{ t("harness.sandbox.pids") }}
          <input type="text" inputmode="numeric" [value]="pids()" (input)="pids.set(text($event))" [placeholder]="t('harness.sandbox.pidsPlaceholder')" data-testid="sandbox-pids" />
        </label>
      </div>
      <p class="hint">{{ t("harness.sandbox.hint") }}</p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">{{ t("harness.form.save") }}</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: FORM_STYLES,
})
export class SandboxPluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["sandbox"]>();
  readonly saved = output<HarnessConfigInputs["sandbox"]>();
  protected readonly cpus = signal("");
  protected readonly memory = signal("");
  protected readonly pids = signal("");
  protected readonly text = textOf;

  constructor() {
    super();
    effect(() => {
      const value = this.config();
      untracked(() => {
        this.cpus.set(value.cpus === null ? "" : String(value.cpus));
        this.memory.set(value.memoryMb === null ? "" : String(value.memoryMb));
        this.pids.set(value.pidsLimit === null ? "" : String(value.pidsLimit));
      });
    });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.saved.emit({ cpus: numberOrNull(this.cpus()), memoryMb: numberOrNull(this.memory()), pidsLimit: numberOrNull(this.pids()) });
  }
}

@Component({
  selector: "orca-network-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      <label>
        {{ t("harness.network.hosts") }}
        <textarea rows="5" [value]="hosts()" (input)="hosts.set(text($event))" placeholder="api.example.com&#10;*.cdn.example.org" data-testid="network-allow"></textarea>
      </label>
      <p class="hint">
        {{ t("harness.network.hint", { max }) }}
      </p>
      <details>
        <summary>{{ t("harness.network.builtIn", { count: defaults.length }) }}</summary>
        <ul class="defaults" data-testid="network-defaults">
          @for (host of defaults; track host) {
            <li>
              <code>{{ host }}</code>
            </li>
          }
        </ul>
      </details>
      <p class="hint">
        {{ t("harness.network.info") }}
      </p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">{{ t("harness.form.save") }}</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: [
    FORM_STYLES,
    `
      .defaults {
        columns: 2 14rem;
        margin: calc(var(--spacing) * 2) 0 0;
        padding-inline-start: calc(var(--spacing) * 5);
        font-size: var(--text-sm);
      }
    `,
  ],
})
export class NetworkPluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["network"]>();
  readonly saved = output<HarnessConfigInputs["network"]>();
  protected readonly hosts = signal("");
  protected readonly text = textOf;
  protected readonly defaults = NETWORK_DEFAULT_ALLOW;
  protected readonly max = NETWORK_ALLOW_MAX;

  constructor() {
    super();
    effect(() => {
      const value = this.config();
      untracked(() => {
        this.hosts.set(value.allow.join("\n"));
      });
    });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.saved.emit({ allow: linesOf(this.hosts()) });
  }
}

@Component({
  selector: "orca-memory-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      <label>
        {{ t("harness.memory.label") }}
        <textarea rows="10" [value]="body()" (input)="body.set(text($event))" [placeholder]="t('harness.memory.placeholder')" data-testid="memory-text"></textarea>
      </label>
      <p class="hint">{{ t("harness.memory.hint", { count: body().length, max }) }}</p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">{{ t("harness.form.save") }}</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: FORM_STYLES,
})
export class MemoryPluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["memory"]>();
  readonly saved = output<HarnessConfigInputs["memory"]>();
  protected readonly body = signal("");
  protected readonly max = MEMORY_MAX_CHARS;
  protected readonly text = textOf;

  constructor() {
    super();
    effect(() => {
      const value = this.config().text;
      untracked(() => {
        this.body.set(value);
      });
    });
  }

  protected submit(event: Event): void {
    event.preventDefault();
    this.saved.emit({ text: this.body() });
  }
}

/** A row in the MCP servers form: arguments and environment as text, one entry per line. */
interface McpRow {
  name: string;
  command: string;
  argsText: string;
  envText: string;
  enabled: boolean;
}

@Component({
  selector: "orca-mcp-servers-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      @for (row of rows(); track $index; let index = $index) {
        <div class="item" [attr.data-testid]="'mcp-row-' + index">
          <div class="row">
            <label>
              {{ t("harness.form.name") }}
              <input type="text" [value]="row.name" (input)="edit(index, 'name', text($event))" placeholder="sentry" autocomplete="off" data-testid="mcp-name" />
            </label>
            <label>
              {{ t("harness.mcp.command") }}
              <input type="text" [value]="row.command" (input)="edit(index, 'command', text($event))" placeholder="npx" autocomplete="off" data-testid="mcp-command" />
            </label>
          </div>
          <label>
            {{ t("harness.mcp.args") }}
            <textarea rows="3" [value]="row.argsText" (input)="edit(index, 'argsText', text($event))" placeholder="-y&#10;@sentry/mcp-server" data-testid="mcp-args"></textarea>
          </label>
          <label>
            {{ t("harness.mcp.env", { placeholder: variableRef }) }}
            <textarea rows="2" [value]="row.envText" (input)="edit(index, 'envText', text($event))" placeholder="SENTRY_AUTH_TOKEN=&#36;&#123;SENTRY_TOKEN&#125;" data-testid="mcp-env"></textarea>
          </label>
          <div class="actions">
            <label class="checkbox"><input type="checkbox" [checked]="row.enabled" (change)="editEnabled(index, checked($event))" /> {{ t("harness.form.enabled") }}</label>
            <button type="button" class="btn btn-sm" (click)="remove(index)" data-testid="mcp-remove">{{ t("harness.form.remove") }}</button>
          </div>
        </div>
      }
      <div class="actions">
        <button type="button" class="btn btn-sm" (click)="add()" data-testid="mcp-add">{{ t("harness.mcp.add") }}</button>
      </div>
      <p class="hint">{{ t("harness.mcp.hint", { placeholder: variableRef }) }}</p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">{{ t("harness.form.save") }}</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: FORM_STYLES,
})
export class McpServersPluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["mcp-servers"]>();
  readonly saved = output<HarnessConfigInputs["mcp-servers"]>();
  protected readonly variableRef = "${NAME}";
  protected readonly rows = signal<McpRow[]>([]);
  protected readonly text = textOf;
  protected readonly checked = checkedOf;

  constructor() {
    super();
    effect(() => {
      const servers = this.config().servers;
      untracked(() => {
        this.rows.set(
          servers.map((server) => ({
            name: server.name,
            command: server.command,
            argsText: server.args.join("\n"),
            envText: Object.entries(server.env)
              .map(([key, value]) => `${key}=${value}`)
              .join("\n"),
            enabled: server.enabled,
          })),
        );
      });
    });
  }

  protected add(): void {
    this.rows.update((rows) => [...rows, { name: "", command: "", argsText: "", envText: "", enabled: true }]);
  }

  protected remove(index: number): void {
    this.rows.update((rows) => rows.filter((_row, position) => position !== index));
  }

  protected edit(index: number, field: "name" | "command" | "argsText" | "envText", value: string): void {
    this.rows.update((rows) => rows.map((row, position) => (position === index ? { ...row, [field]: value } : row)));
  }

  protected editEnabled(index: number, enabled: boolean): void {
    this.rows.update((rows) => rows.map((row, position) => (position === index ? { ...row, enabled } : row)));
  }

  protected submit(event: Event): void {
    event.preventDefault();
    const servers: CustomMcpServer[] = this.rows().map((row) => ({
      name: row.name.trim(),
      command: row.command.trim(),
      args: row.argsText.split("\n").filter((line) => line.trim() !== ""),
      env: Object.fromEntries(
        linesOf(row.envText).map((line) => {
          const at = line.indexOf("=");
          return at < 0 ? [line, ""] : [line.slice(0, at).trim(), line.slice(at + 1)];
        }),
      ),
      enabled: row.enabled,
    }));
    this.saved.emit({ servers });
  }
}

/** A variable in the form; `stored` means the server holds a secret for it that never comes back. */
interface EnvRow {
  name: string;
  value: string;
  secret: boolean;
  stored: boolean;
}

@Component({
  selector: "orca-environment-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      @for (row of rows(); track $index; let index = $index) {
        <div class="item" [attr.data-testid]="'env-row-' + index">
          <div class="row">
            <label>
              {{ t("harness.form.name") }}
              <input type="text" [value]="row.name" (input)="edit(index, 'name', text($event))" placeholder="STRIPE_TEST_KEY" autocomplete="off" data-testid="env-name" />
            </label>
            <label>
              {{ t("harness.environment.value") }}
              <input
                [type]="row.secret ? 'password' : 'text'"
                [value]="row.value"
                (input)="edit(index, 'value', text($event))"
                [placeholder]="row.secret && row.stored ? t('harness.environment.storedPlaceholder') : ''"
                autocomplete="off"
                data-testid="env-value"
              />
            </label>
          </div>
          <div class="actions">
            <label class="checkbox"><input type="checkbox" [checked]="row.secret" (change)="editSecret(index, checked($event))" data-testid="env-secret" /> {{ t("harness.environment.secret") }}</label>
            <button type="button" class="btn btn-sm" (click)="remove(index)" data-testid="env-remove">{{ t("harness.form.remove") }}</button>
          </div>
        </div>
      }
      <div class="actions">
        <button type="button" class="btn btn-sm" (click)="add()" data-testid="env-add">{{ t("harness.environment.add") }}</button>
      </div>
      <p class="hint">{{ t("harness.environment.hint") }}</p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">{{ t("harness.form.save") }}</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: FORM_STYLES,
})
export class EnvironmentPluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["environment"]>();
  readonly saved = output<HarnessConfigInputs["environment"]>();
  protected readonly rows = signal<EnvRow[]>([]);
  protected readonly text = textOf;
  protected readonly checked = checkedOf;

  constructor() {
    super();
    effect(() => {
      const variables = this.config().variables;
      untracked(() => {
        this.rows.set(variables.map((variable) => ({ name: variable.name, value: variable.value, secret: variable.secret, stored: variable.secret })));
      });
    });
  }

  protected add(): void {
    this.rows.update((rows) => [...rows, { name: "", value: "", secret: true, stored: false }]);
  }

  protected remove(index: number): void {
    this.rows.update((rows) => rows.filter((_row, position) => position !== index));
  }

  protected edit(index: number, field: "name" | "value", value: string): void {
    this.rows.update((rows) => rows.map((row, position) => (position === index ? { ...row, [field]: value } : row)));
  }

  protected editSecret(index: number, secret: boolean): void {
    this.rows.update((rows) => rows.map((row, position) => (position === index ? { ...row, secret } : row)));
  }

  protected submit(event: Event): void {
    event.preventDefault();
    const variables: EnvVariable[] = this.rows().map((row) => ({ name: row.name.trim(), value: row.value, secret: row.secret }));
    this.saved.emit({ variables });
  }
}

/** Names of the weekdays in the active language, Sunday first (like `Date.getDay()`). */
function weekdayNames(): readonly string[] {
  return [
    t("harness.schedule.weekdays.sunday"),
    t("harness.schedule.weekdays.monday"),
    t("harness.schedule.weekdays.tuesday"),
    t("harness.schedule.weekdays.wednesday"),
    t("harness.schedule.weekdays.thursday"),
    t("harness.schedule.weekdays.friday"),
    t("harness.schedule.weekdays.saturday"),
  ];
}

interface ScheduleRow {
  id: string;
  title: string;
  target: string;
  instruction: string;
  every: "hour" | "day" | "week";
  weekday: number;
  hour: string;
  minute: string;
  timezone: string;
  enabled: boolean;
}

function newId(): string {
  return `job-${Math.random().toString(36).slice(2, 8)}`;
}

@Component({
  selector: "orca-schedule-form",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <form class="stack" (submit)="submit($event)">
      @for (row of rows(); track row.id; let index = $index) {
        <div class="item" [attr.data-testid]="'schedule-row-' + index">
          <div class="row">
            <label>
              {{ t("harness.schedule.title") }}
              <input type="text" [value]="row.title" (input)="edit(index, 'title', text($event))" [placeholder]="t('harness.schedule.titlePlaceholder')" data-testid="schedule-title" />
            </label>
            <label>
              {{ t("harness.schedule.target") }}
              <input type="text" [value]="row.target" (input)="edit(index, 'target', text($event))" placeholder="dev" autocomplete="off" data-testid="schedule-target" />
            </label>
          </div>
          <label>
            {{ t("harness.schedule.instruction") }}
            <textarea rows="3" [value]="row.instruction" (input)="edit(index, 'instruction', text($event))" [placeholder]="t('harness.schedule.instructionPlaceholder')" data-testid="schedule-instruction"></textarea>
          </label>
          <div class="row">
            <label>
              {{ t("harness.schedule.every") }}
              <select [value]="row.every" (change)="editEvery(index, text($event))" data-testid="schedule-every">
                <option value="hour" [selected]="row.every === 'hour'">{{ t("harness.schedule.hourly") }}</option>
                <option value="day" [selected]="row.every === 'day'">{{ t("harness.schedule.daily") }}</option>
                <option value="week" [selected]="row.every === 'week'">{{ t("harness.schedule.weekly") }}</option>
              </select>
            </label>
            @if (row.every === "week") {
              <label>
                {{ t("harness.schedule.weekday") }}
                <select [value]="row.weekday" (change)="edit(index, 'weekday', text($event))" data-testid="schedule-weekday">
                  @for (name of weekdays(); track $index; let day = $index) {
                    <option [value]="day" [selected]="row.weekday === day">{{ name }}</option>
                  }
                </select>
              </label>
            }
            @if (row.every !== "hour") {
              <label>
                {{ t("harness.schedule.hour") }}
                <input type="number" min="0" max="23" [value]="row.hour" (input)="edit(index, 'hour', text($event))" data-testid="schedule-hour" />
              </label>
            }
            <label>
              {{ t("harness.schedule.minute") }}
              <input type="number" min="0" max="59" [value]="row.minute" (input)="edit(index, 'minute', text($event))" data-testid="schedule-minute" />
            </label>
            <label>
              {{ t("harness.schedule.timezone") }}
              <input type="text" [value]="row.timezone" (input)="edit(index, 'timezone', text($event))" data-testid="schedule-timezone" />
            </label>
          </div>
          <div class="actions">
            <label class="checkbox"><input type="checkbox" [checked]="row.enabled" (change)="editEnabled(index, checked($event))" /> {{ t("harness.form.enabled") }}</label>
            <button type="button" class="btn btn-sm" (click)="remove(index)" data-testid="schedule-remove">{{ t("harness.form.remove") }}</button>
          </div>
        </div>
      }
      <div class="actions">
        <button type="button" class="btn btn-sm" (click)="add()" data-testid="schedule-add">{{ t("harness.schedule.add") }}</button>
      </div>
      <p class="hint">{{ t("harness.schedule.hint") }}</p>
      <div class="actions">
        <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="plugin-save">{{ t("harness.form.save") }}</button>
        @if (error(); as message) {
          <span class="field-error" role="alert" data-testid="plugin-error">{{ message }}</span>
        }
      </div>
    </form>
  `,
  styles: FORM_STYLES,
})
export class SchedulePluginForm extends PluginForm {
  readonly config = input.required<HarnessConfigs["schedule"]>();
  readonly saved = output<HarnessConfigInputs["schedule"]>();
  protected readonly rows = signal<ScheduleRow[]>([]);
  protected readonly weekdays = computed(() => weekdayNames());
  protected readonly text = textOf;
  protected readonly checked = checkedOf;

  constructor() {
    super();
    effect(() => {
      const entries = this.config().entries;
      untracked(() => {
        this.rows.set(entries.map(toRow));
      });
    });
  }

  protected add(): void {
    this.rows.update((rows) => [
      ...rows,
      { id: newId(), title: "", target: "", instruction: "", every: "day", weekday: 1, hour: "3", minute: "0", timezone: "Europe/Zurich", enabled: true },
    ]);
  }

  protected remove(index: number): void {
    this.rows.update((rows) => rows.filter((_row, position) => position !== index));
  }

  protected edit(index: number, field: "title" | "target" | "instruction" | "hour" | "minute" | "timezone" | "weekday", value: string): void {
    this.rows.update((rows) => rows.map((row, position) => (position === index ? { ...row, [field]: field === "weekday" ? Number(value) : value } : row)));
  }

  protected editEvery(index: number, value: string): void {
    const every = value === "hour" || value === "week" ? value : "day";
    this.rows.update((rows) => rows.map((row, position) => (position === index ? { ...row, every } : row)));
  }

  protected editEnabled(index: number, enabled: boolean): void {
    this.rows.update((rows) => rows.map((row, position) => (position === index ? { ...row, enabled } : row)));
  }

  protected submit(event: Event): void {
    event.preventDefault();
    const entries: ScheduleEntry[] = this.rows().map((row) => {
      const minute = numberOrNull(row.minute) ?? 0;
      const hour = numberOrNull(row.hour) ?? 0;
      const repeat: ScheduleEntry["repeat"] = row.every === "hour" ? { every: "hour", minute } : row.every === "day" ? { every: "day", hour, minute } : { every: "week", weekday: row.weekday, hour, minute };
      return { id: row.id, title: row.title.trim(), instruction: row.instruction.trim(), target: row.target.trim().replace(/^@/, ""), repeat, timezone: row.timezone.trim(), enabled: row.enabled };
    });
    this.saved.emit({ entries });
  }
}

function toRow(entry: ScheduleEntry): ScheduleRow {
  const { repeat } = entry;
  return {
    id: entry.id,
    title: entry.title,
    target: entry.target,
    instruction: entry.instruction,
    every: repeat.every,
    weekday: repeat.every === "week" ? repeat.weekday : 1,
    hour: repeat.every === "hour" ? "3" : String(repeat.hour),
    minute: String(repeat.minute),
    timezone: entry.timezone,
    enabled: entry.enabled,
  };
}

/** All forms the editor includes. */
export const PLUGIN_FORMS = [UsagePluginForm, SessionPluginForm, VerifyPluginForm, SandboxPluginForm, NetworkPluginForm, MemoryPluginForm, McpServersPluginForm, EnvironmentPluginForm, SchedulePluginForm] as const;
