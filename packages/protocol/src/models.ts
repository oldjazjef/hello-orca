import { z } from "zod";

// Model per agent (FR-TEAM-02): optional; without one the CLI in the runner uses its own default model. The host
// passes the name unchanged to the CLI (`claude --model <name>`, `codex exec --model <name>`), see
// `apps/host/src/job-plan.ts` and `apps/host/src/codex-plan.ts`.

/** Maximum length of a model name. */
export const AGENT_MODEL_MAX_LENGTH = 100;

/**
 * Name of a model as the CLI expects it: an alias (`sonnet`, `opus`) or a full name
 * (`claude-sonnet-5-5`, `gpt-6.2-sol`). Allowed are letters, digits and `. _ : / @ [ ] -`, starting with a letter
 * or digit so the name is never read as a CLI option. Spaces and shell characters are forbidden.
 */
export const AgentModel = z
  .string()
  .trim()
  .min(1, { error: "The model name is empty." })
  .max(AGENT_MODEL_MAX_LENGTH, { error: `At most ${String(AGENT_MODEL_MAX_LENGTH)} characters allowed.` })
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]*$/, {
    error: "Only letters, digits and the characters . _ : / @ [ ] - (no spaces).",
  });
export type AgentModel = z.infer<typeof AgentModel>;

/**
 * Model of an agent in forms: empty or missing means "CLI default" (`null`), otherwise a valid name.
 */
export const OptionalAgentModel = z
  .union([z.null(), z.string()])
  .optional()
  .transform((value) => (value === undefined || value === null ? null : value.trim()))
  .pipe(z.union([z.null(), z.literal("").transform(() => null), AgentModel]));
export type OptionalAgentModel = z.output<typeof OptionalAgentModel>;

/** Reasoning effort of the CLI (`claude --effort`, Codex `model_reasoning_effort`). */
export const AgentEffort = z.enum(["low", "medium", "high", "xhigh", "max"]);
export type AgentEffort = z.infer<typeof AgentEffort>;

/** Effort of an agent in forms: empty or missing means "CLI default" (`null`). */
export const OptionalAgentEffort = z
  .union([z.null(), z.literal("").transform(() => null), AgentEffort])
  .optional()
  .transform((value) => value ?? null);
export type OptionalAgentEffort = z.output<typeof OptionalAgentEffort>;

/**
 * Suggestions for the model field per capability. They are only suggestions: the field accepts any valid name so that new
 * models can be used without a hello-orca update.
 * - `claude`: the aliases from `claude --help` (Claude Code 2.1.339); they always point to the newest model of the family.
 * - `codex`: the bundled models of Codex CLI 0.174.0 (version in the runner image), newest first.
 */
export const AGENT_MODEL_SUGGESTIONS: Readonly<Record<string, readonly string[]>> = {
  claude: ["fable", "opus", "sonnet", "haiku"],
  codex: ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-sol", "gpt-6.1-terra"],
};

/** Suggestions for a capability; empty for capabilities without a known CLI. */
export function modelSuggestionsFor(capability: string): readonly string[] {
  return AGENT_MODEL_SUGGESTIONS[capability] ?? [];
}
