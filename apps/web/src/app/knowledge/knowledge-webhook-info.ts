import { ChangeDetectionStrategy, Component, input, signal } from "@angular/core";
import { WEBHOOK_TOKEN_HEADER } from "@orca/protocol";
import { t } from "../i18n/i18n";

/**
 * The webhook of a source: URL and token with copy buttons. The token is shown once (the server keeps only a hash), so the
 * text says to store it now.
 */
@Component({
  selector: "orca-knowledge-webhook-info",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="box" data-testid="webhook-info">
      <p class="once">{{ t("knowledge.connectors.webhook.once") }}</p>
      <div class="line">
        <span class="label">{{ t("knowledge.connectors.webhook.url") }}</span>
        <code data-testid="webhook-url">{{ url() }}</code>
        <button type="button" class="btn btn-sm" (click)="copy('url', url())" data-testid="webhook-copy-url">{{ copied() === "url" ? t("knowledge.connectors.webhook.copied") : t("knowledge.connectors.webhook.copy") }}</button>
      </div>
      <div class="line">
        <span class="label">{{ t("knowledge.connectors.webhook.token") }}</span>
        <code data-testid="webhook-token">{{ token() }}</code>
        <button type="button" class="btn btn-sm" (click)="copy('token', token())" data-testid="webhook-copy-token">{{ copied() === "token" ? t("knowledge.connectors.webhook.copied") : t("knowledge.connectors.webhook.copy") }}</button>
      </div>
      <p class="hint">{{ t("knowledge.connectors.webhook.usage", { header: header }) }}</p>
    </div>
  `,
  styles: `
    .box {
      display: grid;
      gap: calc(var(--spacing) * 2.5);
      padding: calc(var(--spacing) * 4);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--muted);
    }
    .once {
      margin: 0;
      color: var(--warning-fg);
      font-weight: 600;
      font-size: var(--text-sm);
    }
    .line {
      display: grid;
      grid-template-columns: 5rem minmax(0, 1fr) auto;
      align-items: center;
      gap: calc(var(--spacing) * 2);
    }
    .label {
      color: var(--muted-foreground);
      font-size: var(--text-sm);
    }
    code {
      min-inline-size: 0;
      padding: calc(var(--spacing) * 1.5) calc(var(--spacing) * 2.5);
      border-radius: var(--control-radius);
      background: var(--card);
      font-size: var(--text-xs);
      overflow-wrap: anywhere;
    }
  `,
})
export class KnowledgeWebhookInfo {
  readonly url = input.required<string>();
  readonly token = input.required<string>();

  protected readonly t = t;
  protected readonly header = WEBHOOK_TOKEN_HEADER;
  protected readonly copied = signal<"url" | "token" | null>(null);

  protected copy(what: "url" | "token", text: string): void {
    void navigator.clipboard.writeText(text).then(
      () => {
        this.copied.set(what);
        setTimeout(() => {
          this.copied.set(null);
        }, 1800);
      },
      () => {
        // Clipboard blocked: the text stays selectable.
      },
    );
  }
}
