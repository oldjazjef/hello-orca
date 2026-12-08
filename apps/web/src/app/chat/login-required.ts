import { ChangeDetectionStrategy, Component, computed, input } from "@angular/core";
import { RouterLink } from "@angular/router";
import { type Job, LOGIN_PROVIDER_LABELS } from "@orca/protocol";

/**
 * Hinweis an einem Job, der auf eine Anmeldung wartet (die CLI wurde auf dem Host abgewiesen), mit direktem Weg zum
 * Anmelden: Der Link öffnet die Hosts-Seite mit dem Anmeldedialog. Der Job läuft danach von selbst weiter.
 */
@Component({
  selector: "orca-login-required",
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (waiting(); as login) {
      <span class="login-required" role="status" data-testid="login-required">
        <span>{{ label() }} ist auf {{ login.hostName }} abgemeldet. Der Job läuft nach der Anmeldung weiter.</span>
        <a
          class="btn btn-sm btn-primary"
          [routerLink]="['/w', workspaceId(), 'hosts']"
          [queryParams]="{ login: login.hostId, provider: login.provider }"
          (click)="$event.stopPropagation()"
          data-testid="login-required-link"
          >Jetzt anmelden</a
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
  readonly job = input.required<Pick<Job, "waitingForLogin">>();
  readonly workspaceId = input.required<string>();
  protected readonly waiting = computed(() => this.job().waitingForLogin);
  protected readonly label = computed(() => {
    const waiting = this.waiting();
    return waiting === null ? "" : LOGIN_PROVIDER_LABELS[waiting.provider];
  });
}
