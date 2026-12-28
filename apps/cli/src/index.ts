#!/usr/bin/env node
import { parse } from "./args.js";
import { CliError, EXIT } from "./errors.js";
import { createIo } from "./io.js";
import { runDetached, runLocal } from "./local/commands.js";
import { runServer } from "./server/commands.js";

const HELP = `hello-orca: put together a team of models and delegate work to it.

On this machine (Claude Code and Codex CLI):
  init [--force]                  assemble a team for the installed CLIs
  team                            show the team
  delegate <member> "<task>"      run a task  [--after 1,2] [--title t] [--background]
  plan "<goal>"                   let the planner split a goal  [--out plan.json] [--run] [--background]
  run <plan.json>                 run a plan  [--background]
  reply <n> "<feedback>"          continue a task in its session
  status [n] | result <n> | logs <n>
  wait [n…]                       until the tasks finish  [--timeout seconds]
  diff <n> | merge <n> | cancel <n> | clean
  guide | skill                   instructions for a coordinating agent

Against a hello-orca server:
  server help

Every command takes --json. delegate, plan and reply also take --file <path> instead of the text.
 Exit codes: 0 ok, 1 failed, 2 usage, 3 still running, 4 waiting for you.`;

async function main(argv: readonly string[]): Promise<number> {
  // The background runner gets its follow-up text after `--`, whatever it looks like.
  if (argv[0] === "_run") {
    return runDetached(process.cwd(), argv.slice(1).filter((word, index) => !(index === 2 && word === "--")));
  }
  const { words, flags } = parse(argv);
  const io = createIo(flags.json);
  const [command, ...args] = words;
  if (command === "server") {
    const [sub, ...rest] = args;
    return runServer(flags.help ? "help" : (sub ?? "help"), rest, flags, io);
  }
  if (command === undefined || command === "help" || flags.help) {
    io.out(HELP);
    return EXIT.ok;
  }
  return runLocal(command, args, flags, io, process.cwd());
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    const code = error instanceof CliError ? error.exitCode : EXIT.failed;
    if (process.argv.includes("--json")) {
      process.stdout.write(`${JSON.stringify({ error: message })}\n`);
    } else {
      process.stderr.write(`${message}\n`);
    }
    process.exitCode = code;
  },
);
