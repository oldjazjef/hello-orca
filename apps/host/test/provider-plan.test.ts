import { describe, expect, it } from "vitest";
import type { AssignJobMessage } from "@orca/protocol";
import { CLAUDE_ADAPTER, CODEX_ADAPTER } from "../src/cli-adapter.js";
import { codexArgv } from "../src/codex-plan.js";
import { claudeProviderEnv, codexProviderArgs, CODEX_PROVIDER_KEY_ENV, NO_KEY_TOKEN, providerSecrets } from "../src/provider-plan.js";
import { assignment } from "./fakes-job.js";

const PATHS = { mcpConfigPath: "/orca/jobs/abc/mcp.json", socketPath: "/orca/jobs/abc/agent.sock" };

function job(overrides: Partial<AssignJobMessage>): AssignJobMessage {
  return assignment(overrides);
}

describe("model providers for Claude Code", () => {
  it("runs on the Anthropic API key without the login token wrapper", () => {
    const launch = CLAUDE_ADAPTER.launch(job({ provider: { kind: "anthropic", baseUrl: "https://api.anthropic.com", apiKey: "sk-ant-test-1234" } }), PATHS);
    expect(launch.argv[0]).toBe("claude");
    expect(launch.env).toEqual({ MCP_TOOL_TIMEOUT: "86400000", CLAUDE_CODE_MCP_STARTUP_WAIT_MS: "30000", ANTHROPIC_API_KEY: "sk-ant-test-1234" });
  });

  it("points a compatible endpoint at the base URL and maps every model alias to the agent's model", () => {
    const env = claudeProviderEnv({ model: "qwen3-coder", provider: { kind: "anthropic_compatible", baseUrl: "http://host.docker.internal:11434" } });
    expect(env).toEqual({
      ANTHROPIC_BASE_URL: "http://host.docker.internal:11434",
      ANTHROPIC_AUTH_TOKEN: NO_KEY_TOKEN,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS: "1",
      ANTHROPIC_MODEL: "qwen3-coder",
      ANTHROPIC_DEFAULT_OPUS_MODEL: "qwen3-coder",
      ANTHROPIC_DEFAULT_SONNET_MODEL: "qwen3-coder",
      ANTHROPIC_DEFAULT_HAIKU_MODEL: "qwen3-coder",
      CLAUDE_CODE_SUBAGENT_MODEL: "qwen3-coder",
    });
  });

  it("keeps the login wrapper without a provider", () => {
    expect(CLAUDE_ADAPTER.launch(job({}), PATHS).argv.slice(0, 2)).toEqual(["sh", "-c"]);
    expect(claudeProviderEnv({})).toEqual({});
  });
});

describe("model providers for Codex", () => {
  it("defines its own provider entry with the Responses API and the key only in the environment", () => {
    const provider = { kind: "openai_compatible" as const, baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-or-secret-5678" };
    const launch = CODEX_ADAPTER.launch(job({ provider, model: "openai/gpt-oss-120b" }), PATHS);
    expect(launch.env).toEqual({ TZ: "UTC", [CODEX_PROVIDER_KEY_ENV]: "sk-or-secret-5678" });
    expect(launch.argv.join(" ")).not.toContain("sk-or-secret-5678");
    expect(launch.argv).toContain('model_provider="orca"');
    expect(launch.argv).toContain('model_providers.orca.base_url="https://openrouter.ai/api/v1"');
    expect(launch.argv).toContain('model_providers.orca.wire_api="responses"');
    expect(launch.argv).toContain(`model_providers.orca.env_key="${CODEX_PROVIDER_KEY_ENV}"`);
    // OpenAI's hosted web search is not offered by compatible endpoints.
    expect(launch.argv).toContain('web_search="disabled"');
  });

  it("sends no authorization to an endpoint without a key", () => {
    const args = codexProviderArgs({ kind: "openai_compatible", baseUrl: "http://host.docker.internal:11434/v1" });
    expect(args.some((arg) => arg.includes("env_key"))).toBe(false);
    // No usage analytics to OpenAI from a job on a provider.
    expect(args.slice(-2)).toEqual(["-c", "analytics.enabled=false"]);
  });

  it("keeps web search for the OpenAI API and nothing changes without a provider", () => {
    const withKey = codexArgv(job({ provider: { kind: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "sk-proj-abcdef" } }), "do it", PATHS.socketPath);
    expect(withKey).toContain('web_search="live"');
    const plain = codexArgv(job({}), "do it", PATHS.socketPath);
    expect(plain.some((arg) => arg.startsWith("model_provider"))).toBe(false);
  });

  it("redacts the provider key in the output", () => {
    expect(providerSecrets(job({ provider: { kind: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "sk-proj-abcdef" } }))).toEqual(["sk-proj-abcdef"]);
    expect(providerSecrets(job({}))).toEqual([]);
  });
});
