import { HttpErrorResponse } from "@angular/common/http";
import { z } from "zod";
import { localizeMessage } from "../auth/zod-validator";

const ErrorBody = z.object({ message: z.string() });

/** The server's message (`{ message }`, in the active language where it is known), otherwise the fallback text. */
export function apiErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof HttpErrorResponse) {
    const body = ErrorBody.safeParse(error.error);
    if (body.success) {
      return localizeMessage(body.data.message);
    }
  }
  return fallback;
}
