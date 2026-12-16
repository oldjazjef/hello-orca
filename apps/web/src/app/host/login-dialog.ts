import { DOCUMENT } from "@angular/common";
import { ChangeDetectionStrategy, Component, DestroyRef, inject, input, OnInit, output, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { isFinishedLoginFlow, LOGIN_PROVIDER_LABELS, LoginCode, type LoginFlow, type LoginProvider } from "@orca/protocol";
import { filter, switchMap, takeWhile, timer } from "rxjs";
import { ApiClient } from "../api/api-client";
import { apiErrorMessage } from "../api/error-message";
import { t } from "../i18n/i18n";
import { Dialog } from "../ui/dialog";

/** Polling interval while the sign-in is running. */
export const LOGIN_POLL_MS = 1500;

/**
 * Sign-in of a CLI on a host directly from hello-orca: the host starts the sign-in, here are the provider's link and
 * device code; for Claude the person then pastes the code that claude.ai shows. The credentials stay on the host.
 * Closing cancels a running sign-in.
 */
@Component({
  selector: "orca-login-dialog",
  imports: [Dialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <orca-dialog [heading]="t('host.loginDialog.heading', { provider: label(), host: hostName() })" (closed)="close()">
      @let current = flow();
      @if (startError(); as message) {
        <p class="field-error" role="alert">{{ message }}</p>
      } @else if (current === null || current.state === "starting") {
        <p role="status" class="muted" data-testid="login-starting">{{ t("host.loginDialog.preparing", { host: hostName() }) }}</p>
      } @else {
        @switch (current.state) {
          @case ("succeeded") {
            <div class="notice notice--success stack" role="status" data-testid="login-succeeded">
              <strong>{{ t("host.loginDialog.succeeded", { provider: label() }) }}</strong>
              <span>{{ t("host.loginDialog.succeededNote") }}</span>
            </div>
          }
          @case ("failed") {
            <p class="field-error" role="alert" data-testid="login-failed">{{ current.error ?? t("host.loginDialog.failed") }}</p>
          }
          @case ("cancelled") {
            <p role="status" class="muted">{{ t("host.loginDialog.cancelled") }}</p>
          }
          @default {
            <ol class="steps" data-testid="login-steps">
              @if (current.userCode; as code) {
                <li>
                  <span>{{ t("host.loginDialog.copyCode") }}</span>
                  <span class="code-row">
                    <code class="device-code" data-testid="login-user-code">{{ code }}</code>
                    <button type="button" class="btn btn-sm" (click)="copy(code)">{{ copied() ? t("host.loginDialog.copied") : t("host.loginDialog.copy") }}</button>
                  </span>
                </li>
              }
              <li>
                <span>{{ current.userCode === undefined ? t("host.loginDialog.signInTo", { provider: label() }) : t("host.loginDialog.openAndEnter") }}</span>
                @if (current.url; as url) {
                  <a class="btn btn-primary open" [href]="url" target="_blank" rel="noopener noreferrer" data-testid="login-open">{{ t("host.loginDialog.openPage") }}</a>
                }
              </li>
              @if (current.needsCode) {
                <li>
                  <label for="login-code">{{ t("host.loginDialog.pasteCode", { provider: label() }) }}</label>
                  <form class="code-row" (submit)="submit($event, codeInput.value)">
                    <input #codeInput id="login-code" class="grow" autocomplete="off" spellcheck="false" [disabled]="current.state === 'verifying'" data-testid="login-code" />
                    <button type="submit" class="btn btn-primary" [disabled]="current.state === 'verifying'">{{ t("host.loginDialog.confirm") }}</button>
                  </form>
                  @if (codeError(); as message) {
                    <p class="field-error" role="alert">{{ message }}</p>
                  }
                </li>
              }
            </ol>
            <p role="status" class="muted">
              {{ current.state === "verifying" ? t("host.loginDialog.verifying") : current.needsCode ? t("host.loginDialog.waitingForCode") : t("host.loginDialog.waitingForBrowser") }}
            </p>
            <p class="hint">{{ hint() }}</p>
          }
        }
      }
      <div class="inline-actions end">
        @if (current !== null && (current.state === "failed" || current.state === "cancelled")) {
          <button type="button" class="btn" (click)="restart()">{{ t("host.loginDialog.retry") }}</button>
        }
        <button type="button" class="btn" (click)="close()" data-testid="login-close">
          {{ current === null || finished(current) ? t("host.loginDialog.close") : t("host.loginDialog.cancel") }}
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
  protected readonly t = t;
  private readonly api = inject(ApiClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);

  readonly workspaceId = input.required<string>();
  readonly hostId = input.required<string>();
  readonly hostName = input.required<string>();
  readonly provider = input.required<LoginProvider>();
  /** The dialog is closed; `true` if the sign-in succeeded. */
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
        return t("host.loginDialog.hintClaude");
      case "codex":
        return t("host.loginDialog.hintCodex");
      case "github":
        return t("host.loginDialog.hintGithub");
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
      this.codeError.set(parsed.success ? null : this.codeIssueText(parsed.error.issues[0]?.code));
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
          this.codeError.set(apiErrorMessage(error, t("host.loginDialog.codeFailed")));
        },
      });
  }

  /** The code field's own message for a Zod issue, so the text follows the active language. */
  private codeIssueText(code: string | undefined): string {
    switch (code) {
      case "too_small":
        return t("host.loginDialog.codeEmpty");
      case "too_big":
        return t("host.loginDialog.codeTooLong");
      case "invalid_format":
        return t("host.loginDialog.codeInvalidChars");
      default:
        return t("host.loginDialog.invalidCode");
    }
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
          this.startError.set(apiErrorMessage(error, t("host.loginDialog.startFailed")));
        },
      });
  }
}
