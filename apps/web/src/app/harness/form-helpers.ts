/** Der Text eines Eingabefelds aus seinem Ereignis. */
export function textOf(event: Event): string {
  const target = event.target;
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement ? target.value : "";
}

/** Der Zustand einer Checkbox aus ihrem Ereignis. */
export function checkedOf(event: Event): boolean {
  return event.target instanceof HTMLInputElement && event.target.checked;
}

/** Eine Zahl aus einem Feld; leer oder keine Zahl ergibt `null` (Dezimalkomma erlaubt). */
export function numberOrNull(text: string): number | null {
  const trimmed = text.trim().replace(",", ".");
  if (trimmed === "") {
    return null;
  }
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/** Nicht leere Zeilen eines Textes, ohne Leerraum an den Rändern. */
export function linesOf(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}
