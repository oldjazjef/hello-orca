import { type AgentEffort, type AssignJobMessage, type JobProvider, providerNeedsBaseUrl } from "@orca/protocol";

// Model providers (FR-PROV-02): the job runs with the CLI's own client, pointed at an API key or a compatible endpoint
// instead of the login on the host. Claude Code reads `ANTHROPIC_*` (https://code.claude.com/docs/en/llm-gateway),
// Codex CLI a `model_providers` entry with `wire_api = "responses"` (https://developers.openai.com/codex/config-advanced).

/** Id of the Codex provider entry that hello-orca defines per job (not one of Codex's reserved ids). */
export const CODEX_PROVIDER_ID = "orca";

/** Environment variable that carries the key to Codex (`env_key`). */
export const CODEX_PROVIDER_KEY_ENV = "ORCA_PROVIDER_API_KEY";

/**
 * Placeholder token for compatible endpoints without a key: Claude Code needs some credential to start without its own
 * login; local servers such as Ollama ignore it.
 */
export const NO_KEY_TOKEN = "hello-orca";

/**
 * Environment for Claude Code on a provider:
 * - Anthropic API: `ANTHROPIC_API_KEY`.
 * - Compatible endpoint: `ANTHROPIC_BASE_URL` with the key as bearer token (`ANTHROPIC_AUTH_TOKEN`), and the agent's model
 *   for the model aliases too, so that background tasks and subagents (which ask for `haiku`/`sonnet`) stay on the
 *   endpoint instead of asking for a Claude model it does not have. Traffic that is not needed (telemetry, updates) is off.
 *   Pre-release API features are off too (`CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS`): compatible servers such as Ollama do
 *   not know them, and without them Claude Code loads the MCP tools (hello-orca's, the browser) upfront instead of
 *   deferring them behind its tool search, which needs `tool_reference` blocks that only Anthropic's API understands
 *   (https://code.claude.com/docs/en/llm-gateway-protocol). Found by the end-to-end tests (apps/e2e).
 */
export function claudeProviderEnv(job: Pick<AssignJobMessage, "provider" | "model">): Record<string, string> {
  const provider = job.provider;
  if (provider === undefined) {
    return {};
  }
  if (provider.kind === "anthropic") {
    return { ANTHROPIC_API_KEY: provider.apiKey ?? "" };
  }
  const env: Record<string, string> = {
    ANTHROPIC_BASE_URL: provider.baseUrl,
    ANTHROPIC_AUTH_TOKEN: provider.apiKey ?? NO_KEY_TOKEN,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1",
  };
  if (job.model !== undefined) {
    env["ANTHROPIC_MODEL"] = job.model;
    env["ANTHROPIC_DEFAULT_OPUS_MODEL"] = job.model;
    env["ANTHROPIC_DEFAULT_SONNET_MODEL"] = job.model;
    env["ANTHROPIC_DEFAULT_HAIKU_MODEL"] = job.model;
    env["CLAUDE_CODE_SUBAGENT_MODEL"] = job.model;
  }
  return env;
}

/** A TOML string for `codex -c key=value`. */
function tomlString(value: string): string {
  return JSON.stringify(value);
}

/**
 * Overrides (`-c`) that point Codex at the provider: an own `model_providers` entry with the Responses API (Codex no
 * longer supports Chat Completions). The key comes from the environment (`env_key`), never on the command line. A
 * compatible endpoint without a key gets no `env_key`, so Codex sends no authorization.
 */
export function codexProviderArgs(provider: JobProvider | undefined): string[] {
  if (provider === undefined) {
    return [];
  }
  const entry = `model_providers.${CODEX_PROVIDER_ID}`;
  return [
    "-c",
    `model_provider=${tomlString(CODEX_PROVIDER_ID)}`,
    "-c",
    `${entry}.name=${tomlString(provider.kind === "openai" ? "OpenAI API" : "hello-orca provider")}`,
    "-c",
    `${entry}.base_url=${tomlString(provider.baseUrl)}`,
    "-c",
    `${entry}.wire_api=${tomlString("responses")}`,
    ...(provider.apiKey === undefined ? [] : ["-c", `${entry}.env_key=${tomlString(CODEX_PROVIDER_KEY_ENV)}`]),
    // Like Claude's non-essential traffic: no usage analytics to OpenAI when the job runs on a provider.
    "-c",
    "analytics.enabled=false",
  ];
}

/** Environment for Codex on a provider: the key under the name given in `env_key`. */
export function codexProviderEnv(provider: JobProvider | undefined): Record<string, string> {
  return provider?.apiKey === undefined ? {} : { [CODEX_PROVIDER_KEY_ENV]: provider.apiKey };
}

/** Does the job use Codex's web search? It is an OpenAI tool: compatible endpoints usually do not offer it. */
export function codexWebSearchAvailable(job: Pick<AssignJobMessage, "provider">): boolean {
  return job.provider === undefined || job.provider.kind === "openai";
}

/** The provider's key, so that the host can redact it from the output like the project's secrets. */
export function providerSecrets(job: Pick<AssignJobMessage, "provider">): string[] {
  const key = job.provider?.apiKey;
  return key !== undefined && key.length >= 4 ? [key] : [];
}

/** The job's reasoning effort; none on a compatible endpoint, which may reject the parameter. */
export function effortOf(job: Pick<AssignJobMessage, "effort" | "provider">): AgentEffort | undefined {
  return job.provider !== undefined && providerNeedsBaseUrl(job.provider.kind) ? undefined : job.effort;
}
