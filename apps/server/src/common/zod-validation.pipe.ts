import { BadRequestException, Body, type PipeTransform } from "@nestjs/common";
import type { z } from "zod";

/** Validates a value with a Zod schema and returns the parsed (normalized) output; otherwise 400. */
export function parseOrBadRequest<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) {
    return result.data;
  }
  throw new BadRequestException({
    statusCode: 400,
    error: "Bad Request",
    message: "Invalid request.",
    issues: result.error.issues.map((issue) => ({ path: issue.path.map(String).join("."), message: issue.message })),
  });
}

export class ZodValidationPipe<S extends z.ZodType> implements PipeTransform<unknown, z.output<S>> {
  constructor(private readonly schema: S) {}

  transform(value: unknown): z.output<S> {
    return parseOrBadRequest(this.schema, value);
  }
}

/** Request body that is checked before the controller with the schema from `@orca/protocol`. */
export function ZodBody(schema: z.ZodType): ParameterDecorator {
  return Body(new ZodValidationPipe(schema));
}
