import { ChangeDetectionStrategy, Component, inject, Injectable, signal } from "@angular/core";
import { RouterLink } from "@angular/router";

/** A short message at the bottom of the screen, optionally with a link into the app. */
export interface Toast {
  readonly id: number;
  readonly text: string;
  readonly link?: { readonly label: string; readonly commands: readonly string[]; readonly queryParams: Readonly<Record<string, string>> };
}

const TOAST_MS = 8000;

/** Shows short confirmations ("Saved as knowledge. Open entry"); each one disappears by itself. */
@Injectable({ providedIn: "root" })
export class Toasts {
  private nextId = 1;
  private readonly list = signal<readonly Toast[]>([]);
  readonly items = this.list.asReadonly();

  show(text: string, link?: Toast["link"]): void {
    const id = this.nextId++;
    this.list.update((current) => [...current, { id, text, ...(link === undefined ? {} : { link }) }]);
    setTimeout(() => {
      this.dismiss(id);
    }, TOAST_MS);
  }

  dismiss(id: number): void {
    this.list.update((current) => current.filter((toast) => toast.id !== id));
  }
}

/** Renders the toasts; one instance sits in the app shell. */
@Component({
  selector: "orca-toasts",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink],
  template: `
    <div class="toasts" role="status" aria-live="polite">
      @for (toast of toasts.items(); track toast.id) {
        <div class="toast" data-testid="toast">
          <span>{{ toast.text }}</span>
          @if (toast.link; as link) {
            <a [routerLink]="link.commands" [queryParams]="link.queryParams" (click)="toasts.dismiss(toast.id)" data-testid="toast-link">{{ link.label }}</a>
          }
          <button type="button" class="close" aria-label="×" (click)="toasts.dismiss(toast.id)">×</button>
        </div>
      }
    </div>
  `,
  styles: `
    .toasts {
      position: fixed;
      inset-block-end: calc(var(--spacing) * 5);
      inset-inline-end: calc(var(--spacing) * 5);
      z-index: 70;
      display: grid;
      gap: calc(var(--spacing) * 2);
      max-inline-size: min(26rem, calc(100vw - 2.5rem));
    }
    .toast {
      display: flex;
      align-items: center;
      gap: calc(var(--spacing) * 3);
      padding: calc(var(--spacing) * 3) calc(var(--spacing) * 4);
      border: var(--border-width) solid var(--border);
      border-radius: var(--card-radius);
      background: var(--popover);
      color: var(--popover-foreground);
      box-shadow: var(--shadow-lg);
      font-size: var(--text-sm);
    }
    .toast span {
      flex: 1;
    }
    .close {
      padding: 0 calc(var(--spacing) * 1);
      border: 0;
      background: none;
      color: var(--muted-foreground);
      font-size: var(--text-lg);
      line-height: 1;
      cursor: pointer;
    }
  `,
})
export class ToastHost {
  protected readonly toasts = inject(Toasts);
}
