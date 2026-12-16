import { HttpErrorResponse } from "@angular/common/http";
import { z } from "zod";

const ErrorBody = z.object({ message: z.string() });

/** The server's message (`{ message }`), otherwise the fallback text. */
export function apiErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof HttpErrorResponse) {
    const body = ErrorBody.safeParse(error.error);
    if (body.success) {
      return body.data.message;
    }
  }
  return fallback;
}
