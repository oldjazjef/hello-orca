import { ChangeDetectionStrategy, Component, input } from "@angular/core";

/**
 * Formularfeld mit Beschriftung, Hinweis und Fehlermeldung. Das Eingabeelement wird hineinprojiziert und braucht
 * die ID aus `inputId`. Hinweis und Fehler haben die IDs `<inputId>-hint` und `<inputId>-error` für aria-describedby.
 */
@Component({
  selector: "orca-form-field",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <label [attr.for]="inputId()">{{ label() }}</label>
    <ng-content />
    @if (hint(); as text) {
      <p class="hint" [id]="inputId() + '-hint'">{{ text }}</p>
    }
    @if (error(); as text) {
      <p class="field-error" role="alert" [id]="inputId() + '-error'">{{ text }}</p>
    }
  `,
  styles: `
    :host {
      display: grid;
      gap: calc(var(--spacing) * 1.5);
    }
  `,
})
export class FormField {
  readonly label = input.required<string>();
  readonly inputId = input.required<string>();
  readonly hint = input<string | null>(null);
  readonly error = input<string | null>(null);
}
