/** Fehler mit einer für Benutzer gedachten deutschen Meldung; die CLI gibt sie ohne Stacktrace aus. */
export class CliError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliError";
  }
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
