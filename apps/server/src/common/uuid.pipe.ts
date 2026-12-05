import { NotFoundException, type PipeTransform } from "@nestjs/common";
import { z } from "zod";

/** Pfad-Parameter, die eine UUID sein müssen; alles andere kann nichts finden und ergibt 404 (statt eines Datenbankfehlers). */
export class UuidPipe implements PipeTransform<unknown, string> {
  transform(value: unknown): string {
    const result = z.uuid().safeParse(value);
    if (!result.success) {
      throw new NotFoundException();
    }
    return result.data;
  }
}
