import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";

// A scripted stand-in for a model provider: the Anthropic Messages API (what Claude Code talks to with
// `ANTHROPIC_BASE_URL`) and the OpenAI Responses API (what Codex talks to with a `model_providers` entry). The real CLIs
// run against it, so every test exercises the CLI, its tools and hello-orca's plumbing around it; only the model's
// answers are fixed. A script is chosen by a text that occurs in the conversation's first user message (the job prompt);
// its step is the number of answers the model has already given in that conversation, so a resumed session continues
// where it left off.

/** What the model does in one turn. */
export type MockStep =
  /** Runs a shell command with the CLI's shell tool (Claude: `Bash`, Codex: `shell`/`exec_command`). */
  | { readonly kind: "bash"; readonly command: string }
  /** Calls any tool by its name as the CLI offers it (e.g. `mcp__orca__board_add_note`). */
  | {
      readonly kind: "tool";
      readonly name: string;
      readonly input: Readonly<Record<string, unknown>>;
    }
  /** Answers with text and ends the turn. */
  | { readonly kind: "text"; readonly text: string };

export interface MockScript {
  /** Text that the conversation's first user message contains. */
  readonly match: string;
  /** Steps in order; after the last one the model answers `finalText`. */
  readonly steps: readonly MockStep[];
  readonly finalText?: string;
  /**
   * Only one conversation runs the script: once its first step was answered, a new conversation that matches is
   * treated as unmatched. For prompts whose text comes back later in other runs (the coordinator sees the request
   * again in its status runs).
   */
  readonly once?: boolean;
}

/** A request that reached a script: which step was answered and what the tools returned before it. */
export interface MockCall {
  readonly api: "anthropic" | "openai";
  readonly match: string;
  readonly step: number;
  readonly model: string;
  /** Text of the tool results the CLI sent back with this request (the answers to the previous step). */
  readonly toolResults: readonly string[];
  /** Text of the request's latest user message (the prompt of a new or resumed run); empty for Codex. */
  readonly userText: string;
  /** Names of the tools the CLI offered. */
  readonly tools: readonly string[];
}

const AnthropicContent = z.union([
  z.string(),
  z.array(
    z.looseObject({
      type: z.string(),
      text: z.string().optional(),
      content: z
        .union([
          z.string(),
          z.array(
            z.looseObject({ type: z.string(), text: z.string().optional() }),
          ),
        ])
        .optional(),
    }),
  ),
]);

const AnthropicRequest = z.looseObject({
  model: z.string(),
  stream: z.boolean().optional(),
  tools: z.array(z.looseObject({ name: z.string().optional() })).optional(),
  messages: z.array(
    z.looseObject({ role: z.string(), content: AnthropicContent }),
  ),
});

const OpenAiInputItem = z.looseObject({
  type: z.string().optional(),
  role: z.string().optional(),
  content: z
    .union([
      z.string(),
      z.array(z.looseObject({ type: z.string(), text: z.string().optional() })),
    ])
    .optional(),
  output: z
    .union([
      z.string(),
      z.array(
        z.looseObject({
          type: z.string().optional(),
          text: z.string().optional(),
        }),
      ),
    ])
    .optional(),
});

const OpenAiRequest = z.looseObject({
  model: z.string(),
  input: z.union([z.string(), z.array(OpenAiInputItem)]),
  tools: z
    .array(
      z.looseObject({
        name: z.string().optional(),
        type: z.string().optional(),
      }),
    )
    .optional(),
});

type AnthropicMessage = z.infer<typeof AnthropicRequest>["messages"][number];

function contentText(content: z.infer<typeof AnthropicContent>): string {
  if (typeof content === "string") {
    return content;
  }
  return content.map((block) => block.text ?? "").join("\n");
}

function toolResultTexts(message: AnthropicMessage | undefined): string[] {
  if (message === undefined || typeof message.content === "string") {
    return [];
  }
  return message.content
    .filter((block) => block.type === "tool_result")
    .map((block) =>
      typeof block.content === "string"
        ? block.content
        : (block.content ?? []).map((part) => part.text ?? "").join("\n"),
    );
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    request.on("error", reject);
  });
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

export class MockLlm {
  readonly calls: MockCall[] = [];
  /** Requests that matched no script (the CLIs' own background requests, e.g. titles). */
  unmatched = 0;
  private readonly scripts: MockScript[] = [];
  private readonly started = new Set<MockScript>();
  private server: Server | undefined;
  private counter = 0;

  /** Adds a script; later scripts win over earlier ones with the same match. */
  script(script: MockScript): void {
    this.scripts.unshift(script);
  }

  callsOf(match: string): MockCall[] {
    return this.calls.filter((call) => call.match === match);
  }

  async start(): Promise<string> {
    const server = createServer((request, response) => {
      void this.handle(request, response).catch((error: unknown) => {
        sendJson(response, 500, {
          error: {
            type: "mock_error",
            message: error instanceof Error ? error.message : String(error),
          },
        });
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    this.server = server;
    const address = server.address();
    if (address === null || typeof address === "string") {
      throw new Error("The mock model server has no port.");
    }
    return `http://127.0.0.1:${String((address satisfies AddressInfo).port)}`;
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    if (server !== undefined) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    }
  }

  private find(firstUserText: string): MockScript | undefined {
    return this.scripts.find((script) => firstUserText.includes(script.match));
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const path = new URL(request.url ?? "/", "http://mock").pathname;
    const body = await readBody(request);
    if (request.method === "POST" && path.endsWith("/messages/count_tokens")) {
      sendJson(response, 200, { input_tokens: 100 });
      return;
    }
    if (request.method === "POST" && path.endsWith("/messages")) {
      this.anthropic(AnthropicRequest.parse(JSON.parse(body)), response);
      return;
    }
    if (request.method === "POST" && path.endsWith("/responses")) {
      this.openAi(OpenAiRequest.parse(JSON.parse(body)), response);
      return;
    }
    if (request.method === "GET" && path.endsWith("/models")) {
      sendJson(response, 200, { object: "list", data: [], models: [] });
      return;
    }
    sendJson(response, 404, {
      error: { type: "not_found", message: `${request.method ?? ""} ${path}` },
    });
  }

  /** The step of a conversation and the step's turn; `undefined` if no script matches. */
  private next(
    api: MockCall["api"],
    model: string,
    firstUserText: string,
    answered: number,
    toolResults: string[],
    tools: string[],
    userText = "",
  ): MockStep | undefined {
    const script = this.find(firstUserText);
    if (
      script === undefined ||
      (script.once === true && answered === 0 && this.started.has(script))
    ) {
      this.unmatched += 1;
      return undefined;
    }
    if (answered === 0) {
      this.started.add(script);
    }
    this.calls.push({
      api,
      match: script.match,
      step: answered,
      model,
      toolResults,
      userText,
      tools,
    });
    return (
      script.steps[answered] ?? {
        kind: "text",
        text: script.finalText ?? "Done.",
      }
    );
  }

  // --- Anthropic Messages API ---------------------------------------------------------------------------------------

  private anthropic(
    input: z.infer<typeof AnthropicRequest>,
    response: ServerResponse,
  ): void {
    const first = input.messages.find((message) => message.role === "user");
    const answered = input.messages.filter(
      (message) => message.role === "assistant",
    ).length;
    const tools = (input.tools ?? []).flatMap((tool) =>
      tool.name === undefined ? [] : [tool.name],
    );
    // Requests without tools are the CLI's own side requests (titles, summaries): they never advance a script.
    const step =
      tools.length === 0 || first === undefined
        ? undefined
        : this.next(
            "anthropic",
            input.model,
            contentText(first.content),
            answered,
            toolResultTexts(input.messages.at(-1)),
            tools,
            contentText(input.messages.filter((message) => message.role === "user").at(-1)?.content ?? ""),
          );
    this.counter += 1;
    const id = `msg_mock_${String(this.counter)}`;
    const blocks: Record<string, unknown>[] =
      step === undefined || step.kind === "text"
        ? [{ type: "text", text: step?.text ?? "ok" }]
        : [
            {
              type: "tool_use",
              id: `toolu_mock_${String(this.counter)}`,
              name: step.kind === "bash" ? "Bash" : step.name,
              input:
                step.kind === "bash"
                  ? { command: step.command, description: "Run a command" }
                  : step.input,
            },
          ];
    const stopReason =
      blocks[0]?.["type"] === "tool_use" ? "tool_use" : "end_turn";
    const usage = {
      input_tokens: 100,
      output_tokens: 20,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    };
    if (input.stream !== true) {
      sendJson(response, 200, {
        id,
        type: "message",
        role: "assistant",
        model: input.model,
        content: blocks,
        stop_reason: stopReason,
        stop_sequence: null,
        usage,
      });
      return;
    }
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
    });
    const event = (type: string, data: Record<string, unknown>): void => {
      response.write(
        `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
      );
    };
    event("message_start", {
      message: {
        id,
        type: "message",
        role: "assistant",
        model: input.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { ...usage, output_tokens: 1 },
      },
    });
    blocks.forEach((block, index) => {
      if (block["type"] === "text") {
        event("content_block_start", {
          index,
          content_block: { type: "text", text: "" },
        });
        event("content_block_delta", {
          index,
          delta: { type: "text_delta", text: block["text"] },
        });
      } else {
        event("content_block_start", {
          index,
          content_block: {
            type: "tool_use",
            id: block["id"],
            name: block["name"],
            input: {},
          },
        });
        event("content_block_delta", {
          index,
          delta: {
            type: "input_json_delta",
            partial_json: JSON.stringify(block["input"]),
          },
        });
      }
      event("content_block_stop", { index });
    });
    event("message_delta", {
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { output_tokens: 20 },
    });
    event("message_stop", {});
    response.end();
  }

  // --- OpenAI Responses API (Codex) ---------------------------------------------------------------------------------

  private openAi(
    input: z.infer<typeof OpenAiRequest>,
    response: ServerResponse,
  ): void {
    const items =
      typeof input.input === "string"
        ? [{ role: "user", content: input.input }]
        : input.input;
    const userTexts = items
      .filter((item) => item.role === "user")
      .map((item) =>
        typeof item.content === "string"
          ? item.content
          : (item.content ?? []).map((part) => part.text ?? "").join("\n"),
      );
    // Codex sends its environment context as user messages too; the job prompt is the one a script matches.
    const firstUserText =
      userTexts.find((text) => this.find(text) !== undefined) ??
      userTexts[0] ??
      "";
    const answered = items.filter(
      (item) =>
        item.type === "function_call" ||
        item.type === "custom_tool_call" ||
        (item.role === "assistant" && item.type !== "reasoning"),
    ).length;
    const trailing: string[] = [];
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const item = items[index];
      if (
        item?.type !== "function_call_output" &&
        item?.type !== "custom_tool_call_output"
      ) {
        break;
      }
      trailing.unshift(
        typeof item.output === "string"
          ? item.output
          : (item.output ?? []).map((part) => part.text ?? "").join("\n"),
      );
    }
    const tools = (input.tools ?? []).flatMap((tool) =>
      tool.name === undefined ? [] : [tool.name],
    );
    const step =
      tools.length === 0
        ? undefined
        : this.next(
            "openai",
            input.model,
            firstUserText,
            answered,
            trailing,
            tools,
          );
    this.counter += 1;
    const id = `resp_mock_${String(this.counter)}`;
    const item = this.openAiItem(step, tools);
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
    });
    const event = (type: string, data: Record<string, unknown>): void => {
      response.write(
        `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`,
      );
    };
    event("response.created", {
      response: {
        id,
        object: "response",
        status: "in_progress",
        model: input.model,
        output: [],
      },
    });
    event("response.output_item.added", { output_index: 0, item });
    event("response.output_item.done", { output_index: 0, item });
    event("response.completed", {
      response: {
        id,
        object: "response",
        status: "completed",
        model: input.model,
        output: [item],
        usage: {
          input_tokens: 100,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 20,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 120,
        },
      },
    });
    response.end();
  }

  private openAiItem(
    step: MockStep | undefined,
    tools: readonly string[],
  ): Record<string, unknown> {
    this.counter += 1;
    const callId = `call_mock_${String(this.counter)}`;
    if (step === undefined || step.kind === "text") {
      return {
        type: "message",
        id: `msg_mock_${String(this.counter)}`,
        role: "assistant",
        status: "completed",
        content: [
          { type: "output_text", text: step?.text ?? "ok", annotations: [] },
        ],
      };
    }
    if (step.kind === "bash") {
      // Codex offers its shell as `exec_command` (unified exec) or `shell`, depending on the version and model family.
      if (tools.includes("exec_command")) {
        return {
          type: "function_call",
          id: `fc_${callId}`,
          call_id: callId,
          name: "exec_command",
          arguments: JSON.stringify({ cmd: step.command }),
          status: "completed",
        };
      }
      if (tools.includes("shell_command")) {
        return {
          type: "function_call",
          id: `fc_${callId}`,
          call_id: callId,
          name: "shell_command",
          arguments: JSON.stringify({ command: step.command }),
          status: "completed",
        };
      }
      return {
        type: "function_call",
        id: `fc_${callId}`,
        call_id: callId,
        name: "shell",
        arguments: JSON.stringify({ command: ["bash", "-lc", step.command] }),
        status: "completed",
      };
    }
    return {
      type: "function_call",
      id: `fc_${callId}`,
      call_id: callId,
      name: step.name,
      arguments: JSON.stringify(step.input),
      status: "completed",
    };
  }
}
