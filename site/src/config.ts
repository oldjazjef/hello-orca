/**
 * Central configuration of the project website. Replace the store links here once the
 * app store entries exist; a link set to `null` shows the badge as "coming soon".
 */
export interface SiteConfig {
  /** GitHub repository as `owner/name`. */
  readonly repo: string;
  readonly storeLinks: {
    readonly googlePlay: string | null;
    readonly appStore: string | null;
  };
}

export const config: SiteConfig = {
  repo: 'oldjazjef/hello-orca',
  storeLinks: {
    // Placeholder: e.g. 'https://play.google.com/store/apps/details?id=com.helloeme.helloorca'
    googlePlay: null,
    // Placeholder: e.g. 'https://apps.apple.com/app/id0000000000'
    appStore: null,
  },
};
