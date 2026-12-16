import { computed, signal } from "@angular/core";
import { de } from "./messages/de";
import { en, type Messages } from "./messages/en";
import type { AtPath, LeafPaths, MessageTree, ParamValue, Placeholders } from "./types";

export type Locale = "en" | "de";

export const LOCALES: readonly Locale[] = ["en", "de"];

/** Each language named in itself, so people find theirs whatever is active. */
export const LOCALE_NAMES: Readonly<Record<Locale, string>> = { en: "English", de: "Deutsch" };

export const LOCALE_STORAGE_KEY = "orca.locale";

/** The BCP 47 tag used for dates and numbers. */
const FORMAT_LOCALES: Readonly<Record<Locale, string>> = { en: "en-GB", de: "de-CH" };

const CATALOGS: Readonly<Record<Locale, Messages>> = { en, de };

type Source = typeof en;

/** Every message key, e.g. `"common.save"`. */
export type MessageKey = LeafPaths<Source>;

/** The parameters a message needs: one per `{placeholder}` in its English text. */
export type MessageParams<K extends MessageKey> = Readonly<Record<Placeholders<AtPath<Source, K>>, ParamValue>>;

type ParamArgs<K extends MessageKey> = [Placeholders<AtPath<Source, K>>] extends [never] ? [] : [params: MessageParams<K>];

export function isLocale(value: unknown): value is Locale {
  return value === "en" || value === "de";
}

function storage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    // Some private modes throw on access.
    return undefined;
  }
}

/** The stored choice, else the browser's preferred language (German if it starts with "de"), else English. */
export function initialLocale(): Locale {
  const stored = storage()?.getItem(LOCALE_STORAGE_KEY);
  if (isLocale(stored)) return stored;
  const preferred = typeof navigator === "undefined" ? [] : navigator.languages.length > 0 ? navigator.languages : [navigator.language];
  for (const tag of preferred) {
    const base = tag.toLowerCase().split("-")[0];
    if (isLocale(base)) return base;
  }
  return "en";
}

const current = signal<Locale>(initialLocale());

/** The active language. Reading it inside a template or `computed` makes that view follow language changes. */
export const locale = current.asReadonly();

/** The BCP 47 tag for `Intl` / `toLocale…String` in the active language. */
export const formatLocale = computed(() => FORMAT_LOCALES[current()]);

function applyToDocument(value: Locale): void {
  if (typeof document !== "undefined") document.documentElement.lang = value;
}
applyToDocument(current());

/** Switches the language for the whole app and remembers it in this browser. */
export function setLocale(value: Locale): void {
  current.set(value);
  try {
    storage()?.setItem(LOCALE_STORAGE_KEY, value);
  } catch {
    // Without storage the choice lasts until the next reload.
  }
  applyToDocument(value);
}

function lookup(catalog: MessageTree, key: string): string | undefined {
  let node: string | MessageTree | undefined = catalog;
  for (const part of key.split(".")) {
    if (node === undefined || typeof node === "string") return undefined;
    node = node[part];
  }
  return typeof node === "string" ? node : undefined;
}

function interpolate(text: string, params: Readonly<Record<string, ParamValue>> | undefined): string {
  if (params === undefined) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : String(value);
  });
}

/**
 * The message `key` in the active language, with `{placeholders}` filled in. Keys and parameters are checked at
 * compile time against the English catalog. Falls back to English, then to the key itself.
 */
export function t<K extends MessageKey>(key: K, ...args: ParamArgs<K>): string {
  const text = lookup(CATALOGS[current()], key) ?? lookup(en, key) ?? key;
  return interpolate(text, args[0]);
}

/** A date in the active language, e.g. `formatDate(iso, { dateStyle: "short" })`. */
export function formatDate(value: string | number | Date, options?: Intl.DateTimeFormatOptions): string {
  return new Date(value).toLocaleDateString(formatLocale(), options);
}

/** A time of day in the active language; hours and minutes unless `options` say otherwise. */
export function formatTime(value: string | number | Date, options: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" }): string {
  return new Date(value).toLocaleTimeString(formatLocale(), options);
}

/** Date and time in the active language. */
export function formatDateTime(value: string | number | Date, options?: Intl.DateTimeFormatOptions): string {
  return new Date(value).toLocaleString(formatLocale(), options);
}

/** A number in the active language. */
export function formatNumber(value: number, options?: Intl.NumberFormatOptions): string {
  return new Intl.NumberFormat(formatLocale(), options).format(value);
}

/** Flattens a catalog to `key → text`; used by the catalog checks. */
export function flattenMessages(tree: MessageTree, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, value] of Object.entries(tree)) {
    const key = prefix === "" ? name : `${prefix}.${name}`;
    if (typeof value === "string") out.set(key, value);
    else for (const [k, v] of flattenMessages(value, key)) out.set(k, v);
  }
  return out;
}

export { de, en };
