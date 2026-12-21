import { DOCUMENT, NgTemplateOutlet } from "@angular/common";
import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, type ElementRef, inject, type OnInit, signal, viewChild } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ACCESS_TOKEN_NAME_MAX, type AccessToken, type AccessTokenListResponse, type AccessTokenScope, type CreateAccessTokenResponse } from "@orca/protocol";
import { apiErrorMessage } from "../api/error-message";
import { formatDate, t } from "../i18n/i18n";
import { PageHeader } from "../ui/page-header";
import { Pill } from "../ui/pill";
import { AccessTokensApi } from "./access-tokens-api";
import { type McpSnippet, mcpSnippets } from "./mcp-snippets";

/** Lifetime choices in days; `null` never expires. */
const EXPIRY_CHOICES: readonly (number | null)[] = [30, 90, 365, null];

/**
 * Personal access tokens for the external MCP endpoint: create (shown once, with ready-made client configurations),
 * list and revoke.
 */
@Component({
  selector: "orca-access-tokens-page",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, PageHeader, Pill],
  host: { class: "page" },
  template: `
    <orca-page-header [heading]="t('external.tokens.heading')" [description]="t('external.tokens.description')" />
    <ng-template #setup let-url="url">
      <section class="card setup" aria-labelledby="token-setup">
        <h2 id="token-setup">{{ t("external.tokens.setupHeading") }}</h2>
        <p class="hint">{{ setupHint(url) }} @if (created() === null) { {{ t("external.tokens.setupPlaceholder") }} }</p>
        @for (snippet of snippets(); track snippet.id) {
          <details [open]="snippet.id === 'claudeCode' || created() !== null" data-testid="mcp-snippet">
            <summary>{{ clientName(snippet.id) }}</summary>
            <p class="hint">{{ clientHint(snippet.id) }}</p>
            <div class="code">
              <pre><code>{{ snippet.code }}</code></pre>
              <button type="button" class="btn btn-sm" (click)="copy(snippet.id, snippet.code)">{{ copied() === snippet.id ? t("external.tokens.copied") : t("external.tokens.copy") }}</button>
            </div>
          </details>
        }
      </section>
    </ng-template>
    @if (loadError(); as message) {
      <p class="error" role="alert">{{ message }}</p>
    } @else if (data(); as list) {
      @if (created(); as fresh) {
        <section #createdBox class="card created" aria-labelledby="token-created" data-testid="token-created">
          <h2 id="token-created">{{ t("external.tokens.createdHeading") }}: {{ fresh.accessToken.name }}</h2>
          <p class="warning">{{ t("external.tokens.createdWarning") }}</p>
          <div class="secret">
            <code data-testid="token-value">{{ fresh.token }}</code>
            <button type="button" class="btn btn-sm" (click)="copy('token', fresh.token)">{{ copied() === "token" ? t("external.tokens.copied") : t("external.tokens.copy") }}</button>
          </div>
          <div class="inline-actions">
            <button type="button" class="btn btn-primary btn-sm" (click)="created.set(null)" data-testid="token-done">{{ t("external.tokens.done") }}</button>
          </div>
        </section>
        <ng-container [ngTemplateOutlet]="setup" [ngTemplateOutletContext]="{ url: list.mcpUrl }" />
      }

      <form class="card form" (submit)="$event.preventDefault(); create()" data-testid="token-form">
        <h2>{{ t("external.tokens.createHeading") }}</h2>
        <label>
          {{ t("external.tokens.name") }}
          <input type="text" [value]="name()" [attr.maxlength]="nameMax" [attr.placeholder]="t('external.tokens.namePlaceholder')" (input)="name.set(text($event))" autocomplete="off" data-testid="token-name" />
        </label>
        <fieldset>
          <legend>{{ t("external.tokens.scope") }}</legend>
          <label class="choice">
            <input type="radio" name="scope" [checked]="scope() === 'read'" (change)="scope.set('read')" data-testid="token-scope-read" />
            <span><strong>{{ t("external.tokens.scopeRead") }}</strong><span class="hint">{{ t("external.tokens.scopeReadHint") }}</span></span>
          </label>
          <label class="choice">
            <input type="radio" name="scope" [checked]="scope() === 'propose'" (change)="scope.set('propose')" data-testid="token-scope-propose" />
            <span><strong>{{ t("external.tokens.scopePropose") }}</strong><span class="hint">{{ t("external.tokens.scopeProposeHint") }}</span></span>
          </label>
        </fieldset>
        <fieldset>
          <legend>{{ t("external.tokens.projects") }}</legend>
          <label class="choice">
            <input type="radio" name="projects" [checked]="allProjects()" (change)="allProjects.set(true)" data-testid="token-all-projects" />
            <span><strong>{{ t("external.tokens.allProjects") }}</strong><span class="hint">{{ t("external.tokens.allProjectsHint") }}</span></span>
          </label>
          <label class="choice">
            <input type="radio" name="projects" [checked]="!allProjects()" (change)="allProjects.set(false)" data-testid="token-some-projects" />
            <span><strong>{{ t("external.tokens.selectProjects") }}</strong></span>
          </label>
          @if (!allProjects()) {
            <div class="projects">
              @for (project of list.projects; track project.id) {
                <label class="choice">
                  <input type="checkbox" [checked]="selected().has(project.id)" (change)="toggle(project.id)" data-testid="token-project" />
                  <span>{{ project.workspaceName }} / {{ project.name }}</span>
                </label>
              } @empty {
                <p class="hint">{{ t("external.tokens.noProjects") }}</p>
              }
            </div>
          }
        </fieldset>
        <label class="expiry">
          {{ t("external.tokens.expiry") }}
          <select (change)="setExpiry($event)" data-testid="token-expiry">
            @for (days of expiryChoices; track days) {
              <option [value]="days ?? ''" [selected]="days === expiry()">{{ expiryLabel(days) }}</option>
            }
          </select>
        </label>
        @if (formError(); as message) {
          <p class="field-error" role="alert" data-testid="token-error">{{ message }}</p>
        }
        <div class="inline-actions">
          <button type="submit" class="btn btn-primary" [disabled]="busy()" data-testid="token-create">{{ busy() ? t("external.tokens.creating") : t("external.tokens.create") }}</button>
        </div>
      </form>

      <section aria-labelledby="token-list">
        <h2 id="token-list">{{ t("external.tokens.listHeading") }}</h2>
        @if (list.tokens.length === 0) {
          <p class="card card--dashed hint">{{ t("external.tokens.empty") }}</p>
        } @else {
          <ul class="tokens" data-testid="token-list">
            @for (token of list.tokens; track token.id) {
              <li class="card token" [class.token--dead]="stateOf(token) !== null" data-testid="token-row">
                <div class="token-head">
                  <strong>{{ token.name }}</strong>
                  <code class="hint">…{{ token.hint }}</code>
                  <orca-pill [variant]="token.scope === 'propose' ? 'purple' : 'info'">{{ token.scope === "propose" ? t("external.tokens.scopePropose") : t("external.tokens.scopeRead") }}</orca-pill>
                  @if (stateOf(token); as state) {
                    <orca-pill variant="neutral">{{ state }}</orca-pill>
                  }
                  <span class="spacer"></span>
                  @if (token.revokedAt === null && confirming() !== token.id) {
                    <button type="button" class="btn btn-sm" (click)="confirming.set(token.id)" data-testid="token-revoke">{{ t("external.tokens.revoke") }}</button>
                  }
                </div>
                <dl>
                  <div><dt>{{ t("external.tokens.columns.access") }}</dt><dd>{{ accessOf(token) }}</dd></div>
                  <div><dt>{{ t("external.tokens.columns.expires") }}</dt><dd>{{ token.expiresAt === null ? t("external.tokens.never") : date(token.expiresAt) }}</dd></div>
                  <div><dt>{{ t("external.tokens.columns.lastUsed") }}</dt><dd>{{ token.lastUsedAt === null ? t("external.tokens.notUsed") : date(token.lastUsedAt) }}</dd></div>
                </dl>
                @if (confirming() === token.id) {
                  <div class="confirm">
                    <span>{{ t("external.tokens.revokeConfirm", { name: token.name }) }}</span>
                    <button type="button" class="btn btn-sm btn-destructive" [disabled]="busy()" (click)="revoke(token)" data-testid="token-revoke-confirm">{{ t("external.tokens.revoke") }}</button>
                    <button type="button" class="btn btn-sm btn-ghost" (click)="confirming.set(null)">{{ t("external.tokens.cancel") }}</button>
                  </div>
                }
              </li>
            }
          </ul>
        }
        @if (revokeError(); as message) {
          <p class="field-error" role="alert">{{ message }}</p>
        }
      </section>

      @if (created() === null) {
        <ng-container [ngTemplateOutlet]="setup" [ngTemplateOutletContext]="{ url: list.mcpUrl }" />
      }
    } @else {
      <p role="status" class="muted">{{ t("external.tokens.loading") }}</p>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: calc(var(--spacing) * 5);
      align-content: start;
    }
    section,
    .form {
      display: grid;
      gap: calc(var(--spacing) * 3);
      min-inline-size: 0;
    }
    h2,
    p {
      margin: 0;
    }
    h2 {
      font-size: var(--text-lg);
      overflow-wrap: anywhere;
    }
    .created {
      scroll-margin-block-start: calc(var(--header-height) + var(--spacing) * 4);
    }
    .warning {
      color: var(--warning-fg);
      background: var(--warning-bg);
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border-radius: var(--control-radius);
    }
    .secret,
    .code {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      gap: calc(var(--spacing) * 2);
    }
    .secret code,
    pre {
      flex: 1 1 16rem;
      min-inline-size: 0;
      margin: 0;
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border-radius: var(--control-radius);
      background: var(--muted);
      font-family: var(--font-mono);
      font-size: var(--text-xs);
    }
    .secret code {
      overflow-wrap: anywhere;
    }
    pre {
      overflow-x: auto;
    }
    summary {
      cursor: pointer;
      font-weight: 600;
    }
    details > .hint {
      margin-block: calc(var(--spacing) * 1);
    }
    fieldset {
      display: grid;
      gap: calc(var(--spacing) * 2);
      margin: 0;
      padding: 0;
      border: 0;
    }
    legend {
      margin-block-end: calc(var(--spacing) * 1.5);
      padding: 0;
      font-weight: 600;
    }
    .choice {
      display: flex;
      align-items: flex-start;
      gap: calc(var(--spacing) * 2);
      font-weight: 400;
    }
    .choice input {
      flex: none;
      margin-block-start: 0.2rem;
    }
    .choice > span {
      display: grid;
    }
    .choice strong {
      font-weight: 500;
    }
    .projects {
      display: grid;
      gap: calc(var(--spacing) * 2);
      max-block-size: 14rem;
      overflow-y: auto;
      padding-inline-start: calc(var(--spacing) * 6);
    }
    .expiry {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
      justify-self: start;
      inline-size: min(100%, 16rem);
    }
    .tokens {
      display: grid;
      gap: calc(var(--spacing) * 3);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .token {
      display: grid;
      gap: calc(var(--spacing) * 2);
    }
    .token--dead strong {
      color: var(--muted-foreground);
    }
    .token-head,
    .confirm {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .spacer {
      flex: 1;
    }
    dl {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 1) calc(var(--spacing) * 8);
      margin: 0;
      font-size: var(--text-sm);
    }
    dt {
      color: var(--muted-foreground);
      font-size: var(--text-xs);
    }
    dd {
      margin: 0;
    }
  `,
})
export class AccessTokensPage implements OnInit {
  private readonly api = inject(AccessTokensApi);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);

  protected readonly t = t;
  protected readonly nameMax = ACCESS_TOKEN_NAME_MAX;
  protected readonly expiryChoices = EXPIRY_CHOICES;

  protected readonly data = signal<AccessTokenListResponse | undefined>(undefined);
  protected readonly loadError = signal<string | null>(null);
  protected readonly created = signal<CreateAccessTokenResponse | null>(null);
  protected readonly copied = signal<string | null>(null);
  protected readonly name = signal("");
  protected readonly scope = signal<AccessTokenScope>("read");
  protected readonly allProjects = signal(true);
  protected readonly selected = signal<ReadonlySet<string>>(new Set());
  protected readonly expiry = signal<number | null>(90);
  protected readonly busy = signal(false);
  protected readonly formError = signal<string | null>(null);
  protected readonly confirming = signal<string | null>(null);
  protected readonly revokeError = signal<string | null>(null);

  private readonly createdBox = viewChild<ElementRef<HTMLElement>>("createdBox");
  protected readonly snippets = computed(() => mcpSnippets(this.data()?.mcpUrl ?? "", this.created()?.token));

  constructor() {
    // The form is further down: bring a new token into view.
    effect(() => {
      const box = this.createdBox()?.nativeElement;
      if (box !== undefined && "scrollIntoView" in box) {
        box.scrollIntoView({ block: "start" });
      }
    });
  }

  ngOnInit(): void {
    this.load();
  }

  private load(): void {
    this.api
      .list()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.data.set(response);
          this.loadError.set(null);
        },
        error: (error: unknown) => {
          this.loadError.set(apiErrorMessage(error, t("external.tokens.loadFailed")));
        },
      });
  }

  protected setupHint(url: unknown): string {
    return t("external.tokens.setupHint", { url: typeof url === "string" ? url : "" });
  }

  protected clientName(id: McpSnippet["id"]): string {
    return t(`external.tokens.${id}`);
  }

  protected clientHint(id: McpSnippet["id"]): string {
    return t(`external.tokens.${id}Hint`);
  }

  protected create(): void {
    const name = this.name().trim();
    const projectIds = this.allProjects() ? [] : [...this.selected()];
    if (name === "") {
      this.formError.set(t("external.tokens.nameRequired"));
      return;
    }
    if (!this.allProjects() && projectIds.length === 0) {
      this.formError.set(t("external.tokens.projectsRequired"));
      return;
    }
    this.busy.set(true);
    this.formError.set(null);
    this.api
      .create({ name, scope: this.scope(), allProjects: this.allProjects(), projectIds, expiresInDays: this.expiry() })
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.busy.set(false);
          this.created.set(response);
          this.copied.set(null);
          // Each token starts from the narrow defaults again; a permission never carries over unnoticed.
          this.name.set("");
          this.scope.set("read");
          this.allProjects.set(true);
          this.selected.set(new Set());
          this.expiry.set(90);
          this.load();
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.formError.set(apiErrorMessage(error, t("external.tokens.createFailed")));
        },
      });
  }

  protected revoke(token: AccessToken): void {
    this.busy.set(true);
    this.revokeError.set(null);
    this.api
      .revoke(token.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.confirming.set(null);
          if (this.created()?.accessToken.id === token.id) {
            this.created.set(null);
          }
          this.load();
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.revokeError.set(apiErrorMessage(error, t("external.tokens.revokeFailed")));
        },
      });
  }

  protected copy(id: string, value: string): void {
    // Not available on plain-HTTP origins; the text stays selectable then.
    const clipboard = this.document.defaultView?.navigator.clipboard;
    clipboard?.writeText(value).then(
      () => {
        this.copied.set(id);
      },
      () => {
        this.copied.set(null);
      },
    );
  }

  protected toggle(projectId: string): void {
    this.selected.update((current) => {
      const next = new Set(current);
      if (!next.delete(projectId)) {
        next.add(projectId);
      }
      return next;
    });
  }

  protected text(event: Event): string {
    const target = event.target;
    return target instanceof HTMLInputElement ? target.value : "";
  }

  protected setExpiry(event: Event): void {
    const target = event.target;
    const value = target instanceof HTMLSelectElement ? target.value : "";
    this.expiry.set(value === "" ? null : Number(value));
  }

  protected expiryLabel(days: number | null): string {
    return days === null ? t("external.tokens.expiryNever") : days === 365 ? t("external.tokens.expiryYear") : t("external.tokens.expiryDays", { days });
  }

  protected stateOf(token: AccessToken): string | null {
    if (token.revokedAt !== null) {
      return t("external.tokens.revoked");
    }
    return token.expiresAt !== null && Date.parse(token.expiresAt) <= Date.now() ? t("external.tokens.expired") : null;
  }

  protected accessOf(token: AccessToken): string {
    return token.allProjects ? t("external.tokens.allProjects") : token.projects.map((project) => `${project.workspaceName} / ${project.name}`).join(", ") || "–";
  }

  protected date(iso: string): string {
    return formatDate(iso, { dateStyle: "medium" });
  }
}
