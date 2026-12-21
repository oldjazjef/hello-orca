import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, type OnInit, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideBlocks, lucideBookOpen, lucideFolderTree, lucideGem, lucideGlobe, lucideHardDrive, lucideNotebook, lucidePlug, lucideSquareKanban } from "@ng-icons/lucide";
import {
  type ConnectorInfo,
  type ConnectorSource,
  connectorAllowedHosts,
  type ConnectorNetworkMode,
  type CreateKnowledgeSourceRequestInput,
  DEFAULT_KNOWLEDGE_SOURCE_LIMITS,
  type KnowledgeSourceListResponse,
  type KnowledgeSourceSaved,
  KNOWLEDGE_SOURCE_NAME_MAX,
  MAX_CHARS_PER_DAY_LIMIT,
  MAX_DOCUMENTS_PER_SYNC_LIMIT,
  MAX_EXTRACTION_JOBS_PER_DAY_LIMIT,
  type UpdateKnowledgeSourceRequest,
} from "@orca/protocol";
import type { Observable } from "rxjs";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { Dialog } from "../ui/dialog";
import { Pill } from "../ui/pill";
import { ConnectorFields } from "./knowledge-source-fields";
import { KnowledgeConnectorsApi } from "./knowledge-connectors-api";
import {
  connectorIcon,
  connectorOf,
  limitsOf,
  missingRequired,
  needsHostFolder,
  originLabel,
  secretsPayload,
  type SettingsDraft,
  settingsDraft,
  settingsPayload,
  stepLabel,
} from "./knowledge-source-model";
import { KnowledgeSourceSchedule, type SourceScheduleValue } from "./knowledge-source-schedule";

type StepId = "connector" | "settings" | "host" | "schedule" | "limits" | "test";

const STEPS: readonly StepId[] = ["connector", "settings", "host", "schedule", "limits", "test"];
const MAX_LIMITS = { maxDocumentsPerSync: MAX_DOCUMENTS_PER_SYNC_LIMIT, maxExtractionJobsPerDay: MAX_EXTRACTION_JOBS_PER_DAY_LIMIT, maxCharsPerDay: MAX_CHARS_PER_DAY_LIMIT };

interface TestState {
  readonly status: "idle" | "running" | "ok" | "failed";
  readonly message: string | null;
}

/**
 * Add or edit a source. Adding is a wizard: connector → settings (generated from the manifest) → host and network → schedule →
 * cost limits → test and save. "Test connection" saves the source switched off first (a test runs on the host with the saved
 * settings), "Save" then switches it on. Editing shows the same sections on one page.
 */
@Component({
  selector: "orca-knowledge-source-dialog",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Dialog, Pill, ConnectorFields, KnowledgeSourceSchedule, NgIcon],
  providers: [provideIcons({ lucideBlocks, lucideBookOpen, lucideFolderTree, lucideGem, lucideGlobe, lucideHardDrive, lucideNotebook, lucidePlug, lucideSquareKanban })],
  template: `
    <orca-dialog [heading]="mode() === 'create' ? t('knowledge.connectors.dialog.addHeading') : t('knowledge.connectors.dialog.editHeading', { name: source()?.name ?? '' })" [wide]="true" (closed)="close()">
      <form class="form" (submit)="$event.preventDefault(); submit()" data-testid="source-dialog">
        @if (mode() === "create") {
          <ol class="steps" [attr.aria-label]="t('knowledge.connectors.dialog.stepsLabel')" data-testid="source-steps">
            @for (id of steps; track id; let index = $index) {
              <li [class.current]="index === step()" [class.done]="index < step()" [attr.aria-current]="index === step() ? 'step' : null">
                <span class="num">{{ index + 1 }}</span>
                <span class="step-label">{{ stepText(id) }}</span>
              </li>
            }
          </ol>
        }

        @if (show("connector")) {
          <fieldset class="group">
            <legend>{{ t("knowledge.connectors.dialog.chooseConnector") }}</legend>
            <div class="connectors" role="radiogroup" [attr.aria-label]="t('knowledge.connectors.dialog.chooseConnector')">
              @for (info of catalog().connectors; track info.manifest.id) {
                <button
                  type="button"
                  role="radio"
                  class="connector"
                  [class.selected]="connectorId() === info.manifest.id"
                  [attr.aria-checked]="connectorId() === info.manifest.id"
                  (click)="chooseConnector(info)"
                  [attr.data-testid]="'connector-' + info.manifest.id"
                >
                  <ng-icon class="icon" [name]="icon(info.manifest.id)" aria-hidden="true" />
                  <span class="connector-name">{{ info.manifest.name }}</span>
                  <span class="hint connector-text">{{ info.manifest.description }}</span>
                  @if (info.origin !== "builtin") {
                    <orca-pill variant="purple">{{ origin(info.origin) }}</orca-pill>
                  }
                </button>
              }
            </div>
          </fieldset>
        }

        @if (show("settings") && connector(); as info) {
          <fieldset class="group">
            <legend>{{ info.manifest.name }}</legend>
            <label class="name">
              {{ t("knowledge.connectors.dialog.name") }}
              <input type="text" [value]="name()" [attr.maxlength]="nameMax" (input)="name.set(text($event))" [attr.placeholder]="info.manifest.name" data-testid="source-name" />
            </label>
            <orca-connector-fields
              [fields]="info.manifest.settings"
              [draft]="settings()"
              [savedSecrets]="savedSecrets()"
              [secrets]="secrets()"
              [removed]="removed()"
              [idPrefix]="'source-' + info.manifest.id"
              (settingChange)="setSetting($event.key, $event.value)"
              (secretChange)="setSecret($event.key, $event.value)"
              (secretRemove)="setRemoved($event.key, $event.remove)"
            />
          </fieldset>
        }

        @if (show("host") && connector(); as info) {
          <fieldset class="group">
            <legend>{{ t("knowledge.connectors.dialog.hostHeading") }}</legend>
            <label>
              {{ t("knowledge.connectors.dialog.host") }}
              <select (change)="hostId.set(text($event))" data-testid="source-host">
                <option value="" [selected]="hostId() === ''">{{ t("knowledge.connectors.dialog.hostAny") }}</option>
                @for (host of catalog().hosts; track host.id) {
                  <option [value]="host.id" [selected]="hostId() === host.id" [disabled]="!host.supportsConnectors">{{ hostLabel(host) }}</option>
                }
              </select>
            </label>
            <p class="hint">{{ t("knowledge.connectors.dialog.hostHint") }}</p>
            @if (folderNeedsHost()) {
              <p class="field-error" role="alert" data-testid="source-host-folder">{{ t("knowledge.connectors.dialog.hostFolder") }}</p>
            }

            <div class="network" role="radiogroup" [attr.aria-label]="t('knowledge.connectors.dialog.networkHeading')">
              <span class="legend-text">{{ t("knowledge.connectors.dialog.networkHeading") }}</span>
              <label class="choice">
                <input type="radio" name="network" value="allowlist" [checked]="networkMode() === 'allowlist'" (change)="networkMode.set('allowlist')" data-testid="source-network-allowlist" />
                <span>
                  <strong>{{ t("knowledge.connectors.dialog.networkAllowlist") }}</strong>
                  <span class="hint">
                    @if (allowedHosts().length > 0) {
                      {{ t("knowledge.connectors.dialog.networkAllowlistHint", { hosts: allowedHosts().join(", ") }) }}
                    } @else if (info.manifest.network.hostFields.length === 0 && info.manifest.network.hosts.length === 0) {
                      {{ t("knowledge.connectors.dialog.networkNone") }}
                    } @else {
                      {{ t("knowledge.connectors.dialog.networkAllowlistEmpty") }}
                    }
                  </span>
                </span>
              </label>
              <label class="choice">
                <input type="radio" name="network" value="open" [checked]="networkMode() === 'open'" (change)="networkMode.set('open')" data-testid="source-network-open" />
                <span>
                  <strong>{{ t("knowledge.connectors.dialog.networkOpen") }}</strong>
                  <span class="hint">{{ t("knowledge.connectors.dialog.networkOpenHint") }}</span>
                </span>
              </label>
            </div>
          </fieldset>
        }

        @if (show("schedule") && connector(); as info) {
          <fieldset class="group">
            <legend>{{ t("knowledge.connectors.dialog.scheduleHeading") }}</legend>
            <orca-knowledge-source-schedule [trigger]="initialTrigger" [zone]="initialZone" (valueChange)="schedule.set($event)" />
            @if (info.manifest.webhook) {
              <label class="check">
                <input type="checkbox" [checked]="webhookEnabled()" (change)="webhookEnabled.set(checked($event))" data-testid="source-webhook" />
                {{ t("knowledge.connectors.dialog.webhook") }}
              </label>
              <p class="hint">{{ t("knowledge.connectors.dialog.webhookHint") }}</p>
            }
            @if (mode() === "edit") {
              <label class="check">
                <input type="checkbox" [checked]="enabled()" (change)="enabled.set(checked($event))" data-testid="source-enabled" />
                {{ t("knowledge.connectors.dialog.enabled") }}
              </label>
            }
          </fieldset>
        }

        @if (show("limits")) {
          <fieldset class="group">
            <legend>{{ t("knowledge.connectors.dialog.limitsHeading") }}</legend>
            <p class="hint">{{ t("knowledge.connectors.dialog.limitsHint") }}</p>
            <div class="limits">
              <label>
                {{ t("knowledge.connectors.dialog.maxDocuments") }}
                <input type="number" min="1" [max]="maxLimits.maxDocumentsPerSync" [value]="documentsText()" (input)="documentsText.set(text($event))" data-testid="source-limit-documents" />
              </label>
              <label>
                {{ t("knowledge.connectors.dialog.maxJobs") }}
                <input type="number" min="0" [max]="maxLimits.maxExtractionJobsPerDay" [value]="jobsText()" (input)="jobsText.set(text($event))" data-testid="source-limit-jobs" />
              </label>
              <label>
                {{ t("knowledge.connectors.dialog.maxChars") }}
                <input type="number" min="0" step="1000" [max]="maxLimits.maxCharsPerDay" [value]="charsText()" (input)="charsText.set(text($event))" data-testid="source-limit-chars" />
              </label>
            </div>
            <label>
              {{ t("knowledge.connectors.dialog.agent") }}
              <select (change)="agentId.set(text($event))" data-testid="source-agent">
                <option value="" [selected]="agentId() === ''">{{ t("knowledge.connectors.dialog.agentDefault") }}</option>
                @for (agent of catalog().agents; track agent.id) {
                  <option [value]="agent.id" [selected]="agentId() === agent.id">&#64;{{ agent.handle }} · {{ agent.name }}</option>
                }
              </select>
            </label>
          </fieldset>
        }

        @if (show("test") && connector(); as info) {
          <fieldset class="group">
            <legend>{{ t("knowledge.connectors.dialog.testHeading") }}</legend>
            <dl class="summary">
              <dt>{{ t("knowledge.connectors.dialog.summaryConnector") }}</dt>
              <dd>{{ info.manifest.name }} · {{ name().trim() || info.manifest.name }}</dd>
              <dt>{{ t("knowledge.connectors.dialog.summaryHost") }}</dt>
              <dd>{{ hostName() }}</dd>
              <dt>{{ t("knowledge.connectors.dialog.summarySchedule") }}</dt>
              <dd>{{ schedule().trigger === null ? t("knowledge.connectors.schedule.manual") : scheduleText() }}</dd>
              <dt>{{ t("knowledge.connectors.dialog.summaryLimits") }}</dt>
              <dd>{{ t("knowledge.connectors.dialog.summaryLimitsText", { documents: limits().maxDocumentsPerSync, jobs: limits().maxExtractionJobsPerDay, chars: limits().maxCharsPerDay }) }}</dd>
            </dl>
            <div class="test-row">
              <button type="button" class="btn" [disabled]="busy() || testState().status === 'running'" (click)="test()" data-testid="source-test">
                {{ testState().status === "running" ? t("knowledge.connectors.dialog.testing") : t("knowledge.connectors.dialog.test") }}
              </button>
              @switch (testState().status) {
                @case ("ok") {
                  <span class="test-ok" role="status" data-testid="source-test-ok">{{ testState().message }}</span>
                }
                @case ("failed") {
                  <span class="field-error" role="alert" data-testid="source-test-failed">{{ testState().message }}</span>
                }
                @default {
                  <span class="hint">{{ t("knowledge.connectors.dialog.testHint") }}</span>
                }
              }
            </div>
          </fieldset>
        }

        @if (error(); as message) {
          <p class="field-error" role="alert" data-testid="source-error">{{ message }}</p>
        }
        @if (missing().length > 0 && showMissing()) {
          <p class="field-error" role="alert" data-testid="source-missing">{{ t("knowledge.connectors.dialog.missing", { fields: missing().join(", ") }) }}</p>
        }

        <div class="inline-actions footer">
          @if (mode() === "create" && step() > 0) {
            <button type="button" class="btn" [disabled]="busy()" (click)="back()" data-testid="source-back">{{ t("knowledge.connectors.dialog.back") }}</button>
          }
          <span class="spacer"></span>
          <button type="button" class="btn btn-ghost" (click)="close()">{{ t("knowledge.form.cancel") }}</button>
          @if (mode() === "create" && step() < lastStep) {
            <button type="submit" class="btn btn-primary" data-testid="source-next">{{ t("knowledge.connectors.dialog.next") }}</button>
          } @else {
            <button type="submit" class="btn btn-primary" [disabled]="busy() || !canSave()" data-testid="source-save">{{ busy() ? t("knowledge.connectors.dialog.saving") : t("knowledge.connectors.dialog.save") }}</button>
          }
        </div>
      </form>
    </orca-dialog>
  `,
  styles: `
    .form {
      display: grid;
      gap: calc(var(--spacing) * 5);
    }
    .steps {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2) calc(var(--spacing) * 4);
      margin: 0;
      padding: 0;
      list-style: none;
      font-size: var(--text-sm);
      color: var(--muted-foreground);
    }
    .steps li {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 1.5);
    }
    .num {
      display: inline-grid;
      place-items: center;
      inline-size: 1.4rem;
      block-size: 1.4rem;
      border-radius: 50%;
      border: var(--border-width) solid var(--border);
      font-size: var(--text-xs);
      font-weight: 600;
    }
    .steps .current {
      color: var(--foreground);
      font-weight: 600;
    }
    .steps .current .num {
      border-color: var(--primary);
      background: var(--primary);
      color: var(--primary-foreground);
    }
    .steps .done .num {
      border-color: var(--success-fg);
      color: var(--success-fg);
    }
    .group {
      display: grid;
      gap: calc(var(--spacing) * 4);
      margin: 0;
      padding: 0;
      border: 0;
      min-inline-size: 0;
    }
    .group legend {
      margin-block-end: calc(var(--spacing) * 3);
      padding: 0;
      font-size: var(--text-base);
      font-weight: 600;
    }
    .connectors {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(13rem, 1fr));
      gap: calc(var(--spacing) * 3);
    }
    .connector {
      display: grid;
      justify-items: start;
      align-content: start;
      gap: calc(var(--spacing) * 1.5);
      padding: calc(var(--spacing) * 4);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--card);
      color: var(--card-foreground);
      font: inherit;
      text-align: start;
      cursor: pointer;
    }
    .connector:hover {
      border-color: var(--input);
    }
    .connector.selected {
      border-color: var(--primary);
      box-shadow: 0 0 0 var(--border-width) var(--primary);
    }
    .icon {
      font-size: 1.5rem;
      color: var(--primary);
    }
    .connector-name {
      font-weight: 600;
    }
    .connector-text {
      display: -webkit-box;
      -webkit-line-clamp: 3;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .name,
    label {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
    }
    .check {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .network {
      display: grid;
      gap: calc(var(--spacing) * 2.5);
    }
    .legend-text {
      font-weight: 600;
    }
    .choice {
      display: flex;
      align-items: flex-start;
      gap: calc(var(--spacing) * 2.5);
      padding: calc(var(--spacing) * 3);
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
    }
    .choice span {
      display: grid;
      gap: calc(var(--spacing) * 0.5);
    }
    .choice input {
      margin-block-start: 0.2rem;
    }
    .limits {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
      gap: calc(var(--spacing) * 4);
    }
    .summary {
      display: grid;
      grid-template-columns: max-content minmax(0, 1fr);
      gap: calc(var(--spacing) * 1.5) calc(var(--spacing) * 4);
      margin: 0;
    }
    .summary dt {
      color: var(--muted-foreground);
    }
    .summary dd {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .test-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 3);
    }
    .test-ok {
      color: var(--success-fg);
      font-weight: 600;
    }
    .footer {
      align-items: center;
    }
    .spacer {
      flex: 1;
    }
  `,
})
export class KnowledgeSourceDialog implements OnInit {
  private readonly api = inject(KnowledgeConnectorsApi);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  readonly mode = input<"create" | "edit">("create");
  readonly source = input<ConnectorSource | null>(null);
  readonly catalog = input.required<KnowledgeSourceListResponse>();
  readonly saved = output<KnowledgeSourceSaved>();
  readonly closed = output();

  protected readonly t = t;
  protected readonly steps = STEPS;
  protected readonly lastStep = STEPS.length - 1;
  protected readonly nameMax = KNOWLEDGE_SOURCE_NAME_MAX;
  protected readonly maxLimits = MAX_LIMITS;

  protected readonly step = signal(0);
  protected readonly connectorId = signal("");
  protected readonly name = signal("");
  protected readonly settings = signal<SettingsDraft>({});
  protected readonly secrets = signal<Readonly<Record<string, string>>>({});
  protected readonly removed = signal<readonly string[]>([]);
  protected readonly hostId = signal("");
  protected readonly networkMode = signal<ConnectorNetworkMode>("allowlist");
  protected readonly schedule = signal<SourceScheduleValue>({ trigger: null, timezone: "Europe/Zurich", error: null });
  protected readonly webhookEnabled = signal(false);
  protected readonly enabled = signal(true);
  protected readonly documentsText = signal(String(DEFAULT_KNOWLEDGE_SOURCE_LIMITS.maxDocumentsPerSync));
  protected readonly jobsText = signal(String(DEFAULT_KNOWLEDGE_SOURCE_LIMITS.maxExtractionJobsPerDay));
  protected readonly charsText = signal(String(DEFAULT_KNOWLEDGE_SOURCE_LIMITS.maxCharsPerDay));
  protected readonly agentId = signal("");
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly showMissing = signal(false);
  protected readonly testState = signal<TestState>({ status: "idle", message: null });

  /** The saved schedule the control starts from (the control reports its own changes through `schedule`). */
  protected initialTrigger: ConnectorSource["schedule"] = null;
  protected initialZone = "Europe/Zurich";
  /** The source created by "Test connection" in the wizard (switched off until "Save"), and its webhook token. */
  private draft: { readonly id: string; readonly token: string | null } | null = null;
  private finished = false;

  protected readonly connector = computed<ConnectorInfo | undefined>(() => connectorOf(this.catalog().connectors, this.connectorId()));
  protected readonly savedSecrets = computed(() => this.source()?.secretKeys ?? []);
  protected readonly limits = computed(() => limitsOf({ documents: this.documentsText(), jobs: this.jobsText(), chars: this.charsText() }, DEFAULT_KNOWLEDGE_SOURCE_LIMITS, MAX_LIMITS));
  protected readonly missing = computed(() => {
    const info = this.connector();
    return info === undefined ? [] : missingRequired(info.manifest.settings, this.settings(), this.savedSecrets(), this.secrets(), new Set(this.removed()));
  });
  protected readonly folderNeedsHost = computed(() => {
    const info = this.connector();
    return info !== undefined && this.hostId() === "" && needsHostFolder(info.manifest, this.settings());
  });
  protected readonly allowedHosts = computed(() => {
    const info = this.connector();
    return info === undefined ? [] : connectorAllowedHosts(info.manifest, { ...settingsPayload(info.manifest.settings, this.settings()) });
  });
  protected readonly hostName = computed(() => this.catalog().hosts.find((host) => host.id === this.hostId())?.name ?? t("knowledge.connectors.dialog.hostAny"));
  protected readonly scheduleText = computed(() => {
    const trigger = this.schedule().trigger;
    return trigger === null ? "" : trigger.kind === "interval" ? t("knowledge.connectors.schedule.everyMinutes", { count: trigger.minutes }) : trigger.expression;
  });
  private readonly basicsValid = computed(() => this.connector() !== undefined && this.name().trim() !== "" && this.missing().length === 0 && !this.folderNeedsHost());

  ngOnInit(): void {
    const source = this.source();
    if (source === null) {
      return;
    }
    this.connectorId.set(source.connectorId);
    const info = this.connector();
    this.name.set(source.name);
    this.settings.set(settingsDraft(info?.manifest.settings ?? [], source.settings));
    this.hostId.set(source.hostId ?? "");
    this.networkMode.set(source.networkMode);
    this.initialTrigger = source.schedule;
    this.initialZone = source.timezone;
    this.schedule.set({ trigger: source.schedule, timezone: source.timezone, error: null });
    this.webhookEnabled.set(source.webhookEnabled);
    this.enabled.set(source.enabled);
    this.documentsText.set(String(source.limits.maxDocumentsPerSync));
    this.jobsText.set(String(source.limits.maxExtractionJobsPerDay));
    this.charsText.set(String(source.limits.maxCharsPerDay));
    this.agentId.set(source.extractionAgentId ?? "");
  }

  protected stepText(id: StepId): string {
    return stepLabel(id);
  }

  protected origin(value: "builtin" | "npm" | "github"): string {
    return originLabel(value);
  }

  protected icon(id: string): string {
    return connectorIcon(id);
  }

  protected show(id: StepId): boolean {
    if (this.mode() === "create") {
      return STEPS[this.step()] === id;
    }
    return id !== "connector" && id !== "test";
  }

  protected hostLabel(host: { readonly name: string; readonly online: boolean; readonly supportsConnectors: boolean }): string {
    if (!host.supportsConnectors) {
      return `${host.name} · ${t("knowledge.connectors.dialog.hostTooOld")}`;
    }
    return `${host.name} · ${host.online ? t("knowledge.connectors.dialog.hostOnline") : t("knowledge.connectors.dialog.hostOffline")}`;
  }

  protected text(event: Event): string {
    const target = event.target;
    return target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement ? target.value : "";
  }

  protected checked(event: Event): boolean {
    const target = event.target;
    return target instanceof HTMLInputElement && target.checked;
  }

  protected chooseConnector(info: ConnectorInfo): void {
    if (this.connectorId() !== info.manifest.id) {
      this.connectorId.set(info.manifest.id);
      this.settings.set(settingsDraft(info.manifest.settings));
      this.secrets.set({});
      this.removed.set([]);
      this.name.set(info.manifest.name);
      this.webhookEnabled.set(false);
    }
  }

  protected setSetting(key: string, value: string | boolean): void {
    this.settings.update((current) => ({ ...current, [key]: value }));
  }

  protected setSecret(key: string, value: string | null): void {
    this.secrets.update((current) => {
      const others = Object.fromEntries(Object.entries(current).filter(([other]) => other !== key));
      return value === null ? others : { ...others, [key]: value };
    });
  }

  protected setRemoved(key: string, remove: boolean): void {
    this.removed.update((current) => (remove ? [...new Set([...current, key])] : current.filter((entry) => entry !== key)));
  }

  protected canNext(): boolean {
    switch (STEPS[this.step()]) {
      case "connector":
        return this.connector() !== undefined;
      case "settings":
        return this.name().trim() !== "" && this.missing().length === 0;
      case "host":
        return !this.folderNeedsHost();
      case "schedule":
        return this.schedule().error === null;
      default:
        return true;
    }
  }

  protected canSave(): boolean {
    return this.basicsValid() && this.schedule().error === null;
  }

  protected back(): void {
    this.step.update((value) => Math.max(0, value - 1));
    this.error.set(null);
  }

  protected submit(): void {
    if (this.mode() === "create" && this.step() < this.lastStep) {
      if (this.canNext()) {
        this.step.update((value) => value + 1);
        this.error.set(null);
        this.showMissing.set(false);
      } else {
        this.showMissing.set(true);
      }
      return;
    }
    if (!this.canSave()) {
      this.showMissing.set(true);
      return;
    }
    this.save();
  }

  private createRequest(enabled: boolean): CreateKnowledgeSourceRequestInput {
    const info = this.connector();
    const secrets = secretsPayload(this.secrets(), new Set());
    return {
      connectorId: this.connectorId(),
      name: this.name().trim(),
      settings: settingsPayload(info?.manifest.settings ?? [], this.settings()),
      secrets: Object.fromEntries(Object.entries(secrets).filter((entry): entry is [string, string] => entry[1] !== null)),
      hostId: this.hostId() === "" ? null : this.hostId(),
      schedule: this.schedule().trigger,
      timezone: this.schedule().timezone,
      enabled,
      networkMode: this.networkMode(),
      limits: this.limits(),
      extractionAgentId: this.agentId() === "" ? null : this.agentId(),
      webhookEnabled: info?.manifest.webhook === true && this.webhookEnabled(),
    };
  }

  private updateRequest(enabled: boolean): UpdateKnowledgeSourceRequest {
    const info = this.connector();
    return {
      name: this.name().trim(),
      settings: settingsPayload(info?.manifest.settings ?? [], this.settings()),
      secrets: secretsPayload(this.secrets(), new Set(this.removed())),
      hostId: this.hostId() === "" ? null : this.hostId(),
      schedule: this.schedule().trigger,
      timezone: this.schedule().timezone,
      enabled,
      networkMode: this.networkMode(),
      limits: this.limits(),
      extractionAgentId: this.agentId() === "" ? null : this.agentId(),
      webhookEnabled: info?.manifest.webhook === true && this.webhookEnabled(),
    };
  }

  /** Creates the source (first time) or updates the one that exists, in the wizard also the draft made by the test. */
  private persist(enabled: boolean): Observable<KnowledgeSourceSaved> {
    const existing = this.mode() === "edit" ? this.source()?.id : this.draft?.id;
    return existing === undefined
      ? this.api.createSource(this.workspaceId(), this.projectId(), this.createRequest(enabled))
      : this.api.updateSource(this.workspaceId(), this.projectId(), existing, this.updateRequest(enabled));
  }

  protected save(): void {
    this.busy.set(true);
    this.error.set(null);
    this.persist(this.mode() === "edit" ? this.enabled() : true)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.busy.set(false);
          this.finished = true;
          this.saved.emit({ source: result.source, webhookToken: result.webhookToken ?? this.draft?.token ?? null });
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.error.set(apiErrorMessage(error, t("knowledge.connectors.dialog.saveFailed")));
        },
      });
  }

  /** Saves the source switched off, then runs the connection test on the host. */
  protected test(): void {
    if (!this.canSave()) {
      this.showMissing.set(true);
      return;
    }
    this.busy.set(true);
    this.error.set(null);
    this.testState.set({ status: "running", message: null });
    this.persist(false)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (result) => {
          this.draft = { id: result.source.id, token: result.webhookToken ?? this.draft?.token ?? null };
          this.api
            .testSource(this.workspaceId(), this.projectId(), result.source.id)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
              next: (response) => {
                this.busy.set(false);
                this.testState.set(
                  response.ok
                    ? { status: "ok", message: response.sampleTitle === null ? t("knowledge.connectors.dialog.testOk") : t("knowledge.connectors.dialog.testOkSample", { title: response.sampleTitle }) }
                    : { status: "failed", message: response.error ?? t("knowledge.connectors.dialog.testFailed") },
                );
              },
              error: (error: unknown) => {
                this.busy.set(false);
                this.testState.set({ status: "failed", message: apiErrorMessage(error, t("knowledge.connectors.dialog.testFailed")) });
              },
            });
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.testState.set({ status: "idle", message: null });
          this.error.set(apiErrorMessage(error, t("knowledge.connectors.dialog.saveFailed")));
        },
      });
  }

  /** Closing without saving removes the switched-off draft that "Test connection" created. */
  protected close(): void {
    const draft = this.draft;
    if (draft !== null && !this.finished) {
      this.api.deleteSource(this.workspaceId(), this.projectId(), draft.id).subscribe({ error: () => undefined });
    }
    this.closed.emit();
  }
}
