import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONNECTION_LOST, HOST_UNREACHABLE, AgentSocketClient } from "../src/socket-client.js";
import { FakeHost } from "./fake-host.js";

describe("AgentSocketClient", () => {
  let host: FakeHost;

  beforeEach(async () => {
    host = await FakeHost.start();
  });

  afterEach(async () => {
    await host.stop();
  });

  it("sends a tool call as a JSON line with requestId and returns the host's result", async () => {
    const client = new AgentSocketClient(host.socketPath);
    const pending = client.call({ tool: "post_message", input: { text: "Hello" } });
    const incoming = await host.nextRequest();
    expect(incoming.request.call).toEqual({ tool: "post_message", input: { text: "Hello" } });
    incoming.respond({ ok: true, result: { tool: "post_message", messageId: "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d" } });
    await expect(pending).resolves.toEqual({ ok: true, result: { tool: "post_message", messageId: "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d" } });
    client.close();
  });

  it("matches several concurrent calls via the requestId, even if the responses arrive in reverse order", async () => {
    const client = new AgentSocketClient(host.socketPath);
    const first = client.call({ tool: "ask_human", input: { question: "First?" } });
    const second = client.call({ tool: "post_message", input: { text: "Second" } });
    const one = await host.nextRequest();
    const two = await host.nextRequest();
    two.respond({ ok: false, error: "second response" });
    one.respond({ ok: false, error: "first response" });
    await expect(first).resolves.toEqual({ ok: false, error: "first response" });
    await expect(second).resolves.toEqual({ ok: false, error: "second response" });
    client.close();
  });

  it("passes the host's error message on unchanged", async () => {
    const client = new AgentSocketClient(host.socketPath);
    const pending = client.call({ tool: "read_messages", input: { scope: "main", limit: 5, mentionsMe: false } });
    (await host.nextRequest()).respond({ ok: false, error: "The job is no longer running (status: cancelled)." });
    await expect(pending).resolves.toEqual({ ok: false, error: "The job is no longer running (status: cancelled)." });
    client.close();
  });

  it("reports clearly when the socket does not exist, instead of throwing", async () => {
    const client = new AgentSocketClient(`${host.socketPath}.missing`);
    await expect(client.call({ tool: "post_message", input: { text: "x" } })).resolves.toEqual({ ok: false, error: HOST_UNREACHABLE });
  });

  it("answers open calls with the abort message if the connection drops while waiting", async () => {
    const client = new AgentSocketClient(host.socketPath);
    const pending = client.call({ tool: "ask_human", input: { question: "Are you there?" } });
    (await host.nextRequest()).drop();
    await expect(pending).resolves.toEqual({ ok: false, error: CONNECTION_LOST });
    client.close();
  });

  it("opens a new connection on the next call after an abort", async () => {
    const client = new AgentSocketClient(host.socketPath);
    const lost = client.call({ tool: "post_message", input: { text: "one" } });
    (await host.nextRequest()).drop();
    await expect(lost).resolves.toEqual({ ok: false, error: CONNECTION_LOST });

    const again = client.call({ tool: "post_message", input: { text: "two" } });
    const incoming = await host.nextRequest();
    incoming.respond({ ok: false, error: "arrived" });
    await expect(again).resolves.toEqual({ ok: false, error: "arrived" });
    client.close();
  });
});
