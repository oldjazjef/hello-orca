import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { CliError, EXIT } from "../errors.js";
import { capture } from "./process.js";

/** Folder at the repository root for tasks, logs and worktrees; never committed. */
export const STATE_DIR = ".hello-orca";

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const run = await capture("git", args, cwd);
  if (run.code !== 0) {
    throw new CliError(`git ${args.join(" ")} failed: ${(run.stderr || run.stdout).trim()}`, EXIT.failed);
  }
  return run.stdout.trim();
}

/**
 * Root of the main working tree. A delegated agent works in a linked worktree and still sees the same team and tasks.
 */
export async function findRoot(cwd: string): Promise<string> {
  const run = await capture("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd);
  if (run.code !== 0) {
    throw new CliError("hello-orca works inside a git repository (run `git init` and make a first commit).");
  }
  return dirname(resolve(run.stdout.trim()));
}

/** Keeps the state folder out of `git status` without touching the repository's .gitignore. */
export async function excludeStateDir(root: string): Promise<void> {
  const exclude = join(await git(root, "rev-parse", "--path-format=absolute", "--git-common-dir"), "info", "exclude");
  const current = await readFile(exclude, "utf8").catch(() => "");
  if (!current.split("\n").includes(`${STATE_DIR}/`)) {
    await mkdir(dirname(exclude), { recursive: true });
    await appendFile(exclude, `${current === "" || current.endsWith("\n") ? "" : "\n"}${STATE_DIR}/\n`);
  }
}

export function headCommit(cwd: string): Promise<string> {
  return git(cwd, "rev-parse", "HEAD").catch(() => {
    throw new CliError("The repository has no commit yet; make a first commit.");
  });
}

/** Commits everything in a task's worktree; `false` if nothing changed. */
export async function commitAll(worktree: string, message: string): Promise<boolean> {
  await git(worktree, "add", "-A");
  if ((await git(worktree, "status", "--porcelain")) === "") {
    return false;
  }
  await git(worktree, "commit", "-m", message);
  return true;
}
