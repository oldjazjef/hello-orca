import { DOCUMENT } from "@angular/common";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, OnInit, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { isFinishedLoginFlow, LOGIN_PROVIDER_LABELS, LoginCode, type LoginFlow, type LoginProvider } from "@orca/protocol";
import { filter, switchMap, takeWhile, timer } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { Dialog } from "../ui/dialog";

/** Abfrageintervall, solange die Anmeldung läuft. */
export const LOGIN_POLL_MS = 1500;

/**
 * Anmeldung einer CLI auf einem Host direkt aus hello-orca: Der Host startet die Anmeldung, hier stehen Link und Gerätecode
 * des Anbieters; bei Claude fügt die Person danach den Code ein, den claude.ai anzeigt. Die Zugangsdaten bleiben auf dem
 * Host. Schliessen bricht eine laufende Anmeldung ab.
 */
@Component({
  selector: "orca-login-dialog",
  imports: [Dialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <orca-dialog [heading]="label() + ' auf ' + hostName() + ' anmelden'" (closed)="close()">
      @let current = flow();
      @if (startError(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      } @else if (current === null || current.state === "starting") {
        <p role="status" class="muted" data-testid="login-starting">Die Anmeldung wird auf {{ hostName() }} vorbereitet …</p>
      } @else {
        @switch (current.state) {
          @case ("succeeded") {
            <div class="notice notice--success stack" role="status" data-testid="login-succeeded">
              <strong>{{ label() }} ist angemeldet.</strong>
              <span>Der Login gilt ab dem nächsten Job. Jobs, die auf die Anmeldung gewartet haben, laufen jetzt weiter.</span>
            </div>
          }
          @case ("failed") {
            <p class="field-error" role="alert" data-testid="login-failed">{{ current.error ?? "Die Anmeldung ist fehlgeschlagen." }}</p>
          }
          @case ("cancelled") {
            <p role="status" class="muted">Die Anmeldung wurde abgebrochen.</p>
          }
          @default {
            <ol class="steps" data-testid="login-steps">
              @if (current.userCode; as code) {
                <li>
                  <span>Diesen Code kopieren:</span>
                  <span class="code-row">
                    <code class="device-code" data-testid="login-user-code">{{ code }}</code>
                    <button type="button" class="btn btn-sm" (click)="copy(code)">{{ copied() ? "Kopiert" : "Kopieren" }}</button>
                  </span>
                </li>
              }
              <li>
                <span>{{ current.userCode === undefined ? "Bei " + label() + " anmelden:" : "Anmeldeseite öffnen und den Code eingeben:" }}</span>
                @if (current.url; as url) {
                  <a class="btn btn-primary open" [href]="url" target="_blank" rel="noopener noreferrer" data-testid="login-open">Anmeldeseite öffnen ↗</a>
                }
              </li>
              @if (current.needsCode) {
                <li>
                  <label for="login-code">Den Code, den {{ label() }} nach der Anmeldung anzeigt, hier einfügen:</label>
                  <form class="code-row" (submit)="submit($event, codeInput.value)">
                    <input #codeInput id="login-code" class="grow" autocomplete="off" spellcheck="false" [disabled]="current.state === 'verifying'" data-testid="login-code" />
                    <button type="submit" class="btn btn-primary" [disabled]="current.state === 'verifying'">Bestätigen</button>
                  </form>
                  @if (codeError(); as message) {
                    <p class="field-error" role="alert">{{ message }}</p>
                  }
                </li>
              }
            </ol>
            <p role="status" class="muted">
              {{ current.state === "verifying" ? "Wird geprüft …" : current.needsCode ? "Wartet auf den Code …" : "hello-orca wartet auf die Bestätigung im Browser …" }}
            </p>
            <p class="hint">{{ hint() }}</p>
          }
        }
      }
      <div class="inline-actions end">
        @if (current !== null && (current.state === "failed" || current.state === "cancelled")) {
          <button type="button" class="btn" (click)="restart()">Erneut versuchen</button>
        }
        <button type="button" class="btn" (click)="close()" data-testid="login-close">
          {{ current === null || finished(current) ? "Schliessen" : "Abbrechen" }}
        </button>
      </div>
    </orca-dialog>
  `,
  styles: `
    .steps {
      display: grid;
      gap: calc(var(--spacing) * 4);
      margin: 0;
      padding-inline-start: 1.25rem;
    }
    .steps li {
      display: grid;
      gap: calc(var(--spacing) * 2);
    }
    .code-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .grow {
      flex: 1;
      min-inline-size: 12rem;
    }
    .device-code {
      font-size: var(--text-xl, 1.25rem);
      font-weight: 700;
      letter-spacing: 0.12em;
      padding: 0.25rem 0.6rem;
    }
    .open {
      justify-self: start;
    }
    .end {
      justify-content: flex-end;
    }
  `,
})
export class LoginDialog implements OnInit {
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);

  readonly workspaceId = input.required<string>();
  readonly hostId = input.required<string>();
  readonly hostName = input.required<string>();
  readonly provider = input.required<LoginProvider>();
  /** Der Dialog ist zu; `true`, wenn die Anmeldung gelungen ist. */
  readonly done = output<boolean>();

  protected readonly flow = signal<LoginFlow | null>(null);
  protected readonly startError = signal<string | null>(null);
  protected readonly codeError = signal<string | null>(null);
  protected readonly copied = signal(false);

  ngOnInit(): void {
    this.start();
  }

  protected label(): string {
    return LOGIN_PROVIDER_LABELS[this.provider()];
  }

  protected finished(flow: LoginFlow): boolean {
    return isFinishedLoginFlow(flow.state);
  }

  protected hint(): string {
    switch (this.provider()) {
      case "claude":
        return "hello-orca erzeugt dabei ein eigenes Token für ein Jahr. Es bleibt auf dem Host; der Login im Terminal bleibt davon unberührt.";
      case "codex":
        return "Melde dich mit deinem ChatGPT-Konto an. In den ChatGPT-Einstellungen muss die Anmeldung per Gerätecode für Codex erlaubt sein.";
      case "github":
        return "Der Login gilt für Push und Pull Requests der Runner auf diesem Host und bleibt dort.";
    }
  }

  protected restart(): void {
    this.flow.set(null);
    this.start();
  }

  protected submit(event: Event, value: string): void {
    event.preventDefault();
    const current = this.flow();
    const parsed = LoginCode.safeParse(value);
    if (current === null || !parsed.success) {
      this.codeError.set(parsed.success ? null : (parsed.error.issues[0]?.message ?? "Ungültiger Code."));
      return;
    }
    this.codeError.set(null);
    this.api
      .submitLoginCode(this.workspaceId(), this.hostId(), current.id, parsed.data)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (next) => {
          this.flow.set(next);
        },
        error: (error: unknown) => {
          this.codeError.set(apiErrorMessage(error, "Der Code konnte nicht übermittelt werden."));
        },
      });
  }

  protected copy(code: string): void {
    const clipboard = this.document.defaultView?.navigator.clipboard;
    clipboard?.writeText(code).then(
      () => {
        this.copied.set(true);
      },
      () => undefined,
    );
  }

  protected close(): void {
    const current = this.flow();
    if (current !== null && !isFinishedLoginFlow(current.state)) {
      this.api.cancelLogin(this.workspaceId(), this.hostId(), current.id).subscribe({ error: () => undefined });
    }
    this.done.emit(current?.state === "succeeded");
  }

  private start(): void {
    this.startError.set(null);
    this.copied.set(false);
    this.api
      .startLogin(this.workspaceId(), this.hostId(), this.provider())
      .pipe(
        switchMap((started) => {
          this.flow.set(started);
          return timer(LOGIN_POLL_MS, LOGIN_POLL_MS).pipe(
            filter(() => {
              const current = this.flow();
              return current?.id === started.id && !isFinishedLoginFlow(current.state);
            }),
            switchMap(() => this.api.loginFlow(this.workspaceId(), this.hostId(), started.id)),
            takeWhile((next) => !isFinishedLoginFlow(next.state), true),
          );
        }),
        takeUntilDestroyed(this.destroyRef),
      )
      .subscribe({
        next: (next) => {
          if (this.flow()?.id === next.id) {
            this.flow.set(next);
          }
        },
        error: (error: unknown) => {
          this.startError.set(apiErrorMessage(error, "Die Anmeldung konnte nicht gestartet werden."));
        },
      });
  }
}
