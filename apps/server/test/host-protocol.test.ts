import {
  AssignJobMessage,
  EnrollHostRequest,
  HelloEnvelope,
  HOST_PROTOCOL_VERSION,
  HostToServerMessage,
  JOB_OUTPUT_MAX_BYTES,
  jobCommitTrailer,
  JobOutputMessage,
  JobResultMessage,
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
    expect(ServerToHostMessage.parse({ type: "startRunner", runnerId, projectId: hostId, repositories, network: { mode: "open" } }).type).toBe("startRunner");
    expect(ServerToHostMessage.parse({ type: "startRunner", runnerId, projectId: hostId, repositories, network: { mode: "allowlist", allow: ["api.example.com"] } }).type).toBe("startRunner");
    // Ohne Netzwerkrichtlinie (älterer Server) oder mit ungültigem Host nimmt der Host den Start nicht an.
    expect(ServerToHostMessage.safeParse({ type: "startRunner", runnerId, projectId: hostId, repositories }).success).toBe(false);
    expect(ServerToHostMessage.safeParse({ type: "startRunner", runnerId, projectId: hostId, repositories, network: { mode: "allowlist", allow: ["10.0.0.1"] } }).success).toBe(false);
    expect(ServerToHostMessage.parse({ type: "stopRunner", runnerId }).type).toBe("stopRunner");
    expect(ServerToHostMessage.safeParse({ type: "startRunner", runnerId, projectId: hostId, repositories: [{ ...repositories[0], alias: "../x" }], network: { mode: "open" } }).success).toBe(false);
  });
});

const jobId = "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d";

describe("Job-Nachrichten (Protokoll Version 3)", () => {
  it("nimmt jobOutput mit Chunks und seq an und lehnt seq 0 und unbekannte Chunk-Arten ab", () => {
    const output = { type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "text", text: "Hallo" }, { kind: "tool", text: "Read {}" }] };
    expect(HostToServerMessage.parse(output).type).toBe("jobOutput");
    expect(HostToServerMessage.safeParse({ ...output, seq: 0 }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ ...output, chunks: [{ kind: "shell", text: "x" }] }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ ...output, chunks: [] }).success).toBe(false);
  });

  it("begrenzt jobOutput auf 16 KB UTF-8 insgesamt (nicht nur Zeichen)", () => {
    const fits = "a".repeat(JOB_OUTPUT_MAX_BYTES);
    expect(JobOutputMessage.safeParse({ type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "text", text: fits }] }).success).toBe(true);
    const tooMany = "ä".repeat(JOB_OUTPUT_MAX_BYTES / 2 + 1);
    expect(JobOutputMessage.safeParse({ type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "text", text: tooMany }] }).success).toBe(false);
    expect(
      JobOutputMessage.safeParse({
        type: "jobOutput",
        jobId,
        seq: 2,
        chunks: [
          { kind: "text", text: "a".repeat(10_000) },
          { kind: "text", text: "b".repeat(10_000) },
        ],
      }).success,
    ).toBe(false);
  });

  it("nimmt jobResult mit Repositories, PR- und Vergleichslinks an", () => {
    const result = {
      type: "jobResult",
      jobId,
      status: "succeeded",
      summary: "Fertig.",
      repositories: [
        { alias: "app", branch: "orca/job-142", pushed: true, commitCount: 2, pullRequestUrl: "https://github.com/o/app/pull/7" },
        { alias: "api", branch: "orca/job-142", pushed: true, commitCount: 1, compareUrl: "https://gitlab.com/o/api/-/merge_requests/new" },
        { alias: "web", branch: "orca/job-142", pushed: false, commitCount: 0, error: "Push fehlgeschlagen" },
      ],
    };
    expect(HostToServerMessage.parse(result).type).toBe("jobResult");
    expect(JobResultMessage.parse(result).repositories).toHaveLength(3);
    expect(HostToServerMessage.safeParse({ ...result, status: "running" }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ ...result, repositories: [{ alias: "app", branch: "b", pushed: true, commitCount: -1 }] }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ ...result, repositories: [{ alias: "app", branch: "b", pushed: true, commitCount: 0, compareUrl: "kein link" }] }).success).toBe(false);
  });

  it("hält jobStatus für running und waiting_for_input bereit und lässt jobResult dafür nicht zu", () => {
    expect(HostToServerMessage.parse({ type: "jobStatus", jobId, status: "waiting_for_input" }).type).toBe("jobStatus");
    expect(HostToServerMessage.safeParse({ type: "jobResult", jobId, status: "running", repositories: [] }).success).toBe(false);
  });

  it("verlangt in assignJob Limits und den Commit-Trailer", () => {
    const assign = {
      type: "assignJob",
      jobId,
      jobNumber: 142,
      projectId: "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01",
      runnerId: "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c",
      branch: "orca/job-142",
      repositories: [],
      prompt: { team: "", agent: "", instruction: "Auftrag" },
      limits: { timeoutMs: 60_000, maxTurns: 5 },
      capability: "claude",
      permissions: { mode: "edit", allowedCommands: [] },
      commitTrailer: jobCommitTrailer(142),
    };
    expect(AssignJobMessage.parse(assign).commitTrailer).toBe("Orca-Job: #142");
    expect(AssignJobMessage.safeParse({ ...assign, limits: { timeoutMs: 1000, maxTurns: 5 } }).success).toBe(false);
    expect(AssignJobMessage.safeParse({ ...assign, commitTrailer: undefined }).success).toBe(false);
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
