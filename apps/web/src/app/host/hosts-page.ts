import { DOCUMENT } from "@angular/common";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute, RouterLink } from "@angular/router";
import { type AgentLoginStatus, type CreateRegistrationTokenResponse, type Host, LOGIN_PROVIDER_LABELS, type LoginProvider, LoginProvider as LoginProviderSchema, MAX_RUNNERS_LIMIT } from "@orca/protocol";
import { catchError, filter, map, of, startWith, switchMap, tap, timer } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { AuthState } from "../auth/auth-state";
import { EmptyState } from "../ui/empty-state";
import { PageHeader } from "../ui/page-header";
import { Pill, type PillVariant } from "../ui/pill";
import { capabilityText, hostStatusLabel, LOGIN_STATE_LABELS, LOGIN_STATE_VARIANTS, loginActionLabel, loginSourceText } from "./host-labels";
import { WorkspaceState } from "../workspace/workspace-state";
import { LoginDialog } from "./login-dialog";

/** Anmeldung, deren Dialog gerade offen ist. */
interface OpenLogin {
  readonly hostId: string;
  readonly hostName: string;
  readonly provider: LoginProvider;
}

type PageState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "loaded"; readonly workspaceId: string; readonly hosts: readonly Host[] };

const REFRESH_MS = 5000;

/** Hosts eines Workspaces: Join-Befehl erzeugen (FR-HOST-01), Status und Besitzer (FR-HOST-04), eigene Hosts verwalten (FR-HOST-05/06). */
@Component({
  selector: "orca-hosts-page",
  imports: [RouterLink, EmptyState, PageHeader, Pill, LoginDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: "page" },
  template: `
    @let current = state();
    @switch (current.kind) {
      @case ("loading") {
        <p role="status" class="muted">Hosts werden geladen …</p>
      }
      @case ("error") {
        <div class="stack">
          <p role="alert" class="error">Der Workspace wurde nicht gefunden oder die Hosts konnten nicht geladen werden.</p>
          <a routerLink="/">Zur Startseite</a>
        </div>
      }
      @case ("loaded") {
        <orca-page-header
          heading="Hosts"
          description="Ein Host ist Ihre Maschine, auf der die Agenten laufen. Ihre CLI-Logins bleiben auf dieser Maschine und werden nie an hello-orca übertragen."
        />

        <section class="section" aria-labelledby="hosts-list-heading">
          <h2 id="hosts-list-heading">Hosts im Workspace</h2>
          @if (actionError(); as message) {
            <p class="field-error" role="alert" data-testid="host-action-error">{{ message }}</p>
          }
          @if (current.hosts.length === 0) {
            <orca-empty-state heading="Noch keine Hosts verbunden" description="Verbinden Sie Ihre Maschine mit dem Join-Befehl weiter unten, damit Agenten dort arbeiten können." />
          } @else {
            <div class="table-wrap">
              <table data-testid="host-list">
                <thead>
                  <tr><th>Name</th><th>Besitzer</th><th>Status</th><th>Capabilities</th><th>Runner</th><th><span class="sr-only">Aktionen</span></th></tr>
                </thead>
                <tbody>
                  @for (host of current.hosts; track host.id) {
                    <tr>
                      <td>
                        <span class="host-name"><span class="status-dot" [class]="'status-dot ' + dot(host)" aria-hidden="true"></span>{{ host.name }}</span>
                      </td>
                      <td>{{ host.ownerName }}</td>
                      <td data-testid="host-status"><orca-pill [variant]="variant(host)">{{ statusLabel(host) }}</orca-pill></td>
                      <td class="muted">{{ capabilities(host) }}</td>
                      <td>{{ host.activeRunners }} / {{ host.maxRunners }}</td>
                      <td>
                        @if (isOwn(host)) {
                          <div class="inline-actions end">
                            <button type="button" class="btn btn-sm" (click)="togglePause(current.workspaceId, host)">
                              {{ host.status === "paused" ? "Fortsetzen" : "Pausieren" }}
                            </button>
                            <label [for]="'max-' + host.id" class="hint">Max.</label>
                            <input
                              #max
                              [id]="'max-' + host.id"
                              type="number"
                              min="1"
                              [max]="maxLimit"
                              [value]="host.maxRunners"
                              (change)="setMax(current.workspaceId, host, max.value)"
                              class="number"
                            />
                            <button type="button" class="btn btn-sm btn-destructive" (click)="remove(current.workspaceId, host)">Entfernen</button>
                          </div>
                        } @else if (canManage(current.workspaceId)) {
                          <div class="inline-actions end">
                            <button type="button" class="btn btn-sm btn-destructive" (click)="remove(current.workspaceId, host)">Entfernen</button>
                          </div>
                        }
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        </section>

        @if (current.hosts.length > 0) {
          <section class="section" aria-labelledby="logins-heading">
            <h2 id="logins-heading">Anmeldungen der Agents</h2>
            <p class="muted">
              Damit Claude, Codex und GitHub in den Runnern arbeiten können, braucht jeder Host einen gültigen Login. Melden Sie sich hier an
              oder erneuern Sie ihn; die Zugangsdaten bleiben auf dem Host.
            </p>
            @for (host of current.hosts; track host.id) {
              <div class="card logins" [attr.data-testid]="'logins-' + host.id">
                <div class="logins-head">
                  <span class="host-name"><span class="status-dot" [class]="'status-dot ' + dot(host)" aria-hidden="true"></span>{{ host.name }}</span>
                  <span class="muted">{{ host.ownerName }}</span>
                  @if (isOwn(host) && host.logins !== null) {
                    <button type="button" class="btn btn-sm recheck" (click)="recheck(current.workspaceId, host)" title="Nach einer Anmeldung im Terminal">Erneut prüfen</button>
                  }
                </div>
                @if (host.logins === null) {
                  <p class="muted">Dieser Host meldet noch keinen Anmeldestatus. Bitte orca-host aktualisieren und neu starten.</p>
                } @else {
                  <ul class="login-list">
                    @for (login of host.logins; track login.provider) {
                      <li class="login-row" [attr.data-testid]="'login-' + login.provider">
                        <span class="provider">{{ providerLabel(login.provider) }}</span>
                        <orca-pill [variant]="loginVariant(login)">{{ loginLabel(login) }}</orca-pill>
                        <span class="muted source">
                          {{ sourceText(login) }}
                          @if (login.state === "expired" && login.detail !== undefined) {
                            <span class="reason">· {{ login.detail }}</span>
                          }
                        </span>
                        @if (isOwn(host)) {
                          <button
                            type="button"
                            class="btn btn-sm"
                            [class.btn-primary]="login.state === 'expired' || login.state === 'missing'"
                            [disabled]="host.status === 'offline'"
                            (click)="openLogin(host, login.provider)"
                            [attr.data-testid]="'login-action-' + login.provider"
                          >
                            {{ actionLabel(login) }}
                          </button>
                        }
                      </li>
                    }
                  </ul>
                }
              </div>
            }
          </section>
        }

        @if (openedLogin(); as opened) {
          <orca-login-dialog
            [workspaceId]="current.workspaceId"
            [hostId]="opened.hostId"
            [hostName]="opened.hostName"
            [provider]="opened.provider"
            (done)="closeLogin()"
          />
        }

        <section class="card section" aria-labelledby="connect-heading">
          <h2 id="connect-heading">Eigene Maschine verbinden</h2>
          <p>Voraussetzungen auf der Maschine:</p>
          <ul class="requirements">
            <li><strong>Docker</strong> ist installiert und läuft (Runner laufen immer als Docker-Container).</li>
            <li>
              Anmelden bei <strong>Claude</strong>, <strong>Codex</strong> und <strong>GitHub</strong> können Sie sich danach direkt hier unter
              «Anmeldungen der Agents». Ein Login der CLIs im Terminal wird ebenfalls übernommen, vor jedem Job frisch.
            </li>
            <li>Für private Repositories: Git-Zugang per SSH-Schlüssel oder <code>~/.git-credentials</code> auf der Maschine.</li>
            <li><code>orca-host</code> ist installiert.</li>
          </ul>
          <div>
            <button type="button" class="btn btn-primary" (click)="createToken(current.workspaceId)" [disabled]="creating()" data-testid="create-token">
              Join-Befehl erzeugen
            </button>
          </div>
          @if (tokenError(); as message) {
            <p class="field-error" role="alert" data-testid="token-error">{{ message }}</p>
          }
          @if (token(); as created) {
            <div class="notice stack" role="status">
              <label for="join-command">Befehl (wird nur jetzt angezeigt, einmalig verwendbar, gültig bis {{ formatTime(created.expiresAt) }})</label>
              <div class="inline-actions">
                <input id="join-command" class="grow" readonly [value]="created.join" data-testid="join-command" />
                <button type="button" (click)="copy(created.join)">Kopieren</button>
              </div>
              @if (copied()) {
                <p>Befehl kopiert.</p>
              }
              <p>Danach auf der Maschine <code>orca-host run</code> ausführen, damit sie sich verbindet.</p>
            </div>
          }
        </section>
      }
    }
  `,
  styles: `
    .number {
      inline-size: 4.5rem;
      min-block-size: 2rem;
    }
    .grow {
      flex: 1;
    }
    .end {
      justify-content: flex-end;
    }
    .host-name {
      display: inline-flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      font-weight: 500;
    }
    .logins {
      display: grid;
      gap: calc(var(--spacing) * 3);
      margin-block-end: calc(var(--spacing) * 3);
    }
    .logins-head {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 3);
    }
    .recheck {
      margin-inline-start: auto;
    }
    .login-list {
      display: grid;
      gap: calc(var(--spacing) * 2);
      margin: 0;
      padding: 0;
      list-style: none;
    }
    .login-row {
      display: grid;
      grid-template-columns: 5rem auto 1fr auto;
      align-items: center;
      gap: calc(var(--spacing) * 3);
      padding-block: calc(var(--spacing) * 1.5);
      border-block-start: var(--border-width) solid var(--border);
    }
    .provider {
      font-weight: 600;
    }
    .source {
      font-size: var(--text-sm);
    }
    .reason {
      color: var(--danger-fg);
    }
    @media (max-width: 40rem) {
      .login-row {
        grid-template-columns: auto 1fr auto;
      }
      .source {
        grid-column: 1 / -1;
        grid-row: 2;
      }
    }
    .requirements {
      display: grid;
      gap: var(--spacing);
      margin: 0;
      padding-inline-start: 1.25rem;
    }
  `,
})
export class HostsPage {
  private readonly api = inject(ApiClient);
  private readonly route = inject(ActivatedRoute);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);
  private readonly authState = inject(AuthState);
  private readonly workspaceState = inject(WorkspaceState);

  protected readonly maxLimit = MAX_RUNNERS_LIMIT;
  protected readonly state = signal<PageState>({ kind: "loading" });
  protected readonly creating = signal(false);
  protected readonly token = signal<CreateRegistrationTokenResponse | null>(null);
  protected readonly tokenError = signal<string | null>(null);
  protected readonly copied = signal(false);
  protected readonly actionError = signal<string | null>(null);
  protected readonly openedLogin = signal<OpenLogin | null>(null);
  /** Anmeldung aus einem Link («Jetzt anmelden» an einem wartenden Job): öffnet sich, sobald die Hosts geladen sind. */
  private pendingLogin: { readonly hostId: string; readonly provider: LoginProvider } | undefined;

  constructor() {
    const query = this.route.snapshot.queryParamMap;
    const provider = LoginProviderSchema.safeParse(query.get("provider"));
    const loginHost = query.get("login");
    if (loginHost !== null && provider.success) {
      this.pendingLogin = { hostId: loginHost, provider: provider.data };
    }
    this.route.paramMap
      .pipe(
        map((params) => params.get("workspaceId")),
        filter((id) => id !== null),
        tap(() => {
          this.state.set({ kind: "loading" });
          this.token.set(null);
        }),
        // Beim Öffnen und danach alle paar Sekunden, damit Statuswechsel (online/offline) sichtbar werden.
        switchMap((id) =>
          timer(REFRESH_MS, REFRESH_MS).pipe(
            startWith(0),
            switchMap(() =>
              this.api.listHosts(id).pipe(
                map((list): PageState => ({ kind: "loaded", workspaceId: id, hosts: list.hosts })),
                catchError(() => of<PageState | undefined>(undefined)),
              ),
            ),
          ),
        ),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe((next) => {
        if (next !== undefined) {
          this.state.set(next);
          this.openPendingLogin(next);
        } else if (this.state().kind === "loading") {
          this.state.set({ kind: "error" });
        }
      });
  }

  protected providerLabel(provider: LoginProvider): string {
    return LOGIN_PROVIDER_LABELS[provider];
  }

  protected loginLabel(login: AgentLoginStatus): string {
    return LOGIN_STATE_LABELS[login.state];
  }

  protected loginVariant(login: AgentLoginStatus): PillVariant {
    return LOGIN_STATE_VARIANTS[login.state];
  }

  protected sourceText(login: AgentLoginStatus): string {
    return loginSourceText(login);
  }

  protected actionLabel(login: AgentLoginStatus): string {
    return loginActionLabel(login);
  }

  protected openLogin(host: Host, provider: LoginProvider): void {
    this.actionError.set(null);
    this.openedLogin.set({ hostId: host.id, hostName: host.name, provider });
  }

  protected closeLogin(): void {
    this.openedLogin.set(null);
  }

  protected recheck(workspaceId: string, host: Host): void {
    this.actionError.set(null);
    this.api
      .recheckLogins(workspaceId, host.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        error: (error: unknown) => {
          this.actionError.set(apiErrorMessage(error, "Die Anmeldungen konnten nicht neu geprüft werden."));
        },
      });
  }

  private openPendingLogin(state: PageState): void {
    const pending = this.pendingLogin;
    if (pending === undefined || state.kind !== "loaded") {
      return;
    }
    this.pendingLogin = undefined;
    const host = state.hosts.find((candidate) => candidate.id === pending.hostId);
    if (host !== undefined && this.isOwn(host) && host.logins !== null) {
      this.openLogin(host, pending.provider);
    }
  }

  protected statusLabel(host: Host): string {
    return hostStatusLabel(host);
  }

  protected variant(host: Host): PillVariant {
    if (host.status === "online") {
      return host.activeRunners >= host.maxRunners ? "warning" : "success";
    }
    return host.status === "paused" ? "warning" : "neutral";
  }

  protected dot(host: Host): string {
    if (host.status !== "online") {
      return "";
    }
    return host.activeRunners >= host.maxRunners ? "status-dot--busy" : "status-dot--online";
  }

  protected capabilities(host: Host): string {
    return capabilityText(host);
  }

  protected isOwn(host: Host): boolean {
    return host.ownerId === this.authState.user()?.id;
  }

  /** Owner und Admins dürfen auch die Hosts anderer Mitglieder entfernen. */
  protected canManage(workspaceId: string): boolean {
    const role = this.workspaceState.workspaces().find((workspace) => workspace.id === workspaceId)?.role;
    return role === "owner" || role === "admin";
  }

  protected formatTime(iso: string): string {
    return new Date(iso).toLocaleTimeString("de-CH", { hour: "2-digit", minute: "2-digit" });
  }

  protected createToken(workspaceId: string): void {
    this.creating.set(true);
    this.tokenError.set(null);
    this.copied.set(false);
    this.api
      .createHostRegistrationToken(workspaceId)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (created) => {
          this.creating.set(false);
          this.token.set(created);
        },
        error: (error: unknown) => {
          this.creating.set(false);
          this.tokenError.set(apiErrorMessage(error, "Der Join-Befehl konnte nicht erzeugt werden."));
        },
      });
  }

  protected copy(text: string): void {
    const clipboard = this.document.defaultView?.navigator.clipboard;
    if (clipboard === undefined) {
      return;
    }
    clipboard.writeText(text).then(
      () => {
        this.copied.set(true);
      },
      () => {
        this.copied.set(false);
      },
    );
  }

  protected togglePause(workspaceId: string, host: Host): void {
    this.change(workspaceId, host, this.api.updateHost(workspaceId, host.id, { paused: host.status !== "paused" }), "Der Host konnte nicht geändert werden.");
  }

  protected setMax(workspaceId: string, host: Host, value: string): void {
    const maxRunners = Number(value);
    if (!Number.isInteger(maxRunners) || maxRunners < 1 || maxRunners > MAX_RUNNERS_LIMIT) {
      this.actionError.set(`Das Maximum muss zwischen 1 und ${String(MAX_RUNNERS_LIMIT)} liegen.`);
      return;
    }
    if (maxRunners !== host.maxRunners) {
      this.change(workspaceId, host, this.api.updateHost(workspaceId, host.id, { maxRunners }), "Das Limit konnte nicht geändert werden.");
    }
  }

  protected remove(workspaceId: string, host: Host): void {
    this.actionError.set(null);
    this.api
      .removeHost(workspaceId, host.id)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: () => {
          this.replace(workspaceId, (hosts) => hosts.filter((h) => h.id !== host.id));
        },
        error: (error: unknown) => {
          this.actionError.set(apiErrorMessage(error, "Der Host konnte nicht entfernt werden."));
        },
      });
  }

  private change(workspaceId: string, host: Host, request: ReturnType<ApiClient["updateHost"]>, failure: string): void {
    this.actionError.set(null);
    request.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (updated) => {
        this.replace(workspaceId, (hosts) => hosts.map((h) => (h.id === host.id ? updated : h)));
      },
      error: (error: unknown) => {
        this.actionError.set(apiErrorMessage(error, failure));
      },
    });
  }

  private replace(workspaceId: string, update: (hosts: readonly Host[]) => Host[]): void {
    const current = this.state();
    if (current.kind === "loaded") {
      this.state.set({ kind: "loaded", workspaceId, hosts: update(current.hosts) });
    }
  }
}
