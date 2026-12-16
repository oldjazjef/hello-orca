import { ChangeDetectionStrategy, Component, input } from "@angular/core";

/** Empty state: title, explanation and an action (`<… actions>`), framed with a dashed border. */
@Component({
  selector: "orca-empty-state",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h2>{{ heading() }}</h2>
    @if (description(); as text) {
      <p>{{ text }}</p>
    }
    <div class="actions"><ng-content select="[actions]" /></div>
  `,
  styles: `
    :host {
      display: grid;
      justify-items: center;
      gap: calc(var(--spacing) * 2);
      padding: calc(var(--spacing) * 10) var(--card-padding);
      border: var(--border-width) dashed var(--input);
      border-radius: var(--card-radius);
      text-align: center;
    }
    p {
      color: var(--muted-foreground);
      max-inline-size: 32rem;
    }
    .actions {
      margin-block-start: var(--spacing);
    }
    .actions:empty {
      display: none;
    }
  `,
})
export class EmptyState {
  readonly heading = input.required<string>();
  readonly description = input<string>();
}
