import { HANDLE_PATTERN } from "@orca/protocol";

const MAX_LENGTH = 32;

/**
 * Leitet einen Handle aus einem Anzeigenamen ab: Akzente entfernt, Kleinbuchstaben, alles ausser Buchstaben und
 * Ziffern wird zu einem Bindestrich. Ohne verwertbare Zeichen entsteht `user`. `reserve` Zeichen bleiben für einen Zähler frei.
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

/** Der Handle mit Zähler: `ada`, `ada-2`, `ada-3`, … */
export function handleCandidate(base: string, attempt: number): string {
  return attempt <= 1 ? base : `${base}-${String(attempt)}`;
}
