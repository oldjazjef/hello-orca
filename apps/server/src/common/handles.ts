import { HANDLE_PATTERN } from "@orca/protocol";

const MAX_LENGTH = 32;

/**
 * Derives a handle from a display name: accents removed, lowercase, everything except letters and
 * digits becomes a hyphen. Without usable characters `user` results. `reserve` characters stay free for a counter.
 */
export function slugifyHandle(name: string, reserve = 0): string {
  const slug = name
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_LENGTH - reserve)
    .replace(/-+$/, "");
  return HANDLE_PATTERN.test(slug) ? slug : "user";
}

/** The handle with counter: `ada`, `ada-2`, `ada-3`, … */
export function handleCandidate(base: string, attempt: number): string {
  return attempt <= 1 ? base : `${base}-${String(attempt)}`;
}
