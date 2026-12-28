/** A problem the user can fix; printed without a stack trace. */
export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode: number = EXIT.usage,
  ) {
    super(message);
  }
}

/** Exit codes, stable so that a calling agent can branch on them. */
export const EXIT = { ok: 0, failed: 1, usage: 2, timeout: 3, needsInput: 4 } as const;
