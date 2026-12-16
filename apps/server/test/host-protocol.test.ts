import {
  AssignJobMessage,
  EnrollHostRequest,
  HelloEnvelope,
  HOST_PROTOCOL_VERSION,
  hostSetupCommands,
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
  token: "secret",
  version: "0.0.0",
  capabilities: [{ name: "claude", version: "2.1.0" }, { name: "gpu" }],
  resources: { cpus: 8, memoryMb: 16000 },
  runners: [{ runnerId, state: "running" }],
};

describe("Host protocol (host -> server)", () => {
  it("accepts hello, heartbeat and runnerStatus", () => {
    expect(HostToServerMessage.parse(hello).type).toBe("hello");
    expect(HostToServerMessage.parse({ type: "heartbeat" })).toEqual({ type: "heartbeat", runners: [] });
    expect(HostToServerMessage.parse({ type: "runnerStatus", runnerId, state: "failed", error: "broken" })).toMatchObject({ state: "failed" });
  });

  it("rejects unknown types, missing and wrong fields", () => {
    expect(HostToServerMessage.safeParse({ type: "unknown" }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ ...hello, hostId: "not-a-uuid" }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ ...hello, capabilities: [{ name: "Capital Letters" }] }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ ...hello, resources: { cpus: 0, memoryMb: 1 } }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ type: "runnerStatus", runnerId, state: "bogus" }).success).toBe(false);
  });

  it("reads the protocol version even from a hello with a different structure", () => {
    expect(HelloEnvelope.parse({ type: "hello", protocolVersion: 99, anything: true }).protocolVersion).toBe(99);
  });
});

describe("Host protocol (server -> host)", () => {
  it("accepts welcome, reject, startRunner and stopRunner", () => {
    const repositories = [{ alias: "game-client", url: "https://github.com/octocat/Hello-World.git", defaultBranch: "master" }];
    expect(ServerToHostMessage.parse({ type: "welcome", protocolVersion: 1, heartbeatIntervalMs: 15000, settings: { maxRunners: 2, paused: false } }).type).toBe("welcome");
    expect(ServerToHostMessage.parse({ type: "reject", code: "incompatible_version", reason: "zu alt", serverProtocolVersion: 2 }).type).toBe("reject");
    expect(ServerToHostMessage.parse({ type: "startRunner", runnerId, projectId: hostId, repositories, network: { mode: "open" } }).type).toBe("startRunner");
    expect(ServerToHostMessage.parse({ type: "startRunner", runnerId, projectId: hostId, repositories, network: { mode: "allowlist", allow: ["api.example.com"] } }).type).toBe("startRunner");
    // Without a network policy (older server) or with an invalid host the host does not accept the start.
    expect(ServerToHostMessage.safeParse({ type: "startRunner", runnerId, projectId: hostId, repositories }).success).toBe(false);
    expect(ServerToHostMessage.safeParse({ type: "startRunner", runnerId, projectId: hostId, repositories, network: { mode: "allowlist", allow: ["10.0.0.1"] } }).success).toBe(false);
    expect(ServerToHostMessage.parse({ type: "stopRunner", runnerId }).type).toBe("stopRunner");
    expect(ServerToHostMessage.safeParse({ type: "startRunner", runnerId, projectId: hostId, repositories: [{ ...repositories[0], alias: "../x" }], network: { mode: "open" } }).success).toBe(false);
  });
});

const jobId = "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d";

describe("Job messages (protocol version 3)", () => {
  it("accepts jobOutput with chunks and seq and rejects seq 0 and unknown chunk kinds", () => {
    const output = { type: "jobOutput", jobId, seq: 1, chunks: [{ kind: "text", text: "Hello" }, { kind: "tool", text: "Read {}" }] };
    expect(HostToServerMessage.parse(output).type).toBe("jobOutput");
    expect(HostToServerMessage.safeParse({ ...output, seq: 0 }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ ...output, chunks: [{ kind: "shell", text: "x" }] }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ ...output, chunks: [] }).success).toBe(false);
  });

  it("limits jobOutput to 16 KB UTF-8 in total (not just characters)", () => {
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

  it("accepts jobResult with repositories, PR and compare links", () => {
    const result = {
      type: "jobResult",
      jobId,
      status: "succeeded",
      summary: "Done.",
      repositories: [
        { alias: "app", branch: "orca/job-142", pushed: true, commitCount: 2, pullRequestUrl: "https://github.com/o/app/pull/7" },
        { alias: "api", branch: "orca/job-142", pushed: true, commitCount: 1, compareUrl: "https://gitlab.com/o/api/-/merge_requests/new" },
        { alias: "web", branch: "orca/job-142", pushed: false, commitCount: 0, error: "Push failed" },
      ],
    };
    expect(HostToServerMessage.parse(result).type).toBe("jobResult");
    expect(JobResultMessage.parse(result).repositories).toHaveLength(3);
    expect(HostToServerMessage.safeParse({ ...result, status: "running" }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ ...result, repositories: [{ alias: "app", branch: "b", pushed: true, commitCount: -1 }] }).success).toBe(false);
    expect(HostToServerMessage.safeParse({ ...result, repositories: [{ alias: "app", branch: "b", pushed: true, commitCount: 0, compareUrl: "no link" }] }).success).toBe(false);
  });

  it("keeps jobStatus ready for running and waiting_for_input and does not allow jobResult for them", () => {
    expect(HostToServerMessage.parse({ type: "jobStatus", jobId, status: "waiting_for_input" }).type).toBe("jobStatus");
    expect(HostToServerMessage.safeParse({ type: "jobResult", jobId, status: "running", repositories: [] }).success).toBe(false);
  });

  it("requires limits and the commit trailer in assignJob", () => {
    const assign = {
      type: "assignJob",
      jobId,
      jobNumber: 142,
      projectId: "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01",
      runnerId: "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c",
      branch: "orca/job-142",
      repositories: [],
      prompt: { team: "", agent: "", instruction: "Task" },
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
  it("returns undefined on invalid JSON and on schema violations", () => {
    expect(parseWireMessage(HostToServerMessage, "{broken")).toBeUndefined();
    expect(parseWireMessage(HostToServerMessage, JSON.stringify({ type: "nope" }))).toBeUndefined();
    expect(parseWireMessage(HostToServerMessage, JSON.stringify({ type: "heartbeat" }))?.type).toBe("heartbeat");
  });
});

describe("REST schemas for hosts", () => {
  it("checks enrollment and update bodies", () => {
    expect(EnrollHostRequest.parse({ registrationToken: "abc", name: "  Laptop " }).name).toBe("Laptop");
    expect(EnrollHostRequest.safeParse({ registrationToken: "abc", name: "" }).success).toBe(false);
    expect(UpdateHostRequest.safeParse({}).success).toBe(false);
    expect(UpdateHostRequest.safeParse({ maxRunners: 0 }).success).toBe(false);
    expect(UpdateHostRequest.parse({ paused: true })).toEqual({ paused: true });
    expect(RunnerPolicy.options).toEqual(["own_only", "approval", "everyone"]);
  });
});

describe("hostSetupCommands", () => {
  it("pins script and images to a release version", () => {
    const commands = hostSetupCommands("https://orca.example.com/hosts/join/abc", "1.2.3");
    expect(commands.unix).toBe(
      "curl -fsSL https://raw.githubusercontent.com/oldjazjef/hello-orca/v1.2.3/docker/orca-host.sh | bash -s -- setup 'https://orca.example.com/hosts/join/abc' --version 1.2.3",
    );
    expect(commands.windows).toBe(
      "& ([scriptblock]::Create((irm https://raw.githubusercontent.com/oldjazjef/hello-orca/v1.2.3/docker/orca-host.ps1))) setup 'https://orca.example.com/hosts/join/abc' -Version 1.2.3",
    );
  });

  it("quotes the link for each shell", () => {
    const commands = hostSetupCommands("https://o'rca.example/hosts/join/x", "dev");
    expect(commands.unix).toContain("setup 'https://o'\\''rca.example/hosts/join/x' --version latest");
    expect(commands.windows).toContain("setup 'https://o''rca.example/hosts/join/x' -Version latest");
  });
});
