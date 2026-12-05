import { DOCUMENT } from "@angular/common";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ActivatedRoute, RouterLink } from "@angular/router";
import { type CreateRegistrationTokenResponse, type Host, MAX_RUNNERS_LIMIT } from "@orca/protocol";
import { catchError, filter, map, of, startWith, switchMap, tap, timer } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { AuthState } from "../auth/auth-state";
import { capabilityText, hostStatusLabel } from "./host-labels";

type PageState =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "loaded"; readonly workspaceId: string; readonly hosts: readonly Host[] };

const REFRESH_MS = 5000;

/** Hosts eines Workspaces: Join-Befehl erzeugen (FR-HOST-01), Status und Besitzer (FR-HOST-04), eigene Hosts verwalten (FR-HOST-05/06). */
@Component({
  selector: "orca-hosts-page",
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let current = state();
    @switch (current.kind) {
      @case ("loading") {
        <p role="status">Hosts werden geladen …</p>
      }
      @case ("error") {
        <p role="alert" class="error">Der Workspace wurde nicht gefunden oder die Hosts konnten nicht geladen werden.</p>
        <a routerLink="/">Zur Startseite</a>
      }
      @case ("loaded") {
        <p><a [routerLink]="['/w', current.workspaceId]">« Zurück zum Workspace</a></p>
        <h1>Hosts</h1>
        <p>
          Ein Host ist Ihre Maschine, auf der die Agenten laufen. Ihre CLI-Logins bleiben auf dieser Maschine und werden nie an Orca übertragen.
        </p>

        <h2>Eigene Maschine verbinden</h2>
        <p>Voraussetzungen auf der Maschine:</p>
        <ul>
          <li><strong>Docker</strong> ist installiert und läuft (Runner laufen immer als Docker-Container).</li>
          <li>
            Sie sind bei der <strong>Claude Code CLI</strong> angemeldet (<code>claude</code>, danach <code>/login</code>); die Anmeldung wird
            read-only in den Runner übernommen.
          </li>
          <li>Für private Repositories: Git-Zugang per SSH-Schlüssel oder <code>~/.git-credentials</code> auf der Maschine.</li>
          <li><code>orca-host</code> ist installiert.</li>
        </ul>
        <button type="button" (click)="createToken(current.workspaceId)" [disabled]="creating()" data-testid="create-token">
          Join-Befehl erzeugen
        </button>
        @if (tokenError(); as message) {
          <p class="field-error" role="alert" data-testid="token-error">{{ message }}</p>
        }
        @if (token(); as created) {
          <div class="link-box" role="status">
            <label for="join-command">Befehl (wird nur jetzt angezeigt, einmalig verwendbar, gültig bis {{ formatTime(created.expiresAt) }})</label>
            <div class="inline-actions">
              <input id="join-command" readonly [value]="created.join" data-testid="join-command" />
              <button type="button" (click)="copy(created.join)">Kopieren</button>
            </div>
            @if (copied()) {
              <p class="hint">Befehl kopiert.</p>
            }
            <p class="hint">Danach auf der Maschine <code>orca-host run</code> ausführen, damit sie sich verbindet.</p>
          </div>
        }

        <h2>Hosts im Workspace</h2>
        @if (actionError(); as message) {
          <p class="field-error" role="alert" data-testid="host-action-error">{{ message }}</p>
        }
        @if (current.hosts.length === 0) {
          <p>Es sind noch keine Hosts verbunden.</p>
        } @else {
          <table class="table" data-testid="host-list">
            <thead>
              <tr><th>Name</th><th>Besitzer</th><th>Status</th><th>Capabilities</th><th>Runner</th><th></th></tr>
            </thead>
            <tbody>
              @for (host of current.hosts; track host.id) {
                <tr>
                  <td>{{ host.name }}</td>
                  <td>{{ host.ownerName }}</td>
                  <td data-testid="host-status">{{ statusLabel(host) }}</td>
                  <td>{{ capabilities(host) }}</td>
                  <td>{{ host.activeRunners }} / {{ host.maxRunners }}</td>
                  <td>
                    @if (isOwn(host)) {
                      <div class="inline-actions">
                        <button type="button" (click)="togglePause(current.workspaceId, host)">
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
                        <button type="button" (click)="remove(current.workspaceId, host)">Entfernen</button>
                      </div>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        }
      }
    }
  `,
  styles: `
    .link-box {
      margin: 1rem 0;
      padding: 0.75rem;
      background: #ddf4ff;
      border-radius: 0.25rem;
    }
    .link-box input {
      flex: 1;
      padding: 0.5rem;
      font: inherit;
    }
    .number {
      width: 4rem;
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
