import type { CommandRunner } from "./exec.js";

/** Commit identity with which agents commit in the runner. */
export interface GitIdentity {
  readonly name: string;
  readonly email: string;
}

/** Neutral identity if the host has no git configuration. */
export const FALLBACK_IDENTITY: GitIdentity = { name: "hello-orca", email: "noreply@hello-orca.invalid" };

/** Environment variables with which git gets the identity without `.gitconfig` in the container. */
export function identityEnv(identity: GitIdentity): Record<string, string> {
  return {
    GIT_AUTHOR_NAME: identity.name,
    GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name,
    GIT_COMMITTER_EMAIL: identity.email,
  };
}

/** A value from the git configuration: single-line, shortened, without control characters; `undefined` if nothing usable is there. */
function clean(value: string): string | undefined {
  // eslint-disable-next-line no-control-regex -- control characters (line breaks etc.) do not belong in names and email addresses.
  const text = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);
  return text === "" ? undefined : text;
}

/**
 * Reads `user.name` and `user.email` from the host's global git configuration (`git config --global --get`). If git
 * or a value is missing, the neutral identity applies for it. Only the global configuration is read and nothing else is
 * adopted (no credential helpers, URL rewrites etc.).
 */
export async function readHostIdentity(run: CommandRunner): Promise<GitIdentity> {
  const get = async (key: string): Promise<string | undefined> => {
    try {
      const result = await run("git", ["config", "--global", "--get", key], { timeoutMs: 10_000 });
      return result.exitCode === 0 ? clean(result.stdout) : undefined;
    } catch {
      return undefined;
    }
  };
  const [name, email] = await Promise.all([get("user.name"), get("user.email")]);
  return { name: name ?? FALLBACK_IDENTITY.name, email: email ?? FALLBACK_IDENTITY.email };
}
