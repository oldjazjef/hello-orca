import { mcpSnippets, TOKEN_PLACEHOLDER } from "./mcp-snippets";

describe("mcpSnippets", () => {
  const url = "https://orca.example.com/api/mcp";

  it("configures Claude Code, Claude Desktop and Cursor with the endpoint and the token", () => {
    const [code, desktop, cursor] = mcpSnippets(url, "orca_pat_abc");
    expect(code?.code).toContain(`claude mcp add --transport http hello-orca ${url}`);
    expect(code?.code).toContain('--header "Authorization: Bearer orca_pat_abc"');
    expect(JSON.parse(desktop?.code ?? "")).toEqual({
      mcpServers: { "hello-orca": { command: "npx", args: ["-y", "mcp-remote", url, "--header", "Authorization:${ORCA_AUTH}"], env: { ORCA_AUTH: "Bearer orca_pat_abc" } } },
    });
    expect(JSON.parse(cursor?.code ?? "")).toEqual({ mcpServers: { "hello-orca": { url, headers: { Authorization: "Bearer orca_pat_abc" } } } });
  });

  it("uses a placeholder without a token", () => {
    expect(mcpSnippets(url)[0]?.code).toContain(TOKEN_PLACEHOLDER);
  });
});
