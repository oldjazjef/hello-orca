import { NotFoundException, type PipeTransform } from "@nestjs/common";
import { z } from "zod";

/** Path parameters that must be a UUID; anything else can find nothing and yields 404 (instead of a database error). */
export class UuidPipe implements PipeTransform<unknown, string> {
  transform(value: unknown): string {
    const result = z.uuid().safeParse(value);
    if (!result.success) {
      throw new NotFoundException();
    }
    return result.data;
  }
}
