import { ChangeDetectionStrategy, Component, computed, input } from "@angular/core";
import { RouterLink } from "@angular/router";
import { type Job, LOGIN_PROVIDER_LABELS } from "@orca/protocol";
import { t } from "../i18n/i18n";

/**
 * Notice on a job waiting for a sign-in (the CLI was rejected on the host), with a direct way to sign in: the link
 * opens the hosts page with the sign-in dialog. The job then continues on its own.
 */
@Component({
  selector: "orca-login-required",
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (waiting(); as login) {
      <span class="login-required" role="status" data-testid="login-required">
        <span>{{ t("chat.loginRequired.message", { provider: label(), host: login.hostName }) }}</span>
        <a
          class="btn btn-sm btn-primary"
          [routerLink]="['/w', workspaceId(), 'hosts']"
          [queryParams]="{ login: login.hostId, provider: login.provider }"
          (click)="$event.stopPropagation()"
          data-testid="login-required-link"
          >{{ t("chat.loginRequired.signIn") }}</a
        >
      </span>
    }
  `,
  styles: `
    .login-required {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 2);
      padding: calc(var(--spacing) * 2) calc(var(--spacing) * 3);
      border-radius: var(--radius, 0.5rem);
      background: var(--warning-bg);
      color: var(--warning-fg);
      font-size: var(--text-sm);
    }
  `,
})
export class LoginRequired {
  protected readonly t = t;
  readonly job = input.required<Pick<Job, "waitingForLogin">>();
  readonly workspaceId = input.required<string>();
  protected readonly waiting = computed(() => this.job().waitingForLogin);
  protected readonly label = computed(() => {
    const waiting = this.waiting();
    return waiting === null ? "" : LOGIN_PROVIDER_LABELS[waiting.provider];
  });
}
