import { parseArgs } from "node:util";
import { CliError } from "./errors.js";

export interface Flags {
  readonly json: boolean;
  readonly background: boolean;
  readonly force: boolean;
  readonly run: boolean;
  readonly help: boolean;
  readonly title: string | undefined;
  readonly after: string | undefined;
  readonly out: string | undefined;
  /** Read the task, goal or reply from this file. */
  readonly file: string | undefined;
  readonly email: string | undefined;
  readonly choice: number | undefined;
  /** Seconds. */
  readonly timeout: number | undefined;
}

export function parse(argv: readonly string[]): { words: string[]; flags: Flags } {
  const options = {
    json: { type: "boolean" },
    background: { type: "boolean" },
    force: { type: "boolean" },
    run: { type: "boolean" },
    help: { type: "boolean", short: "h" },
    title: { type: "string" },
    after: { type: "string" },
    out: { type: "string" },
    file: { type: "string" },
    email: { type: "string" },
    choice: { type: "string" },
    timeout: { type: "string" },
  } as const;
  let parsed;
  try {
    parsed = parseArgs({ args: [...argv], options, allowPositionals: true });
  } catch (error) {
    throw new CliError(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  const numeric = (value: string | undefined, name: string): number | undefined => {
    if (value === undefined) {
      return undefined;
    }
    const result = Number(value);
    if (!Number.isFinite(result) || result < 0) {
      throw new CliError(`--${name} expects a number.`);
    }
    return result;
  };
  return {
    words: positionals,
    flags: {
      json: values.json ?? false,
      background: values.background ?? false,
      force: values.force ?? false,
      run: values.run ?? false,
      help: values.help ?? false,
      title: values.title,
      after: values.after,
      out: values.out,
      file: values.file,
      email: values.email,
      choice: numeric(values.choice, "choice"),
      timeout: numeric(values.timeout, "timeout"),
    },
  };
}
