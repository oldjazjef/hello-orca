/** Breite eines Seitenbereichs, die der Nutzer per Ziehen ändert; sie wird pro Browser in `localStorage` gemerkt. */

const STORAGE_PREFIX = "hello-orca.panel-width.";

export interface PanelWidthLimits {
  readonly min: number;
  readonly max: number;
}

/** Hält die Breite innerhalb der Grenzen; ungültige Werte (NaN) fallen auf die Mindestbreite. */
export function clampWidth(width: number, limits: PanelWidthLimits): number {
  if (Number.isNaN(width)) {
    return limits.min;
  }
  const upper = Math.max(limits.min, limits.max);
  return Math.min(upper, Math.max(limits.min, Math.round(width)));
}

/** Liest die gemerkte Breite; `null`, wenn nichts oder etwas Unbrauchbares gespeichert ist. */
export function loadWidth(key: string, storage: Pick<Storage, "getItem"> | undefined = safeStorage()): number | null {
  const raw = storage?.getItem(STORAGE_PREFIX + key) ?? null;
  if (raw === null) {
    return null;
  }
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Merkt die Breite; `null` löscht sie (Zurücksetzen auf den Standard). */
export function saveWidth(key: string, width: number | null, storage: Pick<Storage, "setItem" | "removeItem"> | undefined = safeStorage()): void {
  try {
    if (width === null) {
      storage?.removeItem(STORAGE_PREFIX + key);
    } else {
      storage?.setItem(STORAGE_PREFIX + key, String(Math.round(width)));
    }
  } catch {
    // Speicher voll oder gesperrt: die Breite gilt dann nur für diese Sitzung.
  }
}

function safeStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
