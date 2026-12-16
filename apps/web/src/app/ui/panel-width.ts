/** Width of a side panel that the user changes by dragging; it is remembered per browser in `localStorage`. */

const STORAGE_PREFIX = "hello-orca.panel-width.";

export interface PanelWidthLimits {
  readonly min: number;
  readonly max: number;
}

/** Keeps the width within the limits; invalid values (NaN) fall back to the minimum width. */
export function clampWidth(width: number, limits: PanelWidthLimits): number {
  if (Number.isNaN(width)) {
    return limits.min;
  }
  const upper = Math.max(limits.min, limits.max);
  return Math.min(upper, Math.max(limits.min, Math.round(width)));
}

/** Reads the remembered width; `null` if nothing or something unusable is stored. */
export function loadWidth(key: string, storage: Pick<Storage, "getItem"> | undefined = safeStorage()): number | null {
  const raw = storage?.getItem(STORAGE_PREFIX + key) ?? null;
  if (raw === null) {
    return null;
  }
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Remembers the width; `null` clears it (reset to the default). */
export function saveWidth(key: string, width: number | null, storage: Pick<Storage, "setItem" | "removeItem"> | undefined = safeStorage()): void {
  try {
    if (width === null) {
      storage?.removeItem(STORAGE_PREFIX + key);
    } else {
      storage?.setItem(STORAGE_PREFIX + key, String(Math.round(width)));
    }
  } catch {
    // Storage full or blocked: the width then only applies to this session.
  }
}

function safeStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
