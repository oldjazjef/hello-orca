import { BadRequestException, Body, type PipeTransform } from "@nestjs/common";
import type { z } from "zod";

/** Validiert einen Wert mit einem Zod-Schema und liefert die geparste (normalisierte) Ausgabe; sonst 400. */
export class ZodValidationPipe<S extends z.ZodType> implements PipeTransform<unknown, z.output<S>> {
  constructor(private readonly schema: S) {}

  transform(value: unknown): z.output<S> {
    const result = this.schema.safeParse(value);
    if (result.success) {
      return result.data;
    }
    throw new BadRequestException({
      statusCode: 400,
      error: "Bad Request",
      message: "Ungültige Anfrage.",
      issues: result.error.issues.map((issue) => ({ path: issue.path.map(String).join("."), message: issue.message })),
    });
  }
}

/** Request-Body, der vor dem Controller mit dem Schema aus `@orca/protocol` geprüft wird. */
export function ZodBody(schema: z.ZodType): ParameterDecorator {
  return Body(new ZodValidationPipe(schema));
}
