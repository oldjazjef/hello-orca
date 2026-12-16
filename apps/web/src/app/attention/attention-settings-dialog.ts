import { ChangeDetectionStrategy, Component, inject, output, signal } from "@angular/core";
import { t } from "../i18n/i18n";
import { Dialog } from "../ui/dialog";
import { AttentionNotifier, type NotifyPermission } from "./attention-notifier";
import { AttentionSettings, OPTIONAL_ATTENTION_REASONS, type OptionalAttentionReason } from "./attention-settings";

const REASON_KEYS = {
  plan: { label: "shell.attentionSettings.reason.plan", hint: "shell.attentionSettings.reason.planHint" },
  approval: { label: "shell.attentionSettings.reason.approval", hint: "shell.attentionSettings.reason.approvalHint" },
  conflict: { label: "shell.attentionSettings.reason.conflict", hint: "shell.attentionSettings.reason.conflictHint" },
} as const;

/** "Waiting on you" dialog from the user menu: what counts as yellow, tab count and system notifications. */
@Component({
  selector: "orca-attention-settings-dialog",
  imports: [Dialog],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <orca-dialog [heading]="t('shell.attentionSettings.heading')" (closed)="closed.emit()">
      <p class="hint">{{ t("shell.attentionSettings.intro") }}</p>
      <fieldset>
        <legend>{{ t("shell.attentionSettings.reasonsLabel") }}</legend>
        @for (reason of reasons; track reason) {
          <label class="checkbox option">
            <input type="checkbox" [checked]="settings.reasons()[reason]" [attr.data-testid]="'attention-reason-' + reason" (change)="settings.setReason(reason, checked($event))" />
            <span>
              <span class="label">{{ t(reasonKeys[reason].label) }}</span>
              <span class="hint">{{ t(reasonKeys[reason].hint) }}</span>
            </span>
          </label>
        }
      </fieldset>
      <fieldset>
        <legend>{{ t("shell.attentionSettings.signalsLabel") }}</legend>
        <label class="checkbox option">
          <input type="checkbox" [checked]="settings.value().tabCount" data-testid="attention-tab-count" (change)="settings.setTabCount(checked($event))" />
          <span>
            <span class="label">{{ t("shell.attentionSettings.tabCount") }}</span>
            <span class="hint">{{ t("shell.attentionSettings.tabCountHint") }}</span>
          </span>
        </label>
        <label class="checkbox option">
          <input
            type="checkbox"
            [checked]="settings.value().notify && permission() === 'granted'"
            [disabled]="permission() === 'unsupported'"
            data-testid="attention-notify"
            (change)="setNotify(checked($event))"
          />
          <span>
            <span class="label">{{ t("shell.attentionSettings.notify") }}</span>
            <span class="hint">{{ t("shell.attentionSettings.notifyHint") }}</span>
          </span>
        </label>
        @if (permission() === "denied") {
          <p class="field-error" role="alert" data-testid="attention-notify-denied">{{ t("shell.attentionSettings.notifyDenied") }}</p>
        } @else if (permission() === "unsupported") {
          <p class="hint">{{ t("shell.attentionSettings.notifyUnsupported") }}</p>
        }
      </fieldset>
      <p class="hint">{{ t("shell.attentionSettings.storedHere") }}</p>
      <div class="inline-actions actions">
        <button type="button" data-testid="attention-reset" (click)="settings.reset()">{{ t("shell.attentionSettings.reset") }}</button>
        <button type="button" class="btn btn-primary" data-testid="attention-close" (click)="closed.emit()">{{ t("shell.attentionSettings.close") }}</button>
      </div>
    </orca-dialog>
  `,
  styles: `
    fieldset {
      border: 0;
      margin: 0 0 1rem;
      padding: 0;
      display: grid;
      gap: 0.625rem;
    }
    legend {
      font-weight: 600;
      margin-bottom: 0.5rem;
    }
    .option {
      align-items: flex-start;
    }
    .option input {
      margin-top: 0.2rem;
    }
    .option > span {
      display: grid;
      gap: 0.125rem;
    }
    .actions {
      justify-content: space-between;
    }
  `,
})
export class AttentionSettingsDialog {
  protected readonly t = t;
  protected readonly settings = inject(AttentionSettings);
  private readonly notifier = inject(AttentionNotifier);
  protected readonly reasons: readonly OptionalAttentionReason[] = OPTIONAL_ATTENTION_REASONS;
  protected readonly reasonKeys = REASON_KEYS;
  protected readonly permission = signal<NotifyPermission>(this.notifier.permission());

  readonly closed = output();

  protected checked(event: Event): boolean {
    return event.target instanceof HTMLInputElement && event.target.checked;
  }

  protected async setNotify(enabled: boolean): Promise<void> {
    if (!enabled) {
      this.settings.setNotify(false);
      return;
    }
    const permission = await this.notifier.requestPermission();
    this.permission.set(permission);
    this.settings.setNotify(permission === "granted");
  }
}
