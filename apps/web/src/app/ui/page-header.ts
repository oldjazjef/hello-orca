import { ChangeDetectionStrategy, Component, input } from "@angular/core";

/** Seitenkopf: kleine Überschrift (Eyebrow), Titel, Beschreibung und Aktionen rechts (`<… actions>`). */
@Component({
  selector: "orca-page-header",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="text">
      @if (eyebrow(); as text) {
        <p class="eyebrow" [attr.data-testid]="eyebrowTestId()">{{ text }}</p>
      }
      <h1 data-testid="page-title">{{ heading() }}</h1>
      @if (description(); as text) {
        <p class="description">{{ text }}</p>
      }
    </div>
    <div class="actions"><ng-content select="[actions]" /></div>
  `,
  styles: `
    :host {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-end;
      justify-content: space-between;
      gap: var(--stack-gap);
    }
    .text {
      display: grid;
      gap: var(--spacing);
      min-inline-size: 0;
    }
    .eyebrow {
      color: var(--muted-foreground);
      font-size: var(--text-sm);
      font-weight: 600;
    }
    .description {
      color: var(--muted-foreground);
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: calc(var(--spacing) * 2);
    }
    .actions:empty {
      display: none;
    }
  `,
})
export class PageHeader {
  readonly heading = input.required<string>();
  readonly eyebrow = input<string>();
  readonly eyebrowTestId = input("page-eyebrow");
  readonly description = input<string>();
}
