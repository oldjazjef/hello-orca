import { Resvg } from "@resvg/resvg-js";
import { imageSize } from "image-size";

/** Image types that resvg can read as `<image>`. */
const THUMBNAIL_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const CACHE_MAX_BYTES = 64 * 1024 * 1024;

const cache = new Map<string, Buffer>();
let cacheBytes = 0;

export function canThumbnail(mimeType: string): boolean {
  return THUMBNAIL_TYPES.has(mimeType);
}

/**
 * A PNG of the image with at most `width` pixels wide (never enlarged), cached in memory per content hash and width.
 * Returns `undefined` if the image cannot be read; the caller then delivers the original.
 */
export function thumbnail(source: Buffer, mimeType: string, sha256: string, width: number): Buffer | undefined {
  const key = `${sha256}:${String(width)}`;
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  try {
    const size = imageSize(source);
    if (size.width === 0 || size.height === 0) {
      return undefined;
    }
    const w = Math.min(width, size.width);
    const h = Math.max(1, Math.round((size.height * w) / size.width));
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${String(w)}" height="${String(h)}">` +
      `<image href="data:${mimeType};base64,${source.toString("base64")}" width="${String(w)}" height="${String(h)}"/></svg>`;
    const png = new Resvg(svg).render().asPng();
    cache.set(key, png);
    cacheBytes += png.length;
    for (const [oldKey, value] of cache) {
      if (cacheBytes <= CACHE_MAX_BYTES) {
        break;
      }
      cache.delete(oldKey);
      cacheBytes -= value.length;
    }
    return png;
  } catch {
    return undefined;
  }
}
