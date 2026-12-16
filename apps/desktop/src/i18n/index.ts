import { de } from "./de.js";
import { en, type Messages } from "./en.js";

export type { Messages } from "./en.js";

export type Language = "en" | "de";

/** Dot-separated paths of all string leaves, e.g. `menu.quit`. */
type Paths<T> = {
  [K in keyof T & string]: T[K] extends string ? K : `${K}.${Paths<T[K]>}`;
}[keyof T & string];

export type MessageKey = Paths<Messages>;
export type MessageParams = Readonly<Record<string, string | number>>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function flatten(value: Messages, prefix = ""): Record<string, string> {
  const result: Record<string, string> = {};
  const walk = (node: Record<string, unknown>, path: string): void => {
    for (const [name, child] of Object.entries(node)) {
      const key = path === "" ? name : `${path}.${name}`;
      if (typeof child === "string") {
        result[key] = child;
      } else if (isRecord(child)) {
        walk(child, key);
      }
    }
  };
  walk(value, prefix);
  return result;
}

const FLAT: Record<Language, Record<string, string>> = { en: flatten(en), de: flatten(de) };

/** German if the locale (e.g. `de-CH` from `app.getLocale()` or `navigator.language`) starts with "de", else English. */
export function resolveLanguage(locale: string): Language {
  return locale.toLowerCase().startsWith("de") ? "de" : "en";
}

let current: Language = "en";

export function setLanguage(language: Language): void {
  current = language;
}

export function getLanguage(): Language {
  return current;
}

/** All messages of a language as a flat `key -> text` map (handed to the renderer pages). */
export function flatMessages(language: Language): Record<string, string> {
  return { ...FLAT[language] };
}

/** Replaces `{name}` placeholders; unknown placeholders stay as they are. */
export function interpolate(template: string, params?: MessageParams): string {
  if (params === undefined) {
    return template;
  }
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

/** Translates `key` into the current language. */
export function t(key: MessageKey, params?: MessageParams): string {
  return interpolate(FLAT[current][key] ?? key, params);
}
