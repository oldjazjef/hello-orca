import { z } from "zod";
import { networkHostProblem } from "./harness.js";
import { IsoTimestamp } from "./workspaces.js";

// Model providers (FR-PROV-01..04): besides the CLIs' own subscription login, agents can run on an API key or on any
// compatible endpoint. hello-orca starts no runner of its own for this; it points the existing CLIs at the provider:
// - Anthropic API and Anthropic-compatible endpoints (Ollama, OpenRouter, LM Studio, vLLM, LiteLLM …) run with Claude Code
//   (`ANTHROPIC_API_KEY`, or `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN`).
// - OpenAI API and OpenAI-compatible endpoints that speak the Responses API (Ollama, OpenRouter, LM Studio, vLLM …) run
//   with Codex CLI (custom `model_providers` entry with `wire_api = "responses"`; Codex no longer supports Chat Completions).
// Providers belong to a workspace; owners and admins manage them. Keys are stored encrypted and never returned.

/** Kind of a provider: decides the CLI (`providerCli`) and whether a base URL is needed. */
export const ModelProviderKind = z.enum(["anthropic", "anthropic_compatible", "openai", "openai_compatible"]);
export type ModelProviderKind = z.infer<typeof ModelProviderKind>;

/** The CLI (agent capability) that runs a provider's models. */
export function providerCli(kind: ModelProviderKind): "claude" | "codex" {
  return kind === "anthropic" || kind === "anthropic_compatible" ? "claude" : "codex";
}

/** Does the kind need its own base URL? The official APIs use their fixed address. */
export function providerNeedsBaseUrl(kind: ModelProviderKind): boolean {
  return kind === "anthropic_compatible" || kind === "openai_compatible";
}

/** Does the kind need an API key? Compatible endpoints (e.g. a local Ollama) often work without one. */
export function providerNeedsApiKey(kind: ModelProviderKind): boolean {
  return kind === "anthropic" || kind === "openai";
}

/** Fixed base URLs of the official APIs (as the CLIs expect them). */
export const PROVIDER_DEFAULT_BASE_URLS: Readonly<Record<"anthropic" | "openai", string>> = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com/v1",
};

/** The address the CLI talks to: the fixed one of the official API or the provider's own. */
export function effectiveBaseUrl(provider: { readonly kind: ModelProviderKind; readonly baseUrl: string | null }): string {
  if (provider.kind === "anthropic" || provider.kind === "openai") {
    return PROVIDER_DEFAULT_BASE_URLS[provider.kind];
  }
  return provider.baseUrl ?? "";
}

/**
 * Hostname of a provider's address that the runner's network allowlist needs, or `undefined` if it is not a public
 * hostname (IP address, `localhost`, `host.docker.internal` without a dot suffix …): those the egress proxy blocks on principle.
 */
export function providerAllowHost(baseUrl: string): string | undefined {
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  return networkHostProblem(host) === undefined ? host : undefined;
}

export const PROVIDER_NAME_MAX_LENGTH = 60;
export const PROVIDER_API_KEY_MAX_LENGTH = 4000;
export const PROVIDER_BASE_URL_MAX_LENGTH = 500;

/** Base URL of a compatible endpoint: http(s), without user, query and fragment. */
export const ProviderBaseUrl = z
  .string()
  .trim()
  .max(PROVIDER_BASE_URL_MAX_LENGTH, { error: `At most ${String(PROVIDER_BASE_URL_MAX_LENGTH)} characters allowed.` })
  .superRefine((value, context) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      context.addIssue({ code: "custom", message: "Not a valid address (e.g. https://openrouter.ai/api or http://host.docker.internal:11434)." });
      return;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      context.addIssue({ code: "custom", message: "Only http:// and https:// addresses are allowed." });
    } else if (url.username !== "" || url.password !== "") {
      context.addIssue({ code: "custom", message: "Put the key into the API key field, not into the address." });
    } else if (url.search !== "" || url.hash !== "") {
      context.addIssue({ code: "custom", message: "The address must not contain ? or #." });
    }
  })
  .transform((value) => value.replace(/\/+$/, ""));

const ApiKey = z
  .string()
  .trim()
  .max(PROVIDER_API_KEY_MAX_LENGTH, { error: `At most ${String(PROVIDER_API_KEY_MAX_LENGTH)} characters allowed.` })
  .regex(/^[\x21-\x7e]*$/, { error: "The key must not contain spaces or special characters." });

/**
 * Creating or changing a provider. `apiKey`: missing or empty on change keeps the stored key; `clearApiKey` removes it
 * (only for compatible endpoints). The check that the official APIs have a key needs the stored state and runs in the server.
 */
export const ModelProviderInput = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, { error: "Please enter a name." })
      .max(PROVIDER_NAME_MAX_LENGTH, { error: `At most ${String(PROVIDER_NAME_MAX_LENGTH)} characters allowed.` }),
    kind: ModelProviderKind,
    baseUrl: z.union([z.null(), z.literal(""), ProviderBaseUrl]).optional(),
    apiKey: ApiKey.optional(),
    clearApiKey: z.boolean().default(false),
  })
  .superRefine((input, context) => {
    const hasUrl = input.baseUrl !== undefined && input.baseUrl !== null && input.baseUrl !== "";
    if (providerNeedsBaseUrl(input.kind) && !hasUrl) {
      context.addIssue({ code: "custom", path: ["baseUrl"], message: "A compatible endpoint needs its address." });
    }
    if (input.clearApiKey && providerNeedsApiKey(input.kind)) {
      context.addIssue({ code: "custom", path: ["clearApiKey"], message: "The official API needs a key." });
    }
  })
  .transform((input) => ({
    name: input.name,
    kind: input.kind,
    baseUrl: providerNeedsBaseUrl(input.kind) && typeof input.baseUrl === "string" && input.baseUrl !== "" ? input.baseUrl : null,
    apiKey: input.apiKey === undefined || input.apiKey === "" ? undefined : input.apiKey,
    clearApiKey: input.clearApiKey,
  }));
export type ModelProviderInput = z.output<typeof ModelProviderInput>;
export type ModelProviderInputInput = z.input<typeof ModelProviderInput>;

/** A provider as the API returns it: never with the key, only whether one is stored and its last characters. */
export const ModelProvider = z.object({
  id: z.uuid(),
  workspaceId: z.uuid(),
  name: z.string(),
  kind: ModelProviderKind,
  /** Own address of a compatible endpoint; `null` for the official APIs. */
  baseUrl: z.string().nullable(),
  hasApiKey: z.boolean(),
  /** Last 4 characters of the key (e.g. `…a1b2`), so that several keys can be told apart; `null` without a key. */
  apiKeyHint: z.string().nullable(),
  /** How many agents (templates and project teams) use the provider. */
  agentCount: z.number().int().min(0),
  createdAt: IsoTimestamp,
  updatedAt: IsoTimestamp,
});
export type ModelProvider = z.infer<typeof ModelProvider>;

export const ModelProviderListResponse = z.object({ providers: z.array(ModelProvider) });
export type ModelProviderListResponse = z.infer<typeof ModelProviderListResponse>;

/** The provider of a job as the host receives it (in `assignJob`), with the decrypted key. */
export const JobProvider = z.object({
  kind: ModelProviderKind,
  /** Address the CLI talks to (for the official APIs their fixed address). */
  baseUrl: z.url().max(PROVIDER_BASE_URL_MAX_LENGTH),
  apiKey: z.string().max(PROVIDER_API_KEY_MAX_LENGTH).optional(),
});
export type JobProvider = z.infer<typeof JobProvider>;

/** Model suggestions per provider kind; the field accepts any name, the endpoint decides. */
export const PROVIDER_MODEL_SUGGESTIONS: Readonly<Record<ModelProviderKind, readonly string[]>> = {
  anthropic: ["fable", "opus", "sonnet", "haiku"],
  anthropic_compatible: ["qwen3-coder", "gpt-oss:20b", "gpt-oss:120b"],
  openai: ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-sol"],
  openai_compatible: ["gpt-oss:20b", "gpt-oss:120b", "qwen3-coder"],
};
