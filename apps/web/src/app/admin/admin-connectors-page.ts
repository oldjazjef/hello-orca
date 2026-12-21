import { HttpErrorResponse } from "@angular/common/http";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, type OnInit, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { RouterLink } from "@angular/router";
import { NgIcon, provideIcons } from "@ng-icons/core";
import { lucideBlocks, lucideBookOpen, lucideFolderTree, lucideGem, lucideGlobe, lucideHardDrive, lucideNotebook, lucidePlug, lucideSquareKanban } from "@ng-icons/lucide";
import { ApproveConnectorRequest, ConnectorManifest, type ConnectorInfo } from "@orca/protocol";
import { apiErrorMessage } from "../api/error-message";
import { formatDateTime, t } from "../i18n/i18n";
import { KnowledgeConnectorsApi } from "../knowledge/knowledge-connectors-api";
import { connectorIcon, originLabel } from "../knowledge/knowledge-source-model";
import { PageHeader } from "../ui/page-header";
import { Pill } from "../ui/pill";

type Origin = "npm" | "github";

/** Starting point of the manifest field: the shape of an `orca-connector.json`. */
const MANIFEST_EXAMPLE = `{
  "id": "my-wiki",
  "name": "My wiki",
  "version": "1.0.0",
  "capabilities": ["list", "fetch"],
  "settings": [{ "key": "baseUrl", "label": "Base URL", "kind": "url", "required": true }],
  "network": { "hostFields": ["baseUrl"], "hosts": [] }
}`;

/**
 * Admin → Connectors (instance admins): the connectors that ship with hello-orca, the external ones that were approved (npm
 * package or GitHub repository with an exact version and the integrity hash), the approval form and revoking.
 */
@Component({
  selector: "orca-admin-connectors-page",
  imports: [RouterLink, PageHeader, Pill, NgIcon],
  providers: [provideIcons({ lucideBlocks, lucideBookOpen, lucideFolderTree, lucideGem, lucideGlobe, lucideHardDrive, lucideNotebook, lucidePlug, lucideSquareKanban })],
  host: { class: "page" },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <orca-page-header [heading]="t('admin.connectors.heading')" [eyebrow]="t('admin.page.eyebrow')" [description]="t('admin.connectors.description')" />
    <p><a routerLink="/admin" data-testid="admin-connectors-back">← {{ t("admin.connectors.back") }}</a></p>

    @if (forbidden()) {
      <p role="alert" class="error" data-testid="admin-connectors-forbidden">{{ t("admin.page.forbidden") }}</p>
    } @else if (loadError(); as message) {
      <p role="alert" class="error" data-testid="admin-connectors-error">{{ message }}</p>
      <button type="button" class="btn" (click)="load()">{{ t("admin.page.refresh") }}</button>
    } @else if (connectors(); as list) {
      <h2 class="gap">{{ t("admin.connectors.builtinHeading") }}</h2>
      <p class="hint">{{ t("admin.connectors.builtinText") }}</p>
      <ul class="cards" data-testid="admin-connectors-builtin">
        @for (info of builtin(list); track info.manifest.id) {
          <li class="card connector" data-testid="admin-connector">
            <div class="connector-head">
              <ng-icon class="icon" [name]="icon(info.manifest.id)" aria-hidden="true" />
              <div>
                <h3>{{ info.manifest.name }}</h3>
                <p class="hint mono">{{ info.manifest.id }} · v{{ info.version }}</p>
              </div>
            </div>
            <p class="text">{{ info.manifest.description }}</p>
            <p class="facts">
              <orca-pill>{{ t("admin.connectors.settingsCount", { count: info.manifest.settings.length }) }}</orca-pill>
              @if (secretCount(info) > 0) {
                <orca-pill variant="warning">{{ t("admin.connectors.secretsCount", { count: secretCount(info) }) }}</orca-pill>
              }
              @if (info.manifest.webhook) {
                <orca-pill variant="purple">{{ t("knowledge.connectors.webhookOn") }}</orca-pill>
              }
              @for (capability of info.manifest.capabilities; track capability) {
                <orca-pill variant="info">{{ capability }}</orca-pill>
              }
            </p>
          </li>
        }
      </ul>

      <h2 class="gap">{{ t("admin.connectors.externalHeading") }}</h2>
      <p class="hint">{{ t("admin.connectors.externalText") }}</p>
      @if (external(list).length === 0) {
        <p class="card card--dashed hint" data-testid="admin-connectors-none">{{ t("admin.connectors.none") }}</p>
      } @else {
        <div class="table-wrap">
          <table data-testid="admin-connectors-external">
            <thead>
              <tr>
                <th>{{ t("admin.connectors.columns.connector") }}</th>
                <th>{{ t("admin.connectors.columns.origin") }}</th>
                <th>{{ t("admin.connectors.columns.version") }}</th>
                <th>{{ t("admin.connectors.columns.integrity") }}</th>
                <th>{{ t("admin.connectors.columns.approved") }}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              @for (info of external(list); track info.manifest.id) {
                <tr data-testid="admin-connector-external">
                  <td>
                    <strong>{{ info.manifest.name }}</strong>
                    <small class="mono">{{ info.manifest.id }}</small>
                  </td>
                  <td>
                    <orca-pill variant="purple">{{ originText(info.origin) }}</orca-pill>
                    <small class="mono">{{ info.spec }}</small>
                  </td>
                  <td class="mono">{{ shortVersion(info) }}</td>
                  <td class="mono" [attr.title]="info.integrity ?? ''">{{ shortIntegrity(info) }}</td>
                  <td>
                    {{ info.approvedByName ?? "–" }}
                    @if (info.approvedAt; as at) {
                      <small>{{ date(at) }}</small>
                    }
                  </td>
                  <td>
                    @if (confirming() === info.manifest.id) {
                      <button type="button" class="btn btn-sm btn-destructive" [disabled]="busy()" (click)="revoke(info)" data-testid="admin-connector-revoke-confirm">{{ t("admin.connectors.revoke") }}</button>
                      <button type="button" class="btn btn-sm btn-ghost" (click)="confirming.set(null)">{{ t("knowledge.form.cancel") }}</button>
                    } @else {
                      <button type="button" class="btn btn-sm" (click)="confirming.set(info.manifest.id)" data-testid="admin-connector-revoke">{{ t("admin.connectors.revoke") }}</button>
                    }
                  </td>
                </tr>
                @if (confirming() === info.manifest.id) {
                  <tr class="warn-row">
                    <td colspan="6">{{ t("admin.connectors.revokeConfirm", { name: info.manifest.name }) }}</td>
                  </tr>
                }
              }
            </tbody>
          </table>
        </div>
      }
      @if (revokeError(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      }

      <h2 class="gap">{{ t("admin.connectors.approveHeading") }}</h2>
      <form class="card approve" (submit)="$event.preventDefault(); approve()" data-testid="admin-connector-form">
        <p class="hint">{{ t("admin.connectors.approveText") }}</p>
        <fieldset class="origin" role="radiogroup">
          <legend>{{ t("admin.connectors.fields.origin") }}</legend>
          <label class="choice"><input type="radio" name="origin" value="npm" [checked]="origin() === 'npm'" (change)="origin.set('npm')" data-testid="approve-origin-npm" /> {{ t("admin.connectors.originNpm") }}</label>
          <label class="choice"><input type="radio" name="origin" value="github" [checked]="origin() === 'github'" (change)="origin.set('github')" data-testid="approve-origin-github" /> {{ t("admin.connectors.originGithub") }}</label>
        </fieldset>
        <div class="grid">
          <label>
            {{ origin() === "npm" ? t("admin.connectors.fields.specNpm") : t("admin.connectors.fields.specGithub") }}
            <input type="text" class="mono" [value]="spec()" (input)="spec.set(text($event))" [attr.placeholder]="origin() === 'npm' ? '@acme/orca-wiki-connector' : 'acme/orca-wiki-connector'" spellcheck="false" data-testid="approve-spec" />
            @if (fieldError("spec"); as message) {
              <span class="field-error" role="alert">{{ message }}</span>
            }
          </label>
          <label>
            {{ origin() === "npm" ? t("admin.connectors.fields.versionNpm") : t("admin.connectors.fields.versionGithub") }}
            <input type="text" class="mono" [value]="version()" (input)="version.set(text($event))" [attr.placeholder]="origin() === 'npm' ? '1.2.3' : '40-character commit SHA'" spellcheck="false" data-testid="approve-version" />
            @if (fieldError("version"); as message) {
              <span class="field-error" role="alert">{{ message }}</span>
            }
          </label>
          <label class="wide">
            {{ t("admin.connectors.fields.integrity") }}
            <input type="text" class="mono" [value]="integrity()" (input)="integrity.set(text($event))" placeholder="sha512-…" spellcheck="false" data-testid="approve-integrity" />
            <span class="hint">{{ origin() === "npm" ? t("admin.connectors.fields.integrityNpm") : t("admin.connectors.fields.integrityGithub") }}</span>
            @if (fieldError("integrity"); as message) {
              <span class="field-error" role="alert">{{ message }}</span>
            }
          </label>
          <label class="wide">
            {{ t("admin.connectors.fields.manifest") }}
            <textarea rows="9" class="mono" [value]="manifest()" (input)="manifest.set(text($event))" [attr.placeholder]="example" spellcheck="false" data-testid="approve-manifest"></textarea>
            <span class="hint">{{ t("admin.connectors.fields.manifestHint") }}</span>
            @if (fieldError("manifest"); as message) {
              <span class="field-error" role="alert" data-testid="approve-manifest-error">{{ message }}</span>
            }
          </label>
        </div>
        @if (approveError(); as message) {
          <p class="field-error" role="alert" data-testid="approve-error">{{ message }}</p>
        }
        @if (approved(); as name) {
          <p class="ok" role="status" data-testid="approve-done">{{ t("admin.connectors.approved", { name }) }}</p>
        }
        <div class="inline-actions">
          <button type="submit" class="btn btn-primary" [disabled]="busy()" data-testid="approve-submit">{{ busy() ? t("admin.connectors.approving") : t("admin.connectors.approve") }}</button>
        </div>
      </form>
    } @else {
      <p role="status" class="muted">{{ t("admin.page.loading") }}</p>
    }
  `,
  styles: `
    .gap {
      margin-block: calc(var(--spacing) * 6) 0;
    }
    h2.gap + .hint {
      margin-block: calc(var(--spacing) * 1) 0;
    }
    .cards {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(20rem, 1fr));
      gap: calc(var(--spacing) * 3);
      margin: calc(var(--spacing) * 3) 0 0;
      padding: 0;
      list-style: none;
    }
    .connector {
      display: grid;
      align-content: start;
      gap: calc(var(--spacing) * 2.5);
    }
    .connector-head {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 3);
    }
    .connector h3 {
      font-size: var(--text-base);
    }
    .connector p {
      margin: 0;
    }
    .icon {
      font-size: 1.6rem;
      color: var(--primary);
    }
    .facts {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 1.5);
    }
    .text {
      font-size: var(--text-sm);
      color: var(--muted-foreground);
    }
    .mono {
      font-family: var(--font-mono);
      font-size: var(--text-xs);
    }
    td small {
      display: block;
      color: var(--muted-foreground);
    }
    .warn-row td {
      background: var(--warning-bg);
      color: var(--warning-fg);
      font-size: var(--text-sm);
    }
    .approve {
      display: grid;
      gap: calc(var(--spacing) * 4);
      max-inline-size: 56rem;
    }
    .approve p {
      margin: 0;
    }
    .origin {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2) calc(var(--spacing) * 5);
      margin: 0;
      padding: 0;
      border: 0;
    }
    .origin legend {
      margin-block-end: calc(var(--spacing) * 2);
      padding: 0;
      font-weight: 600;
    }
    .choice {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(18rem, 1fr));
      gap: calc(var(--spacing) * 4);
    }
    .grid label {
      display: grid;
      align-content: start;
      gap: calc(var(--spacing) * 1.5);
    }
    .wide {
      grid-column: 1 / -1;
    }
    .ok {
      color: var(--success-fg);
      font-weight: 600;
    }
  `,
})
export class AdminConnectorsPage implements OnInit {
  private readonly api = inject(KnowledgeConnectorsApi);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly t = t;
  protected readonly example = MANIFEST_EXAMPLE;
  protected readonly connectors = signal<readonly ConnectorInfo[] | undefined>(undefined);
  protected readonly loadError = signal<string | null>(null);
  protected readonly forbidden = signal(false);
  protected readonly confirming = signal<string | null>(null);
  protected readonly revokeError = signal<string | null>(null);
  protected readonly busy = signal(false);

  protected readonly origin = signal<Origin>("npm");
  protected readonly spec = signal("");
  protected readonly version = signal("");
  protected readonly integrity = signal("");
  protected readonly manifest = signal("");
  protected readonly errors = signal<Readonly<Record<string, string>>>({});
  protected readonly approveError = signal<string | null>(null);
  protected readonly approved = signal<string | null>(null);

  ngOnInit(): void {
    this.load();
  }

  protected load(): void {
    this.api
      .listConnectors()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          this.connectors.set(response.connectors);
          this.loadError.set(null);
        },
        error: (error: unknown) => {
          if (error instanceof HttpErrorResponse && error.status === 403) {
            this.forbidden.set(true);
          } else {
            this.loadError.set(apiErrorMessage(error, t("admin.connectors.loadFailed")));
          }
        },
      });
  }

  protected builtin(list: readonly ConnectorInfo[]): readonly ConnectorInfo[] {
    return list.filter((info) => info.origin === "builtin");
  }

  protected external(list: readonly ConnectorInfo[]): readonly ConnectorInfo[] {
    return list.filter((info) => info.origin !== "builtin");
  }

  protected originText(value: "builtin" | "npm" | "github"): string {
    return originLabel(value);
  }

  protected icon(id: string): string {
    return connectorIcon(id);
  }

  protected secretCount(info: ConnectorInfo): number {
    return info.manifest.settings.filter((field) => field.secret).length;
  }

  protected shortVersion(info: ConnectorInfo): string {
    return info.origin === "github" ? info.version.slice(0, 10) : info.version;
  }

  protected shortIntegrity(info: ConnectorInfo): string {
    return info.integrity === null ? "–" : `${info.integrity.slice(0, 16)}…`;
  }

  protected date(iso: string): string {
    return formatDateTime(iso, { dateStyle: "medium" });
  }

  protected text(event: Event): string {
    const target = event.target;
    return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target.value : "";
  }

  protected fieldError(key: string): string | null {
    return this.errors()[key] ?? null;
  }

  protected revoke(info: ConnectorInfo): void {
    this.busy.set(true);
    this.revokeError.set(null);
    this.api
      .revokeConnector(info.manifest.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.busy.set(false);
          this.confirming.set(null);
          this.connectors.update((list) => list?.filter((other) => other.manifest.id !== info.manifest.id));
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.revokeError.set(apiErrorMessage(error, t("admin.connectors.revokeFailed")));
        },
      });
  }

  /** Checks the form like the server does, then sends it. */
  protected approve(): void {
    this.approveError.set(null);
    this.approved.set(null);
    const errors: Record<string, string> = {};
    let manifest: ConnectorManifest | undefined;
    try {
      const parsed = ConnectorManifest.safeParse(JSON.parse(this.manifest()));
      if (parsed.success) {
        manifest = parsed.data;
      } else {
        const issue = parsed.error.issues[0];
        errors["manifest"] = issue === undefined ? t("admin.connectors.manifestInvalid") : `${issue.path.join(".") || "manifest"}: ${issue.message}`;
      }
    } catch {
      errors["manifest"] = t("admin.connectors.manifestNotJson");
    }
    const integrity = this.integrity().trim();
    const request = {
      origin: this.origin(),
      spec: this.spec(),
      version: this.version(),
      ...(integrity === "" ? {} : { integrity }),
      manifest: manifest ?? { id: "x", name: "x", version: "1", capabilities: ["list" as const], settings: [] },
    };
    const checked = ApproveConnectorRequest.safeParse(request);
    if (!checked.success) {
      for (const issue of checked.error.issues) {
        const key = String(issue.path[0] ?? "");
        if (key !== "manifest" && key !== "" && errors[key] === undefined) {
          errors[key] = issue.message;
        }
      }
    }
    this.errors.set(errors);
    if (Object.keys(errors).length > 0 || !checked.success || manifest === undefined) {
      return;
    }
    this.busy.set(true);
    this.api
      .approveConnector(checked.data)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (info) => {
          this.busy.set(false);
          this.approved.set(info.manifest.name);
          this.spec.set("");
          this.version.set("");
          this.integrity.set("");
          this.manifest.set("");
          this.load();
        },
        error: (error: unknown) => {
          this.busy.set(false);
          this.approveError.set(apiErrorMessage(error, t("admin.connectors.approveFailed")));
        },
      });
  }
}
