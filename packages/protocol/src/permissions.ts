import { z } from "zod";

// Permissions per agent (FR-TEAM-02): how much the CLI may do in the runner without asking. The host translates the
// mode into flags of the respective CLI (see `apps/host/src/job-plan.ts` and `apps/host/src/codex-plan.ts`).

/**
 * Mode of an agent:
 * - `read_only`: read only, no changes; jobs never commit or push.
 * - `edit`: change files and run arbitrary commands in the runner (default).
 * - `edit_and_run`: change files, but only run the commands approved in `allowedCommands`.
 * - `full`: everything allowed; recommended only in isolated runners. Only owners and admins may set it.
 */
export const PermissionMode = z.enum(["read_only", "edit", "edit_and_run", "full"]);
export type PermissionMode = z.infer<typeof PermissionMode>;

export const DEFAULT_PERMISSION_MODE: PermissionMode = "edit";

/** Maximum number of approved command prefixes per agent. */
export const ALLOWED_COMMANDS_MAX = 50;
/** Maximum length of an approved command prefix. */
export const ALLOWED_COMMAND_MAX_LENGTH = 200;

/**
 * An approved command prefix, e.g. `pnpm test` or `npm run build`. Allowed are letters, digits and the
 * characters space, `.`, `_`, `/`, `:`, `=`, `@`, `+`, `-`. Line breaks and shell operators (`;`, `&`, `|`,
 * `$`, quotes, parentheses, `*`) are forbidden because otherwise the CLI would approve more than stated here.
 */
export const AllowedCommand = z
  .string()
  .trim()
  .min(1, { error: "An approved command is empty." })
  .max(ALLOWED_COMMAND_MAX_LENGTH, { error: `At most ${String(ALLOWED_COMMAND_MAX_LENGTH)} characters per command allowed.` })
  .regex(/^[A-Za-z0-9][A-Za-z0-9 ._/:=@+-]*$/, {
    error: "Only letters, digits and the characters space . _ / : = @ + - (no line breaks, no shell operators).",
  });
export type AllowedCommand = z.infer<typeof AllowedCommand>;

/** Permissions of an agent; `allowedCommands` only applies in `edit_and_run` mode. */
export const AgentPermissions = z.object({
  mode: PermissionMode,
  allowedCommands: z
    .array(AllowedCommand)
    .max(ALLOWED_COMMANDS_MAX, { error: `At most ${String(ALLOWED_COMMANDS_MAX)} commands allowed.` })
    .default([]),
});
export type AgentPermissions = z.infer<typeof AgentPermissions>;

/** Permissions as an agent gets them when none are given. */
export const DEFAULT_AGENT_PERMISSIONS: AgentPermissions = { mode: DEFAULT_PERMISSION_MODE, allowedCommands: [] };
