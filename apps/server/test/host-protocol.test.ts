import {
  EnrollHostRequest,
  HelloEnvelope,
  HOST_PROTOCOL_VERSION,
  HostToServerMessage,
  parseWireMessage,
  RunnerPolicy,
  ServerToHostMessage,
  UpdateHostRequest,
} from "@orca/protocol";
import { describe, expect, it } from "vitest";

const hostId = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const runnerId = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";

const hello = {
  type: "hello",
  protocolVersion: HOST_PROTOCOL_VERSION,
  hostId,
  token: "geheim",
  version: "0.0.0",
  capabilities: [{ name: "claude", version: "2.1.0" }, { name: "gpu" }],
  resources: { cpus: 8, memoryMb: 16000 },
  runners: [{ runnerId, state: "running" }],
};

describe("Host-Protokoll (Host -> Server)", () => {
  it("akzeptiert hello, heartbeat und runnerStatus", () => {
    expect(HostToServerMessage.parse(hello).type).toBe("hello");
    expect(HostToServerMessage.parse({ type: "heartbeat" })).toEqual({ type: "heartbeat", runners: [] });
    expect(HostToServerMessage.parse({ type: "runnerStatus", runnerId, state: "failed", error: "kaputt" })).toMatchObject({ state: "failed" });
  });

  it("lehnt unbekannte Typen, fehlende und falsche Felder ab", () => {
    expect(HostToServerMessage.safeParse({ type: "unbekannt" }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ ...hello, hostId: "keine-uuid" }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ ...hello, capabilities: [{ name: "Gross Buchstaben" }] }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ ...hello, resources: { cpus: 0, memoryMb: 1 } }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ type: "runnerStatus", runnerId, state: "kaputt" }).success).toBe(false);
  });

  it("liest die Protokollversion auch aus einem hello mit anderem Aufbau", () => {
    expect(HelloEnvelope.parse({ type: "hello", protocolVersion: 99, irgendwas: true }).protocolVersion).toBe(99);
  });
});

describe("Host-Protokoll (Server -> Host)", () => {
  it("akzeptiert welcome, reject, startRunner und stopRunner", () => {
    const repositories = [{ alias: "game-client", url: "https://github.com/octocat/Hello-World.git", defaultBranch: "master" }];
    expect(ServerToHostMessage.parse({ type: "welcome", protocolVersion: 1, heartbeatIntervalMs: 15000, settings: { maxRunners: 2, paused: false } }).type).toBe("welcome");
    expect(ServerToHostMessage.parse({ type: "reject", code: "incompatible_version", reason: "zu alt", serverProtocolVersion: 2 }).type).toBe("reject");
    expect(ServerToHostMessage.parse({ type: "startRunner", runnerId, projectId: hostId, repositories }).type).toBe("startRunner");
    expect(ServerToHostMessage.parse({ type: "stopRunner", runnerId }).type).toBe("stopRunner");
    expect(ServerToHostMessage.safeParse({ type: "startRunner", runnerId, projectId: hostId, repositories: [{ ...repositories[0], alias: "../x" }] }).success).toBe(false);
  });
});

describe("parseWireMessage", () => {
  it("liefert undefined bei ungültigem JSON und bei Schemaverstössen", () => {
    expect(parseWireMessage(HostToServerMessage, "{kaputt")).toBeUndefined();
    expect(parseWireMessage(HostToServerMessage, JSON.stringify({ type: "nope" }))).toBeUndefined();
    expect(parseWireMessage(HostToServerMessage, JSON.stringify({ type: "heartbeat" }))?.type).toBe("heartbeat");
  });
});

describe("REST-Schemas für Hosts", () => {
  it("prüft Enrollment- und Update-Bodies", () => {
    expect(EnrollHostRequest.parse({ registrationToken: "abc", name: "  Laptop " }).name).toBe("Laptop");
    expect(EnrollHostRequest.safeParse({ registrationToken: "abc", name: "" }).success).toBe(false);
    expect(UpdateHostRequest.safeParse({}).success).toBe(false);
    expect(UpdateHostRequest.safeParse({ maxRunners: 0 }).success).toBe(false);
    expect(UpdateHostRequest.parse({ paused: true })).toEqual({ paused: true });
    expect(RunnerPolicy.options).toEqual(["own_only", "approval", "everyone"]);
  });
});
