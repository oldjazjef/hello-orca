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

export interface LegalContact {
  /** Responsible person or company (developer of the apps). */
  readonly name: string | null;
  readonly street: string | null;
  /** Postal code and city, e.g. "8000 Zürich". */
  readonly city: string | null;
  readonly country: string | null;
  /** Contact e-mail for privacy, support and deletion requests. */
  readonly email: string | null;
}

export const config: SiteConfig = {
  repo: 'oldjazjef/hello-orca',
  storeLinks: {
    // Placeholder: e.g. 'https://play.google.com/store/apps/details?id=com.helloeme.helloorca'
    googlePlay: null,
    // Placeholder: e.g. 'https://apps.apple.com/app/id0000000000'
    appStore: null,
  },
  legal: {
    name: null,
    street: null,
    city: null,
    country: null,
    email: null,
  },
  legalUpdated: '2026-12-16',
};

export type LegalField = keyof LegalContact;
