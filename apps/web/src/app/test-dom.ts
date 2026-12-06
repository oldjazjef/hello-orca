/** Das Wurzelelement einer Test-Komponente als `HTMLElement`; ohne Typumwandlung (Prüfung per `instanceof`). */
export function hostElement(fixture: { readonly nativeElement: unknown }): HTMLElement {
  const element: unknown = fixture.nativeElement;
  if (!(element instanceof HTMLElement)) {
    throw new Error("Kein HTML-Element");
  }
  return element;
}
