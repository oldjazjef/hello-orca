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

  it("schickt einen Werkzeugaufruf als JSON-Zeile mit requestId und liefert das Ergebnis des Hosts", async () => {
    const client = new AgentSocketClient(host.socketPath);
    const pending = client.call({ tool: "post_message", input: { text: "Hallo" } });
    const incoming = await host.nextRequest();
    expect(incoming.request.call).toEqual({ tool: "post_message", input: { text: "Hallo" } });
    incoming.respond({ ok: true, result: { tool: "post_message", messageId: "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d" } });
    await expect(pending).resolves.toEqual({ ok: true, result: { tool: "post_message", messageId: "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d" } });
    client.close();
  });

  it("ordnet mehrere gleichzeitige Aufrufe über die requestId zu, auch wenn die Antworten umgekehrt kommen", async () => {
    const client = new AgentSocketClient(host.socketPath);
    const first = client.call({ tool: "ask_human", input: { question: "Erste?" } });
    const second = client.call({ tool: "post_message", input: { text: "Zweite" } });
    const one = await host.nextRequest();
    const two = await host.nextRequest();
    two.respond({ ok: false, error: "zweite Antwort" });
    one.respond({ ok: false, error: "erste Antwort" });
    await expect(first).resolves.toEqual({ ok: false, error: "erste Antwort" });
    await expect(second).resolves.toEqual({ ok: false, error: "zweite Antwort" });
    client.close();
  });

  it("gibt die Fehlermeldung des Hosts unverändert weiter", async () => {
    const client = new AgentSocketClient(host.socketPath);
    const pending = client.call({ tool: "read_messages", input: { scope: "main", limit: 5, mentionsMe: false } });
    (await host.nextRequest()).respond({ ok: false, error: "Der Job läuft nicht mehr (Status: abgebrochen)." });
    await expect(pending).resolves.toEqual({ ok: false, error: "Der Job läuft nicht mehr (Status: abgebrochen)." });
    client.close();
  });

  it("meldet verständlich, wenn der Socket nicht existiert, statt zu werfen", async () => {
    const client = new AgentSocketClient(`${host.socketPath}.fehlt`);
    await expect(client.call({ tool: "post_message", input: { text: "x" } })).resolves.toEqual({ ok: false, error: HOST_UNREACHABLE });
  });

  it("beantwortet offene Aufrufe mit der Abbruchmeldung, wenn die Verbindung während des Wartens abbricht", async () => {
    const client = new AgentSocketClient(host.socketPath);
    const pending = client.call({ tool: "ask_human", input: { question: "Bist du da?" } });
    (await host.nextRequest()).drop();
    await expect(pending).resolves.toEqual({ ok: false, error: CONNECTION_LOST });
    client.close();
  });

  it("öffnet nach einem Abbruch beim nächsten Aufruf eine neue Verbindung", async () => {
    const client = new AgentSocketClient(host.socketPath);
    const lost = client.call({ tool: "post_message", input: { text: "eins" } });
    (await host.nextRequest()).drop();
    await expect(lost).resolves.toEqual({ ok: false, error: CONNECTION_LOST });

    const again = client.call({ tool: "post_message", input: { text: "zwei" } });
    const incoming = await host.nextRequest();
    incoming.respond({ ok: false, error: "angekommen" });
    await expect(again).resolves.toEqual({ ok: false, error: "angekommen" });
    client.close();
  });
});
