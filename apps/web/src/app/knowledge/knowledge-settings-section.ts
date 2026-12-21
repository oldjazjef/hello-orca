import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, type OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import {
  KNOWLEDGE_MAX_HINTS_LIMIT,
  KnowledgeProactivity,
  KnowledgeReviewers,
  type KnowledgeSettings,
  KnowledgeShareWith,
  KnowledgeSourceKind,
  type Project,
  type UpdateKnowledgeSettingsRequest,
} from "@orca/protocol";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { KnowledgeApi } from "./knowledge-api";
import { proactivityHint, proactivityLabel, reviewersLabel, shareWithLabel, sourceKindLabel } from "./knowledge-labels";

/** Source kinds a project can trust (those that make sense as a source of a statement). */
const TRUSTABLE: readonly KnowledgeSourceKind[] = KnowledgeSourceKind.options.filter((kind) => kind !== "manual");

/**
 * Knowledge settings of a project: proactivity with a one-line explanation per level, trusted sources, who reviews,
 * sharing with other projects of the workspace, and whether open reviews count as "waiting on you". Owners and admins edit.
 */
@Component({
  selector: "orca-knowledge-settings",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="stack" aria-labelledby="knowledge-settings-heading" data-testid="knowledge-settings">
      <div>
        <h2 id="knowledge-settings-heading">{{ t("knowledge.settings.heading") }}</h2>
        <p class="hint">{{ t("knowledge.settings.description") }}</p>
      </div>
      @if (loadError(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      }
      @if (settings(); as current) {
        <form class="card form" (submit)="$event.preventDefault(); save()" novalidate data-testid="knowledge-settings-form">
          @if (!canEdit()) {
            <p class="hint">{{ t("knowledge.settings.readOnlyNote") }}</p>
          }
          <fieldset class="group" [disabled]="!canEdit()">
            <legend>{{ t("knowledge.settings.proactivity") }}</legend>
            <div class="levels" role="radiogroup" [attr.aria-label]="t('knowledge.settings.proactivity')">
              @for (level of levels; track level) {
                <label class="level" [class.on]="current.proactivity === level">
                  <input type="radio" name="knowledge-proactivity" [checked]="current.proactivity === level" (change)="patch({ proactivity: level })" [attr.data-testid]="'knowledge-proactivity-' + level" />
                  <span class="level-text">
                    <strong>{{ proactivityLabel(level) }}</strong>
                    <span class="hint">{{ proactivityHint(level) }}</span>
                  </span>
                </label>
              }
            </div>
          </fieldset>

          @if (current.proactivity === "hints" || current.proactivity === "ask" || current.proactivity === "auto") {
            <div class="field">
              <label for="knowledge-max-hints">{{ t("knowledge.settings.maxHints") }}</label>
              <select id="knowledge-max-hints" [disabled]="!canEdit()" (change)="onMaxHints($event)" data-testid="knowledge-max-hints">
                @for (option of hintCounts; track option) {
                  <option [value]="option" [selected]="current.maxHints === option">{{ option }}</option>
                }
              </select>
              <p class="hint">{{ t("knowledge.settings.maxHintsHint") }}</p>
            </div>
          }
          @if (current.suppressedEntryIds.length > 0) {
            <div class="field" data-testid="knowledge-suppressed">
              <p class="hint">{{ t("knowledge.settings.suppressed", { count: current.suppressedEntryIds.length }) }}</p>
              @if (canEdit()) {
                <button type="button" class="btn btn-sm" (click)="patch({ suppressedEntryIds: [] })" data-testid="knowledge-suppressed-clear">{{ t("knowledge.settings.suppressedClear") }}</button>
              }
            </div>
          }

          <fieldset class="group" [disabled]="!canEdit()">
            <legend>{{ t("knowledge.settings.trustedSources") }}</legend>
            <p class="hint">{{ t("knowledge.settings.trustedSourcesHint") }}</p>
            <div class="checks">
              @for (kind of trustable; track kind) {
                <label class="checkbox">
                  <input type="checkbox" [checked]="current.trustedSources.includes(kind)" (change)="toggleTrusted(current, kind)" [attr.data-testid]="'knowledge-trusted-' + kind" />
                  {{ sourceKindLabel(kind) }}
                </label>
              }
            </div>
          </fieldset>

          <div class="field">
            <label for="knowledge-reviewers">{{ t("knowledge.settings.reviewers") }}</label>
            <select id="knowledge-reviewers" [disabled]="!canEdit()" (change)="onReviewers($event)" data-testid="knowledge-reviewers">
              @for (option of reviewerOptions; track option) {
                <option [value]="option" [selected]="current.reviewers === option">{{ reviewersLabel(option) }}</option>
              }
            </select>
          </div>

          <fieldset class="group" [disabled]="!canEdit()">
            <legend>{{ t("knowledge.settings.sharing") }}</legend>
            <p class="hint">{{ t("knowledge.settings.sharingHint") }}</p>
            <select [attr.aria-label]="t('knowledge.settings.sharing')" (change)="onShareWith($event)" data-testid="knowledge-share-with">
              @for (option of shareOptions; track option) {
                <option [value]="option" [selected]="current.shareWith === option">{{ shareWithLabel(option) }}</option>
              }
            </select>
            @if (current.shareWith === "selected") {
              <div class="checks" data-testid="knowledge-share-projects">
                <p class="hint">{{ t("knowledge.settings.shareProjects") }}</p>
                @for (project of otherProjects(); track project.id) {
                  <label class="checkbox">
                    <input type="checkbox" [checked]="current.shareProjectIds.includes(project.id)" (change)="toggleProject(current, project.id)" data-testid="knowledge-share-project" />
                    {{ project.name }}
                  </label>
                } @empty {
                  <p class="hint">{{ t("knowledge.settings.noOtherProjects") }}</p>
                }
              </div>
            }
          </fieldset>

          <div class="field">
            <label class="checkbox">
              <input type="checkbox" [checked]="current.reviewCountsAsWaiting" [disabled]="!canEdit()" (change)="patch({ reviewCountsAsWaiting: !current.reviewCountsAsWaiting })" data-testid="knowledge-counts-as-waiting" />
              {{ t("knowledge.settings.reviewCountsAsWaiting") }}
            </label>
            <p class="hint">{{ t("knowledge.settings.reviewCountsAsWaitingHint") }}</p>
          </div>

          @if (formError(); as message) {
            <p class="field-error" role="alert" data-testid="knowledge-settings-error">{{ message }}</p>
          }
          @if (canEdit()) {
            <div class="save-bar">
              <button type="submit" class="btn btn-primary" [disabled]="saving() || !dirty()" data-testid="knowledge-settings-save">{{ t("knowledge.settings.save") }}</button>
              @if (savedNote()) {
                <span class="hint" role="status">{{ t("knowledge.settings.saved") }}</span>
              }
            </div>
          }
        </form>
      }
    </section>
  `,
  styles: `
    .group {
      display: grid;
      gap: calc(var(--spacing) * 2);
      min-inline-size: 0;
      margin: 0;
      padding: 0;
      border: 0;
    }
    .group legend {
      padding: 0;
      margin-block-end: calc(var(--spacing) * 1);
      font-size: var(--text-sm);
      font-weight: 600;
    }
    .field {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
    }
    .levels {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
    }
    .level {
      display: flex;
      gap: calc(var(--spacing) * 3);
      align-items: flex-start;
      padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 3);
      border: var(--border-width) solid var(--border);
      border-radius: var(--control-radius);
      font-weight: 400;
      cursor: pointer;
    }
    .level.on {
      border-color: var(--primary);
      background: var(--accent);
    }
    .level input {
      margin-block-start: 0.2rem;
    }
    .level-text {
      display: grid;
      gap: 0;
    }
    .level-text strong {
      font-size: var(--text-sm);
    }
    .checks {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr));
      gap: calc(var(--spacing) * 1.5) calc(var(--spacing) * 4);
    }
    .save-bar {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 3);
    }
  `,
})
export class KnowledgeSettingsSection implements OnInit {
  private readonly api = inject(KnowledgeApi);
  private readonly projectApi = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);

  readonly workspaceId = input.required<string>();
  readonly projectId = input.required<string>();
  /** Owners and admins may change the settings. */
  readonly canEdit = input(true);

  protected readonly t = t;
  protected readonly sourceKindLabel = sourceKindLabel;
  protected readonly proactivityLabel = proactivityLabel;
  protected readonly proactivityHint = proactivityHint;
  protected readonly reviewersLabel = reviewersLabel;
  protected readonly shareWithLabel = shareWithLabel;
  protected readonly levels = KnowledgeProactivity.options;
  protected readonly reviewerOptions = KnowledgeReviewers.options;
  protected readonly shareOptions = KnowledgeShareWith.options;
  protected readonly trustable = TRUSTABLE;
  protected readonly hintCounts: readonly number[] = Array.from({ length: KNOWLEDGE_MAX_HINTS_LIMIT }, (_, index) => index + 1);
  protected readonly settings = signal<KnowledgeSettings | undefined>(undefined);
  protected readonly otherProjects = signal<readonly Project[]>([]);
  protected readonly loadError = signal<string | null>(null);
  protected readonly formError = signal<string | null>(null);
  protected readonly saving = signal(false);
  protected readonly dirty = signal(false);
  protected readonly savedNote = signal(false);

  ngOnInit(): void {
    this.api
      .getSettings(this.workspaceId(), this.projectId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (settings) => {
          this.settings.set(settings);
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, t("knowledge.settings.loadFailed")));
        },
      });
    this.projectApi
      .listProjects(this.workspaceId())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (list) => {
          this.otherProjects.set(list.projects.filter((project) => project.id !== this.projectId()));
        },
        error: () => {
          this.otherProjects.set([]);
        },
      });
  }

  protected patch(change: Partial<KnowledgeSettings>): void {
    this.settings.update((current) => (current === undefined ? current : { ...current, ...change }));
    this.dirty.set(true);
    this.savedNote.set(false);
  }

  protected toggleTrusted(current: KnowledgeSettings, kind: KnowledgeSourceKind): void {
    this.patch({ trustedSources: current.trustedSources.includes(kind) ? current.trustedSources.filter((entry) => entry !== kind) : [...current.trustedSources, kind] });
  }

  protected toggleProject(current: KnowledgeSettings, id: string): void {
    this.patch({ shareProjectIds: current.shareProjectIds.includes(id) ? current.shareProjectIds.filter((entry) => entry !== id) : [...current.shareProjectIds, id] });
  }

  protected onReviewers(event: Event): void {
    const target = event.target;
    const parsed = KnowledgeReviewers.safeParse(target instanceof HTMLSelectElement ? target.value : "");
    if (parsed.success) {
      this.patch({ reviewers: parsed.data });
    }
  }

  protected onMaxHints(event: Event): void {
    const target = event.target;
    const value = target instanceof HTMLSelectElement ? Number(target.value) : Number.NaN;
    if (Number.isInteger(value) && value >= 1 && value <= KNOWLEDGE_MAX_HINTS_LIMIT) {
      this.patch({ maxHints: value });
    }
  }

  protected onShareWith(event: Event): void {
    const target = event.target;
    const parsed = KnowledgeShareWith.safeParse(target instanceof HTMLSelectElement ? target.value : "");
    if (parsed.success) {
      this.patch({ shareWith: parsed.data });
    }
  }

  protected save(): void {
    const current = this.settings();
    if (current === undefined || !this.canEdit() || this.saving()) {
      return;
    }
    const request: UpdateKnowledgeSettingsRequest = {
      proactivity: current.proactivity,
      trustedSources: current.trustedSources,
      reviewers: current.reviewers,
      shareWith: current.shareWith,
      shareProjectIds: current.shareWith === "selected" ? current.shareProjectIds : [],
      reviewCountsAsWaiting: current.reviewCountsAsWaiting,
      maxHints: current.maxHints,
      suppressedEntryIds: current.suppressedEntryIds,
    };
    this.saving.set(true);
    this.formError.set(null);
    this.api
      .updateSettings(this.workspaceId(), this.projectId(), request)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (settings) => {
          this.saving.set(false);
          this.dirty.set(false);
          this.savedNote.set(true);
          this.settings.set(settings);
        },
        error: (error: unknown) => {
          this.saving.set(false);
          this.formError.set(apiErrorMessage(error, t("knowledge.settings.saveFailed")));
        },
      });
  }
}
