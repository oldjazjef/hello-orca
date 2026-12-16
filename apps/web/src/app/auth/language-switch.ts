import { ChangeDetectionStrategy, Component } from "@angular/core";
import { type Locale, LOCALE_NAMES, LOCALES, locale, setLocale, t } from "../i18n/i18n";

/** Small language choice (English / Deutsch) for the pages people see before they sign in. */
@Component({
  selector: "orca-language-switch",
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="language" [attr.aria-label]="t('auth.language.label')" data-testid="language-switch">
      @for (code of locales; track code) {
        <button type="button" class="link" [attr.lang]="code" [attr.aria-current]="code === current() ? 'true' : null" [class.active]="code === current()" (click)="choose(code)">
          {{ names[code] }}
        </button>
      }
    </nav>
  `,
  styles: `
    .language {
      display: flex;
      justify-content: center;
      gap: calc(var(--spacing) * 3);
      font-size: var(--text-sm);
    }
    .link {
      padding: 0;
      border: 0;
      background: none;
      color: var(--muted-foreground);
      cursor: pointer;
      text-decoration: underline;
      text-underline-offset: 0.2em;
    }
    .link.active {
      color: var(--foreground);
      font-weight: 600;
      text-decoration: none;
    }
  `,
})
export class LanguageSwitch {
  protected readonly t = t;
  protected readonly locales = LOCALES;
  protected readonly names = LOCALE_NAMES;
  protected readonly current = locale;

  protected choose(code: Locale): void {
    setLocale(code);
  }
}
