import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { CliError } from "../errors.js";

/** The team of a repository, stored in this file at the repository root. */
export const CONFIG_FILE = "hello-orca.team.json";

export const Provider = z.enum(["claude", "codex"]);
export type Provider = z.infer<typeof Provider>;

/**
 * What a member may do on this machine. There is no container around the CLI here:
 * - `read`: look at files and search the web, change nothing.
 * - `edit`: change files in its own git worktree; shell commands only where listed in `commands` (Claude) or inside
 *   the CLI's workspace sandbox (Codex).
 * - `full`: no permission checks at all.
 */
export const Access = z.enum(["read", "edit", "full"]);
export type Access = z.infer<typeof Access>;

const NAME = /^[a-z0-9][a-z0-9-]{0,30}$/;

export const Member = z.strictObject({
  name: z.string().regex(NAME, { error: "A member name has lowercase letters, digits and hyphens." }),
  cli: Provider,
  /** Passed to the CLI unchanged; without it the CLI uses its default model. */
  model: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]*$/).optional(),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
  access: Access,
  /** What the member is good at; used to pick a member and put in front of every task. */
  role: z.string().min(1),
  /** Command prefixes a Claude member with `edit` may run, e.g. `pnpm test`. */
  commands: z.array(z.string().min(1)).optional(),
});
export type Member = z.infer<typeof Member>;

export const TeamConfig = z
  .strictObject({
    members: z.array(Member).min(1),
    /** Member that splits a goal into tasks (`hello-orca plan`). */
    planner: z.string(),
    /** How many tasks `run` executes at the same time. */
    maxParallel: z.number().int().min(1).max(16).default(3),
    /** Time limit per run of a task. */
    timeoutMinutes: z.number().positive().default(30),
  })
  .refine((config) => new Set(config.members.map((member) => member.name)).size === config.members.length, { error: "Member names must be unique." })
  .refine((config) => config.members.some((member) => member.name === config.planner), { error: "The planner is not a member of the team." });
export type TeamConfig = z.infer<typeof TeamConfig>;

/** The default team for the CLIs found on this machine. */
export function assembleTeam(available: readonly Provider[]): TeamConfig {
  const [first] = available;
  if (first === undefined) {
    throw new CliError("Neither `claude` nor `codex` was found. Install and sign in to at least one of them.");
  }
  const claude = available.includes("claude");
  const codex = available.includes("codex");
  /** Uses the preferred CLI if installed, else the other; model aliases only exist for Claude. */
  const pick = (preferred: Provider, claudeModel: string): { cli: Provider; model?: string } => {
    const cli = (preferred === "claude" ? claude : codex) ? preferred : first;
    return cli === "claude" ? { cli, model: claudeModel } : { cli };
  };
  return {
    members: [
      { name: "architect", ...pick("claude", "opus"), access: "read", role: "Plans and analyses: splits work, weighs designs, finds root causes." },
      { name: "coder", ...pick("claude", "sonnet"), access: "edit", role: "Implements features and fixes with tests." },
      { name: "reviewer", ...pick("codex", "opus"), access: "read", role: "Reviews changes for bugs, security and missing tests; a second opinion from another model where possible." },
      { name: "scout", ...pick("claude", "haiku"), access: "read", role: "Quick, cheap lookups: searches the code and the web and summarises." },
    ],
    planner: "architect",
    maxParallel: 3,
    timeoutMinutes: 30,
  };
}

export function parseConfig(text: string): TeamConfig {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new CliError(`${CONFIG_FILE} is not valid JSON.`);
  }
  const parsed = TeamConfig.safeParse(json);
  if (!parsed.success) {
    throw new CliError(`${CONFIG_FILE} is invalid: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

export async function loadConfig(root: string): Promise<TeamConfig> {
  let text: string;
  try {
    text = await readFile(join(root, CONFIG_FILE), "utf8");
  } catch {
    throw new CliError(`No ${CONFIG_FILE} in ${root}. Run \`hello-orca init\` first.`);
  }
  return parseConfig(text);
}

export async function saveConfig(root: string, config: TeamConfig, overwrite: boolean): Promise<void> {
  try {
    await writeFile(join(root, CONFIG_FILE), `${JSON.stringify(config, null, 2)}\n`, { flag: overwrite ? "w" : "wx" });
  } catch {
    throw new CliError(`${CONFIG_FILE} exists already; use --force to replace it.`);
  }
}

export function memberOf(members: readonly Member[], name: string): Member {
  const member = members.find((entry) => entry.name === name);
  if (member === undefined) {
    throw new CliError(`No member "${name}". The team has: ${members.map((entry) => entry.name).join(", ")}.`);
  }
  return member;
}
