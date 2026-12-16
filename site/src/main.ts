import { config, type LegalField } from './config.ts';
import { isLanguage, isMessageKey, messages, type Language, type MessageKey } from './i18n.ts';

const STORAGE_KEY = 'hello-orca-site-lang';
const releasesPage = `https://github.com/${config.repo}/releases/latest`;

let current: Language = 'en';

function t(key: MessageKey): string {
  return messages[current][key];
}

function initialLanguage(): Language {
  const fromQuery = new URLSearchParams(location.search).get('lang');
  if (isLanguage(fromQuery)) return fromQuery;
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (isLanguage(stored)) return stored;
  } catch {
    // Storage blocked: fall through to the browser language.
  }
  return navigator.languages.some((l) => l.toLowerCase().startsWith('de')) ? 'de' : 'en';
}

function applyLanguage(lang: Language): void {
  current = lang;
  document.documentElement.lang = lang;
  const pageKey = document.body.dataset['page'];
  document.title = isMessageKey(pageKey) ? `${t(pageKey)} – hello-orca` : t('meta.title');
  document.querySelector('meta[name="description"]')?.setAttribute('content', t('meta.description'));

  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) {
    const key = el.dataset['i18n'];
    if (isMessageKey(key)) el.textContent = t(key);
  }
  // data-i18n-alt / data-i18n-aria: translate attributes.
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n-alt]')) {
    const key = el.dataset['i18nAlt'];
    if (isMessageKey(key)) el.setAttribute('alt', t(key));
  }
  for (const el of document.querySelectorAll<HTMLElement>('[data-i18n-aria]')) {
    const key = el.dataset['i18nAria'];
    if (isMessageKey(key)) el.setAttribute('aria-label', t(key));
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-lang]')) {
    button.setAttribute('aria-pressed', String(button.dataset['lang'] === lang));
  }
  fillLegalContact();
  for (const el of document.querySelectorAll<HTMLElement>('[data-updated]')) {
    const date = new Date(`${config.legalUpdated}T12:00:00Z`);
    el.textContent = date.toLocaleDateString(lang === 'de' ? 'de-CH' : 'en-GB', { dateStyle: 'long' });
  }
}

const legalFields: readonly LegalField[] = ['name', 'street', 'city', 'country', 'email'];

function isLegalField(value: unknown): value is LegalField {
  return typeof value === 'string' && (legalFields as readonly string[]).includes(value);
}

/** Fills `data-config="<field>"` elements from the central config; a missing value shows a marked placeholder. */
function fillLegalContact(): void {
  for (const el of document.querySelectorAll<HTMLElement>('[data-config]')) {
    const field = el.dataset['config'];
    if (!isLegalField(field)) continue;
    const raw = config.legal[field];
    const value = raw === null || typeof raw === 'string' ? raw : raw[current];
    el.hidden = value === '';
    if (value === null) {
      const mark = document.createElement('mark');
      mark.className = 'placeholder';
      mark.textContent = t(`placeholder.${field}`);
      el.replaceChildren(mark);
    } else if (field === 'email' && value !== '') {
      const link = document.createElement('a');
      link.href = `mailto:${value}`;
      link.textContent = value;
      el.replaceChildren(link);
    } else {
      el.textContent = value;
    }
  }
}

function setupLanguageSwitch(): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-lang]')) {
    button.addEventListener('click', () => {
      const lang = button.dataset['lang'];
      if (!isLanguage(lang)) return;
      try {
        localStorage.setItem(STORAGE_KEY, lang);
      } catch {
        // Not persisted; the switch still applies to this visit.
      }
      applyLanguage(lang);
    });
  }
}

function setupStoreBadges(): void {
  const links: Readonly<Record<string, string | null>> = {
    googlePlay: config.storeLinks.googlePlay,
    appStore: config.storeLinks.appStore,
  };
  for (const badge of document.querySelectorAll<HTMLAnchorElement>('a[data-store]')) {
    const href = links[badge.dataset['store'] ?? ''] ?? null;
    if (href) {
      badge.href = href;
      badge.classList.remove('is-soon');
      badge.removeAttribute('aria-disabled');
    } else {
      badge.removeAttribute('href');
      badge.classList.add('is-soon');
      badge.setAttribute('aria-disabled', 'true');
    }
  }
}

interface ReleaseAsset {
  readonly name: string;
  readonly url: string;
}

interface Release {
  readonly tag: string;
  readonly assets: readonly ReleaseAsset[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseRelease(value: unknown): Release | null {
  if (!isRecord(value) || typeof value['tag_name'] !== 'string' || !Array.isArray(value['assets'])) return null;
  const assets: ReleaseAsset[] = [];
  for (const asset of value['assets'] as unknown[]) {
    if (isRecord(asset) && typeof asset['name'] === 'string' && typeof asset['browser_download_url'] === 'string') {
      assets.push({ name: asset['name'], url: asset['browser_download_url'] });
    }
  }
  return { tag: value['tag_name'], assets };
}

/** Which release file each download button gets; buttons fall back to the release page. */
const assetPatterns: Readonly<Record<string, RegExp>> = {
  serverWindows: /^Orca-Server-Setup-[\d.]+\.exe$/,
  serverLinux: /^orca-server-install\.sh$/,
  desktopWindows: /^Orca-Setup-[\d.]+\.exe$/,
  desktopMac: /^Orca-[\d.]+-universal\.dmg$/,
  androidApk: /^Orca-[\d.]+\.apk$/,
};

async function loadLatestRelease(): Promise<void> {
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[data-asset], a[data-release-page]')) {
    link.href = releasesPage;
  }
  try {
    const response = await fetch(`https://api.github.com/repos/${config.repo}/releases/latest`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (!response.ok) return;
    const release = parseRelease(await response.json());
    if (!release) return;
    for (const link of document.querySelectorAll<HTMLAnchorElement>('a[data-asset]')) {
      const pattern = assetPatterns[link.dataset['asset'] ?? ''];
      const asset = pattern ? release.assets.find((a) => pattern.test(a.name)) : undefined;
      if (asset) {
        link.href = asset.url;
        link.title = asset.name;
      }
    }
    const version = document.getElementById('release-version');
    if (version) {
      version.textContent = release.tag;
      version.closest<HTMLElement>('[hidden]')?.removeAttribute('hidden');
    }
  } catch {
    // Offline or rate-limited: the buttons keep pointing to the release page.
  }
}

function setupLightbox(): void {
  const dialog = document.getElementById('lightbox');
  const image = dialog?.querySelector('img');
  if (!(dialog instanceof HTMLDialogElement) || !image) return;
  for (const shot of document.querySelectorAll<HTMLImageElement>('.shot img')) {
    shot.addEventListener('click', () => {
      image.src = shot.src;
      image.alt = shot.alt;
      dialog.showModal();
    });
  }
  dialog.addEventListener('click', () => dialog.close());
}

/** Copy buttons next to the install commands. */
function setupCopyButtons(): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>('.cmd-copy')) {
    button.addEventListener('click', () => {
      const text = button.parentElement?.querySelector('code')?.textContent ?? '';
      void navigator.clipboard.writeText(text).then(() => {
        button.textContent = t('download.copied');
        window.setTimeout(() => {
          button.textContent = t('download.copy');
        }, 1500);
      });
    });
  }
}

document.getElementById('year')?.replaceChildren(String(new Date().getFullYear()));
setupLanguageSwitch();
applyLanguage(initialLanguage());
setupStoreBadges();
setupLightbox();
setupCopyButtons();
void loadLatestRelease();
