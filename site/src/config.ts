/**
 * Central configuration of the project website.
 *
 * - Store links: replace once the app store entries exist; `null` shows the badge as "Coming soon".
 * - Legal contact: shown on the imprint, privacy, terms, support and account deletion pages.
 *   `null` shows a highlighted placeholder, so nothing is published that was made up.
 */
export interface SiteConfig {
  /** GitHub repository as `owner/name`. */
  readonly repo: string;
  readonly storeLinks: {
    readonly googlePlay: string | null;
    readonly appStore: string | null;
  };
  readonly legal: LegalContact;
  /** Date the legal pages were last changed (ISO, YYYY-MM-DD). */
  readonly legalUpdated: string;
}

/**
 * A contact value: text, text per language, `null` (shows a highlighted placeholder) or `''` (line left out,
 * e.g. when no postal address is published).
 */
export type LegalValue = string | { readonly en: string; readonly de: string } | null;

export interface LegalContact {
  /** Responsible person or company (developer of the apps). */
  readonly name: LegalValue;
  readonly street: LegalValue;
  /** Postal code and city, e.g. "8000 Zürich". */
  readonly city: LegalValue;
  readonly country: LegalValue;
  /** Contact e-mail for privacy, support and deletion requests. */
  readonly email: LegalValue;
}

export const config: SiteConfig = {
  repo: 'oldjazjef/hello-orca',
  storeLinks: {
    // Placeholder: e.g. 'https://play.google.com/store/apps/details?id=com.helloeme.helloorca'
    googlePlay: null,
    // Placeholder: e.g. 'https://apps.apple.com/app/id0000000000'
    appStore: null,
  },
  // Same details as the imprint/privacy page of hello-eme.ch (no postal address or phone published there).
  legal: {
    name: 'Emanuel Mistretta',
    street: '',
    city: '',
    country: { en: 'Switzerland', de: 'Schweiz' },
    email: 'hello-eme.life111@passmail.net',
  },
  legalUpdated: '2026-12-16',
};

export type LegalField = keyof LegalContact;
