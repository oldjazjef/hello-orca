import { ChangeDetectionStrategy, Component, computed, input } from "@angular/core";

const AVATAR_COLOURS = 8;

/** The initials (at most two) of a name: «Ada Lovelace» becomes «AL», «orca» becomes «O». */
export function initials(name: string): string {
  const words = name
    .replace(/[@#]/g, "")
    .split(/[\s_-]+/)
    .filter((word) => word !== "");
  const first = words[0]?.charAt(0) ?? "";
  const second = words.length > 1 ? (words[words.length - 1]?.charAt(0) ?? "") : "";
  return (first + second).toLocaleUpperCase("de");
}

/** Stable colour number (1 to 8) for a name: the same name always has the same colour. */
export function avatarColourIndex(name: string): number {
  let hash = 0;
  for (const char of name.trim().toLowerCase()) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 100_003;
  }
  return (hash % AVATAR_COLOURS) + 1;
}

/** Round avatar with initials; the background colour is derived stably from the name. */
@Component({
  selector: "orca-avatar",
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    "[class]": "'avatar avatar--' + size()",
    "[style.background]": "background()",
    "[attr.aria-hidden]": "'true'",
  },
  template: `{{ text() }}`,
  styles: `
    :host {
      display: inline-grid;
      place-items: center;
      flex: none;
      border-radius: 50%;
      color: var(--primary-foreground);
      font-weight: 600;
      line-height: 1;
      user-select: none;
    }
    :host(.avatar--sm) {
      inline-size: 1.375rem;
      block-size: 1.375rem;
      font-size: 0.625rem;
    }
    :host(.avatar--md) {
      inline-size: 1.75rem;
      block-size: 1.75rem;
      font-size: var(--text-xs);
    }
    :host(.avatar--lg) {
      inline-size: 2.5rem;
      block-size: 2.5rem;
      font-size: var(--text-sm);
    }
  `,
})
export class Avatar {
  readonly name = input.required<string>();
  readonly size = input<"sm" | "md" | "lg">("md");

  protected readonly text = computed(() => initials(this.name()));
  protected readonly background = computed(() => `var(--avatar-${String(avatarColourIndex(this.name()))})`);
}
