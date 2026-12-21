import { ChangeDetectionStrategy, Component, input, output, signal } from "@angular/core";
import type { ConnectorSettingField } from "@orca/protocol";
import { t } from "../i18n/i18n";
import type { SettingsDraft } from "./knowledge-source-model";

/**
 * The settings form of a connector, generated from its manifest. Secret fields are write-only: a saved secret shows as
 * "set" with "Replace" and (if optional) "Remove"; the value itself never comes back from the server.
 */
@Component({
  selector: "orca-connector-fields",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="fields" data-testid="connector-fields">
      @for (field of fields(); track field.key) {
        <div class="field" [class.field--wide]="field.kind === 'textarea'">
          @if (field.kind === "boolean") {
            <label class="check" [attr.for]="idOf(field)">
              <input type="checkbox" [id]="idOf(field)" [checked]="draft()[field.key] === true" (change)="onCheck(field, $event)" [attr.data-testid]="'field-' + field.key" />
              {{ field.label }}
            </label>
          } @else {
            <label [attr.for]="idOf(field)">
              {{ field.label }}
              @if (field.required) {
                <span class="req" [attr.aria-label]="t('knowledge.connectors.fields.required')">*</span>
              }
              @if (field.secret) {
                <span class="secret-tag">{{ t("knowledge.connectors.fields.secret") }}</span>
              }
            </label>
          }

          @if (field.secret) {
            @if (isSaved(field) && !replacing().has(field.key)) {
              <div class="saved" [attr.data-testid]="'secret-set-' + field.key">
                <span class="set">{{ t("knowledge.connectors.fields.set") }}</span>
                <button type="button" class="btn btn-sm" (click)="replace(field)" [attr.data-testid]="'secret-replace-' + field.key">{{ t("knowledge.connectors.fields.replace") }}</button>
                @if (!field.required) {
                  <button type="button" class="btn btn-sm btn-ghost" (click)="remove(field)" [attr.data-testid]="'secret-remove-' + field.key">{{ t("knowledge.connectors.fields.remove") }}</button>
                }
              </div>
            } @else if (removed().includes(field.key)) {
              <div class="saved">
                <span class="hint">{{ t("knowledge.connectors.fields.willRemove") }}</span>
                <button type="button" class="btn btn-sm btn-ghost" (click)="keep(field)">{{ t("knowledge.connectors.fields.keep") }}</button>
              </div>
            } @else {
              <div class="saved">
                @if (field.kind === "textarea") {
                  <textarea
                    class="mono"
                    rows="3"
                    [id]="idOf(field)"
                    [value]="secrets()[field.key] ?? ''"
                    [attr.placeholder]="field.placeholder ?? null"
                    autocomplete="off"
                    spellcheck="false"
                    (input)="onSecret(field, $event)"
                    [attr.data-testid]="'field-' + field.key"
                  ></textarea>
                } @else {
                  <input
                    type="password"
                    [id]="idOf(field)"
                    [value]="secrets()[field.key] ?? ''"
                    [attr.placeholder]="field.placeholder ?? null"
                    autocomplete="new-password"
                    spellcheck="false"
                    (input)="onSecret(field, $event)"
                    [attr.data-testid]="'field-' + field.key"
                  />
                }
                @if (isSaved(field)) {
                  <button type="button" class="btn btn-sm btn-ghost" (click)="keep(field)">{{ t("knowledge.connectors.fields.keep") }}</button>
                }
              </div>
            }
          } @else {
            @switch (field.kind) {
              @case ("boolean") {}
              @case ("textarea") {
                <textarea rows="4" [id]="idOf(field)" [value]="text(field)" [attr.placeholder]="field.placeholder ?? null" spellcheck="false" (input)="onText(field, $event)" [attr.data-testid]="'field-' + field.key"></textarea>
              }
              @case ("select") {
                <select [id]="idOf(field)" (change)="onText(field, $event)" [attr.data-testid]="'field-' + field.key">
                  @for (option of field.options ?? []; track option.value) {
                    <option [value]="option.value" [selected]="option.value === text(field)">{{ option.label }}</option>
                  }
                </select>
              }
              @case ("number") {
                <input type="number" [id]="idOf(field)" [value]="text(field)" [attr.placeholder]="field.placeholder ?? null" (input)="onText(field, $event)" [attr.data-testid]="'field-' + field.key" />
              }
              @case ("path") {
                <input type="text" class="mono" [id]="idOf(field)" [value]="text(field)" [attr.placeholder]="field.placeholder ?? '/home/me/vault'" spellcheck="false" (input)="onText(field, $event)" [attr.data-testid]="'field-' + field.key" />
              }
              @default {
                <input [attr.type]="field.kind === 'url' ? 'url' : 'text'" [id]="idOf(field)" [value]="text(field)" [attr.placeholder]="field.placeholder ?? null" spellcheck="false" (input)="onText(field, $event)" [attr.data-testid]="'field-' + field.key" />
              }
            }
          }
          @if (field.kind === "path") {
            <p class="hint">{{ t("knowledge.connectors.fields.pathHint") }}</p>
          }
          @if (field.description; as description) {
            <p class="hint">{{ description }}</p>
          }
        </div>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
    }
    .fields {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr));
      gap: calc(var(--spacing) * 4);
    }
    .field {
      display: grid;
      align-content: start;
      gap: calc(var(--spacing) * 1.5);
      min-inline-size: 0;
    }
    .field--wide {
      grid-column: 1 / -1;
    }
    .req {
      color: var(--danger-fg);
    }
    .secret-tag {
      margin-inline-start: calc(var(--spacing) * 2);
      padding: 0 calc(var(--spacing) * 1.5);
      border-radius: var(--pill-radius);
      background: var(--muted);
      color: var(--muted-foreground);
      font-size: var(--text-xs);
      font-weight: 500;
    }
    .check {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .saved {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .saved input,
    .saved textarea {
      flex: 1 1 12rem;
      min-inline-size: 0;
    }
    .set {
      padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 3);
      border: var(--border-width) dashed var(--input);
      border-radius: var(--control-radius);
      color: var(--muted-foreground);
      letter-spacing: 0.15em;
    }
    .mono {
      font-family: var(--font-mono);
    }
  `,
})
export class ConnectorFields {
  readonly fields = input.required<readonly ConnectorSettingField[]>();
  readonly draft = input.required<SettingsDraft>();
  /** Keys of the secrets that are saved on the server. */
  readonly savedSecrets = input<readonly string[]>([]);
  /** New secret values entered in this form. */
  readonly secrets = input<Readonly<Record<string, string>>>({});
  /** Keys of saved secrets the person wants to delete. */
  readonly removed = input<readonly string[]>([]);
  /** Prefix for the element IDs (several forms can be open). */
  readonly idPrefix = input("connector");

  readonly settingChange = output<{ readonly key: string; readonly value: string | boolean }>();
  readonly secretChange = output<{ readonly key: string; readonly value: string | null }>();
  readonly secretRemove = output<{ readonly key: string; readonly remove: boolean }>();

  protected readonly t = t;
  protected readonly replacing = signal<ReadonlySet<string>>(new Set());

  protected idOf(field: ConnectorSettingField): string {
    return `${this.idPrefix()}-${field.key}`;
  }

  protected text(field: ConnectorSettingField): string {
    const value = this.draft()[field.key];
    return typeof value === "string" ? value : "";
  }

  protected isSaved(field: ConnectorSettingField): boolean {
    return this.savedSecrets().includes(field.key);
  }

  protected onText(field: ConnectorSettingField, event: Event): void {
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
      this.settingChange.emit({ key: field.key, value: target.value });
    }
  }

  protected onCheck(field: ConnectorSettingField, event: Event): void {
    const target = event.target;
    if (target instanceof HTMLInputElement) {
      this.settingChange.emit({ key: field.key, value: target.checked });
    }
  }

  protected onSecret(field: ConnectorSettingField, event: Event): void {
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
      this.secretChange.emit({ key: field.key, value: target.value });
    }
  }

  protected replace(field: ConnectorSettingField): void {
    this.replacing.update((current) => new Set(current).add(field.key));
  }

  protected remove(field: ConnectorSettingField): void {
    this.secretRemove.emit({ key: field.key, remove: true });
  }

  /** Back to the saved secret: forgets what was typed and the removal. */
  protected keep(field: ConnectorSettingField): void {
    this.replacing.update((current) => {
      const next = new Set(current);
      next.delete(field.key);
      return next;
    });
    this.secretChange.emit({ key: field.key, value: null });
    this.secretRemove.emit({ key: field.key, remove: false });
  }
}
