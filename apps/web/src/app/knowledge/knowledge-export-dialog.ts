import { ChangeDetectionStrategy, Component, computed, input, output, signal } from "@angular/core";
import { t } from "../i18n/i18n";
import { Dialog } from "../ui/dialog";
import { type KnowledgeBase, knowledgeExportUrl } from "./knowledge-api";

/** Downloads a knowledge base as an Obsidian vault (a plain link, so the browser streams the ZIP to disk). */
@Component({
  selector: "orca-knowledge-export-dialog",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Dialog],
  template: `
    <orca-dialog [heading]="t('external.export.heading')" (closed)="closed.emit()">
      <p>{{ t("external.export.text") }}</p>
      <label class="choice">
        <input type="checkbox" [checked]="includeProposed()" (change)="toggle($event)" data-testid="knowledge-export-proposed" />
        {{ t("external.export.includeProposed") }}
      </label>
      <div class="inline-actions actions">
        <button type="button" class="btn btn-ghost" (click)="closed.emit()">{{ t("external.export.close") }}</button>
        <a class="btn btn-primary" [attr.href]="url()" download data-testid="knowledge-export-download">{{ t("external.export.download") }}</a>
      </div>
    </orca-dialog>
  `,
  styles: `
    p {
      margin: 0;
    }
    .choice {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .actions {
      justify-content: flex-end;
    }
  `,
})
export class KnowledgeExportDialog {
  readonly base = input.required<KnowledgeBase>();
  readonly closed = output();

  protected readonly t = t;
  protected readonly includeProposed = signal(false);
  protected readonly url = computed(() => knowledgeExportUrl(this.base(), this.includeProposed()));

  protected toggle(event: Event): void {
    const target = event.target;
    this.includeProposed.set(target instanceof HTMLInputElement && target.checked);
  }
}
