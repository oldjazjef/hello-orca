import { z } from "zod";

// Modell pro Agent (FR-TEAM-02): optional; ohne Angabe nimmt die CLI im Runner ihr eigenes Standardmodell. Der Host
// übergibt den Namen unverändert an die CLI (`claude --model <name>`, `codex exec --model <name>`), siehe
// `apps/host/src/job-plan.ts` und `apps/host/src/codex-plan.ts`.

/** Höchstlänge eines Modellnamens. */
export const AGENT_MODEL_MAX_LENGTH = 100;

/**
 * Name eines Modells, wie ihn die CLI erwartet: ein Alias (`sonnet`, `opus`) oder ein voller Name
 * (`claude-sonnet-5-5`, `gpt-6.2-sol`). Erlaubt sind Buchstaben, Ziffern und `. _ : / @ [ ] -`, am Anfang ein Buchstabe
 * oder eine Ziffer, damit der Name nie als Option der CLI gelesen wird. Leerzeichen und Shell-Zeichen sind verboten.
 */
export const AgentModel = z
  .string()
  .trim()
  .min(1, { error: "Der Modellname ist leer." })
  .max(AGENT_MODEL_MAX_LENGTH, { error: `Höchstens ${String(AGENT_MODEL_MAX_LENGTH)} Zeichen erlaubt.` })
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]*$/, {
    error: "Nur Buchstaben, Ziffern und die Zeichen . _ : / @ [ ] - (keine Leerzeichen).",
  });
export type AgentModel = z.infer<typeof AgentModel>;

/**
 * Modell eines Agents in Formularen: leer oder fehlend heisst «Standard der CLI» (`null`), sonst ein gültiger Name.
 */
export const OptionalAgentModel = z
  .union([z.null(), z.string()])
  .optional()
  .transform((value) => (value === undefined || value === null ? null : value.trim()))
  .pipe(z.union([z.null(), z.literal("").transform(() => null), AgentModel]));
export type OptionalAgentModel = z.output<typeof OptionalAgentModel>;

/**
 * Vorschläge für das Modellfeld je Capability. Es sind nur Vorschläge: Das Feld nimmt jeden gültigen Namen, damit neue
 * Modelle ohne hello-orca-Update nutzbar sind.
 * - `claude`: die Aliase aus `claude --help` (Claude Code 2.1.339); sie zeigen immer auf das neueste Modell der Familie.
 * - `codex`: die mitgelieferten Modelle der Codex CLI 0.174.0 (Version im Runner-Image), neueste zuerst.
 */
export const AGENT_MODEL_SUGGESTIONS: Readonly<Record<string, readonly string[]>> = {
  claude: ["fable", "opus", "sonnet", "haiku"],
  codex: ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-sol", "gpt-6.1-terra"],
};

/** Vorschläge für eine Capability; leer bei Capabilities ohne bekannte CLI. */
export function modelSuggestionsFor(capability: string): readonly string[] {
  return AGENT_MODEL_SUGGESTIONS[capability] ?? [];
}
