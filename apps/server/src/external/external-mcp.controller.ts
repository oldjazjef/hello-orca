import { All, Controller, Inject, Logger, Req, Res, UseGuards } from "@nestjs/common";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { Throttle, ThrottlerGuard } from "@nestjs/throttler";
import type { Request, Response } from "express";
import { Public } from "../auth/public.decorator.js";
import { CONFIG } from "../config/config.module.js";
import { type AppConfig, loadConfig } from "../config/env.js";
import { AccessTokensService } from "./access-tokens.service.js";
import { ExternalKnowledgeService } from "./external-knowledge.service.js";
import { createExternalMcpServer } from "./external-mcp.server.js";

const BEARER = /^Bearer\s+(\S+)\s*$/i;

function rpcError(response: Response, status: number, message: string): void {
  response.status(status).json({ jsonrpc: "2.0", error: { code: -32000, message }, id: null });
}

/**
 * The external MCP endpoint (Streamable HTTP, stateless): tools such as Claude Code, Claude Desktop or Cursor read the
 * knowledge with a personal access token. No cookie is accepted, so there is nothing a cross-site request could use.
 */
@Controller("mcp")
export class ExternalMcpController {
  private readonly logger = new Logger("ExternalMcp");

  constructor(
    private readonly tokens: AccessTokensService,
    private readonly knowledge: ExternalKnowledgeService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @All()
  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: () => loadConfig().mcpRateLimit, ttl: 60_000 } })
  async handle(@Req() request: Request, @Res() response: Response): Promise<void> {
    const token = BEARER.exec(request.headers.authorization ?? "")?.[1];
    const identity = token === undefined ? undefined : await this.tokens.authenticate(token);
    if (identity === undefined) {
      response.setHeader("WWW-Authenticate", 'Bearer realm="hello-orca"');
      rpcError(response, 401, "A valid access token is required (Authorization: Bearer orca_pat_…).");
      return;
    }
    if (request.method !== "POST") {
      response.setHeader("Allow", "POST");
      rpcError(response, 405, "This server is stateless; send requests with POST.");
      return;
    }
    const server = createExternalMcpServer(identity, this.knowledge, this.config.version);
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    response.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      // The SDK's class declares optional callbacks in a way `exactOptionalPropertyTypes` rejects.
      // The SDK's transport declares optional callbacks as `T | undefined`, which `exactOptionalPropertyTypes` rejects.
      // eslint-disable-next-line @typescript-eslint/consistent-type-assertions, @typescript-eslint/no-unnecessary-type-assertion
      await server.connect(transport as Transport);
      await transport.handleRequest(request, response, request.body);
    } catch (error: unknown) {
      this.logger.error(`MCP request failed: ${error instanceof Error ? error.message : String(error)}`);
      if (!response.headersSent) {
        rpcError(response, 500, "Internal error.");
      }
    }
  }
}
