/** The root element of a test component as `HTMLElement`; without a type cast (checked with `instanceof`). */
export function hostElement(fixture: { readonly nativeElement: unknown }): HTMLElement {
  const element: unknown = fixture.nativeElement;
  if (!(element instanceof HTMLElement)) {
    throw new Error("No HTML element");
  }
  return element;
}
