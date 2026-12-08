import { ChangeDetectionStrategy, Component, input } from "@angular/core";

/** Vollbild-Seite mit zentrierter Karte und Logo für Anmeldung, Einrichtung und Einladung. */
@Component({
  selector: "orca-auth-card",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="auth">
      <div class="brand"><img src="favicon.svg" alt="" width="40" height="40" /><span>hello-orca</span></div>
      <section class="card panel" [style.max-inline-size]="width()">
        <h1>{{ heading() }}</h1>
        @if (description(); as text) {
          <p class="muted">{{ text }}</p>
        }
        <ng-content />
      </section>
    </main>
  `,
  styles: `
    .auth {
      min-block-size: 100vh;
      display: grid;
      align-content: center;
      justify-items: center;
      gap: calc(var(--spacing) * 6);
      padding: calc(var(--spacing) * 6) var(--stack-gap);
    }
    .brand {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 3);
      font-size: var(--text-xl);
      font-weight: 700;
    }
    .brand img {
      border-radius: 0.625rem;
    }
    .panel {
      inline-size: 100%;
      display: grid;
      gap: var(--stack-gap);
      padding: calc(var(--spacing) * 7);
      box-shadow: var(--shadow-sm);
    }
    h1 {
      font-size: var(--text-xl);
    }
  `,
})
export class AuthCard {
  readonly heading = input.required<string>();
  readonly description = input<string>();
  readonly width = input("26rem");
}
