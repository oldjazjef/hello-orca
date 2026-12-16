import { DOCUMENT } from "@angular/common";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute, RouterLink } from "@angular/router";
import { type AgentLoginStatus, type CreateRegistrationTokenResponse, type Host, LOGIN_PROVIDER_LABELS, type LoginProvider, LoginProvider as LoginProviderSchema, MAX_RUNNERS_LIMIT } from "@orca/protocol";
import { catchError, filter, finalize, map, of, startWith, switchMap, tap, timer } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { AuthState } from "../auth/auth-state";
import { EmptyState } from "../ui/empty-state";
import { PageHeader } from "../ui/page-header";
import { Pill, type PillVariant } from "../ui/pill";
import { capabilityText, hostStatusLabel, LOGIN_STATE_LABELS, LOGIN_STATE_VARIANTS, loginActionLabel, loginSourceText } from "./host-labels";
import { formatTime, t } from "../i18n/i18n";
import { WorkspaceState } from "../workspace/workspace-state";
import { LoginDialog } from "./login-dialog";

/** Sign-in whose dialog is currently open. */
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
/** Time the host gets to report its sign-ins after «Check again» before the page reloads them. */
const RECHECK_SETTLE_MS = 1500;

/** Hosts of a workspace: create the join command (FR-HOST-01), status and owner (FR-HOST-04), manage own hosts (FR-HOST-05/06). */
@Component({
  selector: "orca-hosts-page",
  imports: [RouterLink, EmptyState, PageHeader, Pill, LoginDialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: "page" },
  template: `
    @let current = state();
    @switch (current.kind) {
      @case ("loading") {
        <p role="status" class="muted">{{ t("host.page.loading") }}</p>
      }
      @case ("error") {
        <div class="stack">
          <p role="alert" class="error">{{ t("host.page.notFound") }}</p>
          <a routerLink="/">{{ t("host.page.home") }}</a>
        </div>
      }
      @case ("loaded") {
        <orca-page-header
          [heading]="t('host.page.heading')"
          [description]="t('host.page.description')"
        />

        <section class="section" aria-labelledby="hosts-list-heading">
          <h2 id="hosts-list-heading">{{ t("host.page.listHeading") }}</h2>
          @if (actionError(); as message) {
            <p class="field-error" role="alert" data-testid="host-action-error">{{ message }}</p>
          }
          @if (current.hosts.length === 0) {
            <orca-empty-state [heading]="t('host.page.emptyHeading')" [description]="t('host.page.emptyDescription')" />
          } @else {
            <div class="table-wrap">
              <table data-testid="host-list">
                <thead>
                  <tr><th>{{ t("host.page.columns.name") }}</th><th>{{ t("host.page.columns.owner") }}</th><th>{{ t("host.page.columns.status") }}</th><th>{{ t("host.page.columns.capabilities") }}</th><th>{{ t("host.page.columns.runners") }}</th><th><span class="sr-only">{{ t("host.page.columns.actions") }}</span></th></tr>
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
                              {{ host.status === "paused" ? t("host.page.resume") : t("host.page.pause") }}
                            </button>
                            <label [for]="'max-' + host.id" class="hint">{{ t("host.page.max") }}</label>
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
                            <button type="button" class="btn btn-sm btn-destructive" (click)="remove(current.workspaceId, host)">{{ t("host.page.remove") }}</button>
                          </div>
                        } @else if (canManage(current.workspaceId)) {
                          <div class="inline-actions end">
                            <button type="button" class="btn btn-sm btn-destructive" (click)="remove(current.workspaceId, host)">{{ t("host.page.remove") }}</button>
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
            <h2 id="logins-heading">{{ t("host.page.loginsHeading") }}</h2>
            <p class="muted">
              {{ t("host.page.loginsIntro") }}
            </p>
            @for (host of current.hosts; track host.id) {
              <div class="card logins" [attr.data-testid]="'logins-' + host.id">
                <div class="logins-head">
                  <span class="host-name"><span class="status-dot" [class]="'status-dot ' + dot(host)" aria-hidden="true"></span>{{ host.name }}</span>
                  <span class="muted">{{ host.ownerName }}</span>
                  @if (isOwn(host) && host.logins !== null) {
                    <button
                      type="button"
                      class="btn btn-sm recheck"
                      [disabled]="rechecking().has(host.id)"
                      [attr.aria-busy]="rechecking().has(host.id)"
                      (click)="recheck(current.workspaceId, host)"
                      [title]="t('host.page.recheckTitle')"
                    >{{ t("host.page.recheck") }}</button>
                  }
                </div>
                @if (host.logins === null) {
                  <p class="muted">{{ t("host.page.noLoginStatus") }}</p>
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
          <h2 id="connect-heading">{{ t("host.page.connectHeading") }}</h2>
          <p>{{ t("host.page.requirementsIntro") }}</p>
          <ul class="requirements">
            <li><strong>Docker</strong> {{ t("host.page.requirementDocker") }}</li>
            <li>
              {{ t("host.page.requirementLogins", { claude: "Claude", codex: "Codex", github: "GitHub" }) }}
            </li>
            <li>{{ t("host.page.requirementGit", { file: "~/.git-credentials" }) }}</li>
          </ul>
          <div>
            <button type="button" class="btn btn-primary" (click)="createToken(current.workspaceId)" [disabled]="creating()" data-testid="create-token">
              {{ t("host.page.createToken") }}
            </button>
          </div>
          @if (tokenError(); as message) {
            <p class="field-error" role="alert" data-testid="token-error">{{ message }}</p>
          }
          @if (token(); as created) {
            <div class="notice stack" role="status">
              <p>{{ t("host.page.setupIntro", { time: formatTime(created.expiresAt) }) }}</p>
              <label for="setup-windows">{{ t("host.page.setupWindows") }}</label>
              <div class="inline-actions">
                <input id="setup-windows" class="grow command" readonly [value]="created.setup.windows" data-testid="setup-windows" />
                <button type="button" (click)="copy(created.setup.windows)">{{ t("host.page.copy") }}</button>
              </div>
              <label for="setup-unix">{{ t("host.page.setupUnix") }}</label>
              <div class="inline-actions">
                <input id="setup-unix" class="grow command" readonly [value]="created.setup.unix" data-testid="setup-unix" />
                <button type="button" (click)="copy(created.setup.unix)">{{ t("host.page.copy") }}</button>
              </div>
              @if (copied()) {
                <p>{{ t("host.page.copied") }}</p>
              }
              <p class="hint">{{ t("host.page.setupHint") }}</p>
              <details class="stack">
                <summary>{{ t("host.page.manualSummary") }}</summary>
                <label for="join-command">{{ t("host.page.commandLabel", { time: formatTime(created.expiresAt) }) }}</label>
                <div class="inline-actions">
                  <input id="join-command" class="grow command" readonly [value]="created.join" data-testid="join-command" />
                  <button type="button" (click)="copy(created.join)">{{ t("host.page.copy") }}</button>
                </div>
                <p>{{ t("host.page.runCommand", { command: "orca-host run" }) }}</p>
              </details>
            </div>
          }
        </section>
      }
    }
  `,
  styles: `
    .command {
      font-family: var(--font-mono);
      font-size: 0.85em;
    }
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

  protected readonly t = t;
  protected readonly maxLimit = MAX_RUNNERS_LIMIT;
  protected readonly state = signal<PageState>({ kind: "loading" });
  protected readonly creating = signal(false);
  protected readonly token = signal<CreateRegistrationTokenResponse | null>(null);
  protected readonly tokenError = signal<string | null>(null);
  protected readonly copied = signal(false);
  protected readonly actionError = signal<string | null>(null);
  protected readonly openedLogin = signal<OpenLogin | null>(null);
  /** Hosts whose sign-ins are being checked again: their button shows a spinner. */
  protected readonly rechecking = signal<ReadonlySet<string>>(new Set());
  /** Sign-in from a link («Sign in now» on a waiting job): opens as soon as the hosts are loaded. */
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
        // On open and every few seconds afterwards, so status changes (online/offline) become visible.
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
    this.setRechecking(host.id, true);
    this.api
      .recheckLogins(workspaceId, host.id)
      .pipe(
        // The host reports the new state shortly after; reload then so the result is visible right away.
        switchMap(() => timer(RECHECK_SETTLE_MS)),
        switchMap(() => this.api.listHosts(workspaceId)),
        finalize(() => {
          this.setRechecking(host.id, false);
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (list) => {
          const current = this.state();
          if (current.kind === "loaded" && current.workspaceId === workspaceId) {
            this.state.set({ kind: "loaded", workspaceId, hosts: list.hosts });
          }
        },
        error: (error: unknown) => {
          this.actionError.set(apiErrorMessage(error, t("host.page.recheckFailed")));
        },
      });
  }

  private setRechecking(hostId: string, active: boolean): void {
    this.rechecking.update((current) => {
      const next = new Set(current);
      if (active) {
        next.add(hostId);
      } else {
        next.delete(hostId);
      }
      return next;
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

  /** Owners and admins may also remove other members' hosts. */
  protected canManage(workspaceId: string): boolean {
    const role = this.workspaceState.workspaces().find((workspace) => workspace.id === workspaceId)?.role;
    return role === "owner" || role === "admin";
  }

  protected formatTime(iso: string): string {
    return formatTime(iso);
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
          this.tokenError.set(apiErrorMessage(error, t("host.page.tokenFailed")));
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
    this.change(workspaceId, host, this.api.updateHost(workspaceId, host.id, { paused: host.status !== "paused" }), t("host.page.changeFailed"));
  }

  protected setMax(workspaceId: string, host: Host, value: string): void {
    const maxRunners = Number(value);
    if (!Number.isInteger(maxRunners) || maxRunners < 1 || maxRunners > MAX_RUNNERS_LIMIT) {
      this.actionError.set(t("host.page.maxRange", { max: MAX_RUNNERS_LIMIT }));
      return;
    }
    if (maxRunners !== host.maxRunners) {
      this.change(workspaceId, host, this.api.updateHost(workspaceId, host.id, { maxRunners }), t("host.page.limitFailed"));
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
          this.actionError.set(apiErrorMessage(error, t("host.page.removeFailed")));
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
