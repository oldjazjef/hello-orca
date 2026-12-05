#!/usr/bin/env node
// orca-host Daemon – verbindet sich ausgehend zur Instanz, startet Runner-Container; später Single-Binary via Bun.
import { main } from "./cli.js";
import { defaultContext } from "./commands.js";
import { CliError } from "./errors.js";
import { readHostVersion } from "./version.js";

const controller = new AbortController();
for (const signalName of ["SIGINT", "SIGTERM"] as const) {
  process.once(signalName, () => {
    controller.abort();
  });
}

main(process.argv.slice(2), defaultContext(), controller.signal, readHostVersion()).then(
  () => {
    process.exit(0);
  },
  (error: unknown) => {
    console.error(error instanceof CliError ? error.message : error);
    process.exit(1);
  },
);
