import { ChangeDetectionStrategy, Component, input } from "@angular/core";

/**
 * Form field with label, hint and error message. The input element is projected in and needs
 * the ID from `inputId`. Hint and error have the IDs `<inputId>-hint` and `<inputId>-error` for aria-describedby.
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
