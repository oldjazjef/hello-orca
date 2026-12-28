import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { CliError } from "../errors.js";

/** The sign-in of this user; the password is never stored, only the session token, readable by the user alone. */
const Session = z.object({
  url: z.url(),
  token: z.string().min(1),
  project: z.object({ workspaceId: z.string(), projectId: z.string(), name: z.string() }).optional(),
});
export type Session = z.infer<typeof Session>;

function directory(): string {
  return process.env["HELLO_ORCA_CONFIG_DIR"] ?? join(process.env["APPDATA"] ?? process.env["XDG_CONFIG_HOME"] ?? join(homedir(), ".config"), "hello-orca");
}

const file = (): string => join(directory(), "session.json");

export async function saveSession(session: Session): Promise<void> {
  await mkdir(directory(), { recursive: true, mode: 0o700 });
  await rm(file(), { force: true });
  await writeFile(file(), `${JSON.stringify(session, null, 2)}\n`, { mode: 0o600 });
}

export async function loadSession(): Promise<Session> {
  const text = await readFile(file(), "utf8").catch(() => {
    throw new CliError("Not signed in. Run `hello-orca server login <url> --email <address>`.");
  });
  return Session.parse(JSON.parse(text));
}

export async function deleteSession(): Promise<void> {
  await rm(file(), { force: true });
}
