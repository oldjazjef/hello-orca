/** Stands for the token in the instructions when none was just created. */
export const TOKEN_PLACEHOLDER = "<token>";

export interface McpSnippet {
  readonly id: "claudeCode" | "claudeDesktop" | "cursor";
  readonly code: string;
}

/** How the common MCP clients are configured for this server (Streamable HTTP with a bearer token). */
export function mcpSnippets(url: string, token: string = TOKEN_PLACEHOLDER): readonly McpSnippet[] {
  const header = `Bearer ${token}`;
  return [
    { id: "claudeCode", code: `claude mcp add --transport http hello-orca ${url} \\\n  --header "Authorization: ${header}"` },
    {
      id: "claudeDesktop",
      // Claude Desktop starts local servers only; `mcp-remote` bridges to the HTTP endpoint. The header value is passed
      // through the environment because Desktop on Windows splits arguments at spaces.
      code: JSON.stringify(
        { mcpServers: { "hello-orca": { command: "npx", args: ["-y", "mcp-remote", url, "--header", "Authorization:${ORCA_AUTH}", ...(url.startsWith("http:") ? ["--allow-http"] : [])], env: { ORCA_AUTH: header } } } },
        null,
        2,
      ),
    },
    { id: "cursor", code: JSON.stringify({ mcpServers: { "hello-orca": { url, headers: { Authorization: header } } } }, null, 2) },
  ];
}
