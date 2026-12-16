import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NonNullableFormBuilder, ReactiveFormsModule } from "@angular/forms";
import { ActivatedRoute, RouterLink } from "@angular/router";
import {
  type ModelProvider,
  ModelProviderInput,
  type ModelProviderInputInput,
  ModelProviderKind,
  providerCli,
  providerNeedsApiKey,
  providerNeedsBaseUrl,
  type WorkspaceDetail,
} from "@orca/protocol";
import { catchError, filter, forkJoin, map, type Observable, of, switchMap, tap } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { localizeMessage } from "../auth/zod-validator";
import { t } from "../i18n/i18n";
import { Dialog } from "../ui/dialog";
import { FormField } from "../ui/form-field";
import { PageHeader } from "../ui/page-header";
import { Pill } from "../ui/pill";
import { ModelProvidersStore } from "./model-providers-store";

type PageState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "loaded"; readonly workspace: WorkspaceDetail; readonly providers: readonly ModelProvider[] };

/** The open form: a new provider (`provider` null) or a change. */
interface Editing {
  readonly provider: ModelProvider | null;
}

const CLI_LABELS = { claude: "Claude Code", codex: "Codex" } as const;

/**
 * Model providers of a workspace (FR-PROV-01): API keys and compatible endpoints (Ollama, OpenRouter, LM Studio …) on
 * which agents run instead of the CLI login on the host. Everyone sees the list without keys; owners and admins manage.
 */
@Component({
  selector: "orca-model-providers-page",
  imports: [ReactiveFormsModule, RouterLink, Dialog, FormField, PageHeader, Pill],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: "page" },
  template: `
    @let current = state();
    @switch (current.kind) {
      @case ("loading") {
        <p role="status" class="muted">{{ t("providers.loading") }}</p>
      }
      @case ("error") {
        <div class="stack">
          <p role="alert" class="error">{{ t("providers.loadFailed") }}</p>
          <a routerLink="/">{{ t("workspace.page.toStart") }}</a>
        </div>
      }
      @case ("loaded") {
        <orca-page-header [eyebrow]="current.workspace.name" [heading]="t('providers.heading')" [description]="t('providers.description')">
          @if (canManage(current.workspace)) {
            <button actions type="button" class="btn btn-primary" (click)="open(null)" data-testid="provider-add">{{ t("providers.add") }}</button>
          }
        </orca-page-header>
        @if (actionError(); as message) {
          <p class="field-error" role="alert" data-testid="provider-action-error">{{ message }}</p>
        }
        @if (!canManage(current.workspace)) {
          <p class="muted">{{ t("providers.onlyManagers") }}</p>
        }
        @if (current.providers.length === 0) {
          <p class="card muted" data-testid="provider-empty">{{ t("providers.none") }}</p>
        } @else {
          <div class="table-wrap">
            <table data-testid="provider-list">
              <thead>
                <tr>
                  <th>{{ t("providers.name") }}</th>
                  <th>{{ t("providers.kind") }}</th>
                  <th>{{ t("providers.address") }}</th>
                  <th>{{ t("providers.key") }}</th>
                  <th>{{ t("providers.agents") }}</th>
                  @if (canManage(current.workspace)) {
                    <th><span class="sr-only">{{ t("providers.actions") }}</span></th>
                  }
                </tr>
              </thead>
              <tbody>
                @for (provider of current.providers; track provider.id) {
                  <tr>
                    <td class="strong">{{ provider.name }}</td>
                    <td>
                      <span class="kind">{{ kindLabel(provider.kind) }}</span>
                      <orca-pill variant="neutral">{{ cliLabel(provider.kind) }}</orca-pill>
                    </td>
                    <td class="mono">{{ provider.baseUrl ?? "–" }}</td>
                    <td>
                      @if (provider.hasApiKey) {
                        <orca-pill variant="success">{{ provider.apiKeyHint ?? t("providers.keyStored") }}</orca-pill>
                      } @else {
                        <span class="muted">{{ t("providers.noKey") }}</span>
                      }
                    </td>
                    <td>{{ provider.agentCount }}</td>
                    @if (canManage(current.workspace)) {
                      <td class="actions">
                        <button type="button" class="btn btn-sm" (click)="open(provider)" data-testid="provider-edit">{{ t("providers.edit") }}</button>
                        <button type="button" class="btn btn-sm btn-destructive" (click)="deleteTarget.set(provider)" data-testid="provider-delete">{{ t("providers.delete") }}</button>
                      </td>
                    }
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
        <p class="hint">{{ t("providers.localNote") }}</p>

        @if (deleteTarget(); as target) {
          <orca-dialog [heading]="t('providers.delete')" (closed)="deleteTarget.set(null)">
            <p>{{ t("providers.deleteConfirm", { name: target.name, count: target.agentCount }) }}</p>
            <div class="save-bar">
              <button type="button" class="btn" (click)="deleteTarget.set(null)">{{ t("providers.cancel") }}</button>
              <button type="button" class="btn btn-destructive" (click)="remove(current.workspace.id, target)" data-testid="provider-delete-confirm">{{ t("providers.delete") }}</button>
            </div>
          </orca-dialog>
        }

        @if (editing(); as edit) {
          <orca-dialog [heading]="edit.provider === null ? t('providers.formHeadingNew') : t('providers.formHeadingEdit', { name: edit.provider.name })" [wide]="true" (closed)="close()">
            <form class="form" [formGroup]="form" (ngSubmit)="save(current.workspace.id)" novalidate data-testid="provider-form">
              <orca-form-field [label]="t('providers.kind')" inputId="provider-kind" [hint]="kindHint(form.controls.kind.value)">
                <select id="provider-kind" formControlName="kind" data-testid="provider-kind">
                  @for (kind of kinds; track kind) {
                    <option [value]="kind">{{ kindLabel(kind) }}</option>
                  }
                </select>
              </orca-form-field>
              <orca-form-field [label]="t('providers.name')" inputId="provider-name" [hint]="t('providers.nameHint')">
                <input id="provider-name" formControlName="name" autocomplete="off" data-testid="provider-name" />
              </orca-form-field>
              @if (needsBaseUrl(form.controls.kind.value)) {
                <orca-form-field [label]="t('providers.baseUrl')" inputId="provider-url" [hint]="baseUrlHint(form.controls.kind.value)">
                  <input id="provider-url" formControlName="baseUrl" autocomplete="off" inputmode="url" spellcheck="false" data-testid="provider-url" />
                </orca-form-field>
              }
              <orca-form-field [label]="t('providers.apiKey')" inputId="provider-key" [hint]="keyHint(form.controls.kind.value)">
                <input
                  id="provider-key"
                  type="password"
                  formControlName="apiKey"
                  autocomplete="new-password"
                  spellcheck="false"
                  [attr.placeholder]="keyPlaceholder(edit.provider)"
                  data-testid="provider-key"
                />
              </orca-form-field>
              @if (edit.provider?.hasApiKey === true && !needsKey(form.controls.kind.value)) {
                <label class="checkbox">
                  <input type="checkbox" formControlName="clearApiKey" data-testid="provider-clear-key" />
                  {{ t("providers.clearKey") }}
                </label>
              }
              @if (formError(); as message) {
                <p class="field-error" role="alert" data-testid="provider-form-error">{{ message }}</p>
              }
              <div class="save-bar">
                <button type="button" class="btn" (click)="close()">{{ t("providers.cancel") }}</button>
                <button type="submit" class="btn btn-primary" [disabled]="saving()" data-testid="provider-save">
                  {{ edit.provider === null ? t("providers.create") : t("providers.save") }}
                </button>
              </div>
            </form>
          </orca-dialog>
        }
      }
    }
  `,
  styles: `
    .strong {
      font-weight: 500;
    }
    .kind {
      margin-inline-end: calc(var(--spacing) * 2);
    }
    .mono {
      font-family: var(--font-mono);
      font-size: var(--text-sm);
      white-space: nowrap;
    }
    .actions {
      text-align: right;
      white-space: nowrap;
    }
    .actions .btn + .btn {
      margin-inline-start: calc(var(--spacing) * 2);
    }
    .hint {
      color: var(--muted-foreground);
      font-size: var(--text-sm);
    }
  `,
})
export class ModelProvidersPage {
  protected readonly t = t;
  protected readonly kinds = ModelProviderKind.options;
  private readonly api = inject(ApiClient);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private readonly store = inject(ModelProvidersStore);
  private readonly fb = inject(NonNullableFormBuilder);

  protected readonly state = signal<PageState>({ kind: "loading" });
  protected readonly editing = signal<Editing | null>(null);
  protected readonly deleteTarget = signal<ModelProvider | null>(null);
  protected readonly saving = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly actionError = signal<string | null>(null);

  protected readonly form = this.fb.group({
    kind: this.fb.control<ModelProviderKind>("anthropic_compatible"),
    name: "",
    baseUrl: "",
    apiKey: "",
    clearApiKey: false,
  });

  constructor() {
    this.route.paramMap
      .pipe(
        map((params) => params.get("workspaceId")),
        filter((id) => id !== null),
        tap(() => {
          this.state.set({ kind: "loading" });
          this.editing.set(null);
        }),
        switchMap((id) => this.load(id)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((next) => {
        this.state.set(next);
      });
  }

  protected canManage(workspace: WorkspaceDetail): boolean {
    return workspace.role === "owner" || workspace.role === "admin";
  }

  protected kindLabel(kind: ModelProviderKind): string {
    return t(`providers.kinds.${kind}`);
  }

  protected kindHint(kind: ModelProviderKind): string {
    return t(`providers.kindHints.${kind}`);
  }

  protected cliLabel(kind: ModelProviderKind): string {
    return t("providers.runsWith", { cli: CLI_LABELS[providerCli(kind)] });
  }

  protected needsBaseUrl(kind: ModelProviderKind): boolean {
    return providerNeedsBaseUrl(kind);
  }

  protected needsKey(kind: ModelProviderKind): boolean {
    return providerNeedsApiKey(kind);
  }

  protected baseUrlHint(kind: ModelProviderKind): string {
    return providerCli(kind) === "claude" ? t("providers.baseUrlHintAnthropic") : t("providers.baseUrlHintOpenAi");
  }

  protected keyHint(kind: ModelProviderKind): string {
    return providerNeedsApiKey(kind) ? t("providers.apiKeyHintNew") : t("providers.apiKeyHintOptional");
  }

  protected keyPlaceholder(provider: ModelProvider | null): string {
    if (provider?.hasApiKey !== true) {
      return "";
    }
    return provider.apiKeyHint === null ? t("providers.apiKeyKeepNoHint") : t("providers.apiKeyKeep", { hint: provider.apiKeyHint });
  }

  protected open(provider: ModelProvider | null): void {
    this.formError.set(null);
    this.form.reset({
      kind: provider?.kind ?? "anthropic_compatible",
      name: provider?.name ?? "",
      baseUrl: provider?.baseUrl ?? "",
      apiKey: "",
      clearApiKey: false,
    });
    this.editing.set({ provider });
  }

  protected close(): void {
    this.editing.set(null);
  }

  protected save(workspaceId: string): void {
    const edit = this.editing();
    if (edit === null) {
      return;
    }
    const value = this.form.getRawValue();
    const body: ModelProviderInputInput = {
      name: value.name,
      kind: value.kind,
      baseUrl: providerNeedsBaseUrl(value.kind) ? value.baseUrl : null,
      ...(value.apiKey.trim() === "" ? {} : { apiKey: value.apiKey }),
      clearApiKey: value.clearApiKey && !providerNeedsApiKey(value.kind),
    };
    const parsed = ModelProviderInput.safeParse(body);
    if (!parsed.success) {
      this.formError.set(localizeMessage(parsed.error.issues[0]?.message ?? "Invalid input."));
      return;
    }
    if (edit.provider === null && providerNeedsApiKey(value.kind) && value.apiKey.trim() === "") {
      this.formError.set(t("auth.validation.providerKeyRequired"));
      return;
    }
    this.saving.set(true);
    this.formError.set(null);
    const request = edit.provider === null ? this.api.createModelProvider(workspaceId, body) : this.api.updateModelProvider(workspaceId, edit.provider.id, body);
    request
      .pipe(
        switchMap(() => this.load(workspaceId)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (next) => {
          this.saving.set(false);
          this.editing.set(null);
          this.state.set(next);
        },
        error: (error: unknown) => {
          this.saving.set(false);
          this.formError.set(apiErrorMessage(error, t("providers.saveFailed")));
        },
      });
  }

  protected remove(workspaceId: string, provider: ModelProvider): void {
    this.deleteTarget.set(null);
    this.actionError.set(null);
    this.api
      .deleteModelProvider(workspaceId, provider.id)
      .pipe(
        switchMap(() => this.load(workspaceId)),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (next) => {
          this.state.set(next);
        },
        error: (error: unknown) => {
          this.actionError.set(apiErrorMessage(error, t("providers.deleteFailed")));
        },
      });
  }

  private load(workspaceId: string): Observable<PageState> {
    return forkJoin({ workspace: this.api.getWorkspace(workspaceId), list: this.api.listModelProviders(workspaceId) }).pipe(
      tap(({ list }) => {
        this.store.set(workspaceId, list.providers);
      }),
      map(({ workspace, list }): PageState => ({ kind: "loaded", workspace, providers: list.providers })),
      catchError(() => of<PageState>({ kind: "error" })),
    );
  }
}
