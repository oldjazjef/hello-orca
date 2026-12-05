import type { AbstractControl, ValidationErrors, ValidatorFn } from "@angular/forms";
import type { z } from "zod";

/** Reactive-Forms-Validator, der ein Zod-Schema (aus `@orca/protocol`) auf den Wert des Controls anwendet. */
export function zodValidator(schema: z.ZodType): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const result = schema.safeParse(control.value);
    if (result.success) {
      return null;
    }
    return { zod: result.error.issues[0]?.message ?? "Ungültige Eingabe." };
  };
}

/** Fehlermeldung eines Controls, sobald er berührt wurde; sonst `null`. */
export function visibleError(control: AbstractControl): string | null {
  const errors = control.errors;
  if (errors === null || !(control.touched || control.dirty)) {
    return null;
  }
  const message: unknown = errors["zod"] ?? errors["message"];
  return typeof message === "string" ? message : "Ungültige Eingabe.";
}
