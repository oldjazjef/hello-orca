import type { CommandRunner } from "./exec.js";

/** Commit-Identität, mit der Agents im Runner committen. */
export interface GitIdentity {
  readonly name: string;
  readonly email: string;
}

/** Neutrale Identität, wenn der Host keine Git-Konfiguration hat. */
export const FALLBACK_IDENTITY: GitIdentity = { name: "hello-orca", email: "noreply@hello-orca.invalid" };

/** Umgebungsvariablen, mit denen Git die Identität ohne `.gitconfig` im Container bekommt. */
export function identityEnv(identity: GitIdentity): Record<string, string> {
  return {
    GIT_AUTHOR_NAME: identity.name,
    GIT_AUTHOR_EMAIL: identity.email,
    GIT_COMMITTER_NAME: identity.name,
    GIT_COMMITTER_EMAIL: identity.email,
  };
}

/** Ein Wert aus der Git-Konfiguration: einzeilig, gekürzt, ohne Steuerzeichen; `undefined`, wenn nichts Brauchbares da ist. */
function clean(value: string): string | undefined {
  // eslint-disable-next-line no-control-regex -- Steuerzeichen (Zeilenumbrüche usw.) gehören nicht in Namen und E-Mail-Adressen.
  const text = value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);
  return text === "" ? undefined : text;
}

/**
 * Liest `user.name` und `user.email` aus der globalen Git-Konfiguration des Hosts (`git config --global --get`). Fehlt
 * Git oder ein Wert, gilt dafür die neutrale Identität. Es wird nur die globale Konfiguration gelesen und sonst nichts
 * übernommen (keine Credential-Helper, URL-Umschreibungen usw.).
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
