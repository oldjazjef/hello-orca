import { DOCUMENT } from "@angular/common";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute, RouterLink } from "@angular/router";
import { type CreateRegistrationTokenResponse, type Host, MAX_RUNNERS_LIMIT } from "@orca/protocol";
import { catchError, filter, map, of, startWith, switchMap, tap, timer } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { AuthState } from "../auth/auth-state";
import { EmptyState } from "../ui/empty-state";
import { PageHeader } from "../ui/page-header";
import { Pill, type PillVariant } from "../ui/pill";
import { capabilityText, hostStatusLabel } from "./host-labels";

type PageState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "loaded"; readonly workspaceId: string; readonly hosts: readonly Host[] };

const REFRESH_MS = 5000;

/** Hosts eines Workspaces: Join-Befehl erzeugen (FR-HOST-01), Status und Besitzer (FR-HOST-04), eigene Hosts verwalten (FR-HOST-05/06). */
@Component({
  selector: "orca-hosts-page",
  imports: [RouterLink, EmptyState, PageHeader, Pill],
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
          description="Ein Host ist Ihre Maschine, auf der die Agenten laufen. Ihre CLI-Logins bleiben auf dieser Maschine und werden nie an Orca übertragen."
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
                        }
                      </td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        </section>

        <section class="card section" aria-labelledby="connect-heading">
          <h2 id="connect-heading">Eigene Maschine verbinden</h2>
          <p>Voraussetzungen auf der Maschine:</p>
          <ul class="requirements">
            <li><strong>Docker</strong> ist installiert und läuft (Runner laufen immer als Docker-Container).</li>
            <li>
              Sie sind bei der <strong>Claude Code CLI</strong> angemeldet (<code>claude</code>, danach <code>/login</code>); die Anmeldung wird
              read-only in den Runner übernommen.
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

  protected readonly maxLimit = MAX_RUNNERS_LIMIT;
  protected readonly state = signal<PageState>({ kind: "loading" });
  protected readonly creating = signal(false);
  protected readonly token = signal<CreateRegistrationTokenResponse | null>(null);
  protected readonly tokenError = signal<string | null>(null);
  protected readonly copied = signal(false);
  protected readonly actionError = signal<string | null>(null);

  constructor() {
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
        } else if (this.state().kind === "loading") {
          this.state.set({ kind: "error" });
        }
      });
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
