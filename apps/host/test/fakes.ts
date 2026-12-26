import type { RunnerLimits, RunnerReport } from "@orca/protocol";
import type { ContainerInfo, ContainerSpec, DockerAdapter, DockerCheck } from "../src/docker.js";
import type { Logger } from "../src/runner-manager.js";

/** Docker fake in memory; tests control the container state directly via `containers`. */
export class FakeDocker implements DockerAdapter {
  readonly started: ContainerSpec[] = [];
  readonly removed: string[] = [];
  readonly removedVolumes: string[] = [];
  readonly limitUpdates: { name: string; limits: RunnerLimits }[] = [];
  readonly containers = new Map<string, ContainerInfo>();
  checkResult: DockerCheck = { ok: true, version: "99.0.0" };
  imagePresent = true;
  startError: string | undefined;
  /** Holds `start` until the promise is fulfilled (slow `docker run`). */
  startGate: Promise<void> | undefined;
  /** `inspect` fails with this message (Docker does not respond). */
  inspectError: string | undefined;
  logs = "";
  /** Egress proxies per runner ID (running), logged in the order of the calls. */
  readonly egress = new Map<string, { allow: readonly string[]; image: string }>();
  readonly egressRemoved: string[] = [];
  /** Additional leftovers (proxy or network) that `listEgressRunnerIds` reports. */
  readonly egressLeftovers = new Set<string>();
  /** Content of the proxy logs and the `since` values of the queries. */
  proxyLogs = "";
  readonly logQueries: { name: string; since: Date }[] = [];
  egressError: string | undefined;
  clock: Date | undefined = new Date("2026-01-01T00:00:00Z");

  check(): Promise<DockerCheck> {
    return Promise.resolve(this.checkResult);
  }

  imageExists(): Promise<boolean> {
    return Promise.resolve(this.imagePresent);
  }

  async start(spec: ContainerSpec): Promise<void> {
    await this.startGate;
    if (this.startError !== undefined) {
      throw new Error(this.startError);
    }
    this.started.push(spec);
    this.containers.set(spec.name, {
      name: spec.name,
      runnerId: spec.labels["orca.runner-id"] ?? "",
      status: "running",
      health: "starting",
      exitCode: 0,
      layout: spec.labels["orca.layout"],
      egress: spec.labels["orca.egress"],
      projectId: spec.labels["orca.project-id"],
      repositories: spec.labels["orca.repositories"],
    });
  }

  startEgress(spec: { runnerId: string; image: string; allow: readonly string[] }): Promise<void> {
    if (this.egressError !== undefined) {
      return Promise.reject(new Error(this.egressError));
    }
    this.egress.set(spec.runnerId, { allow: spec.allow, image: spec.image });
    this.containers.set(`orca-proxy-${spec.runnerId}`, { name: `orca-proxy-${spec.runnerId}`, runnerId: spec.runnerId, status: "running", health: "none", exitCode: 0, layout: undefined, egress: undefined });
    return Promise.resolve();
  }

  removeEgress(runnerId: string): Promise<void> {
    this.egressRemoved.push(runnerId);
    this.egress.delete(runnerId);
    this.egressLeftovers.delete(runnerId);
    this.containers.delete(`orca-proxy-${runnerId}`);
    return Promise.resolve();
  }

  listEgressRunnerIds(): Promise<readonly string[]> {
    return Promise.resolve([...new Set([...this.egress.keys(), ...this.egressLeftovers])]);
  }

  logsSince(name: string, since: Date): Promise<string> {
    this.logQueries.push({ name, since });
    return Promise.resolve(this.proxyLogs);
  }

  daemonTime(): Promise<Date | undefined> {
    return Promise.resolve(this.clock);
  }

  updateLimits(name: string, limits: RunnerLimits): Promise<void> {
    this.limitUpdates.push({ name, limits });
    return Promise.resolve();
  }

  inspect(name: string): Promise<ContainerInfo | undefined> {
    if (this.inspectError !== undefined) {
      return Promise.reject(new Error(this.inspectError));
    }
    return Promise.resolve(this.containers.get(name));
  }

  listManaged(): Promise<readonly ContainerInfo[]> {
    return Promise.resolve([...this.containers.values()].filter((container) => !container.name.startsWith("orca-proxy-")));
  }

  stopAndRemove(name: string): Promise<void> {
    this.removed.push(name);
    this.containers.delete(name);
    return Promise.resolve();
  }

  removeVolumes(names: readonly string[]): Promise<void> {
    this.removedVolumes.push(...names);
    return Promise.resolve();
  }

  logsTail(): Promise<string> {
    return Promise.resolve(this.logs);
  }

  setContainer(name: string, patch: Partial<ContainerInfo>): void {
    const current = this.containers.get(name);
    if (current === undefined) {
      throw new Error(`Container ${name} unknown`);
    }
    this.containers.set(name, { ...current, ...patch });
  }
}

export function silentLogger(): Logger & { readonly lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    info: (message) => lines.push(`info ${message}`),
    warn: (message) => lines.push(`warn ${message}`),
    error: (message) => lines.push(`error ${message}`),
  };
}

export function collectReports(): { readonly reports: RunnerReport[]; readonly onReport: (report: RunnerReport) => void } {
  const reports: RunnerReport[] = [];
  return {
    reports,
    onReport: (report) => {
      reports.push(report);
    },
  };
}

export const RUNNER_A = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
export const RUNNER_B = "6c1a8b1f-9a1f-4d64-9a7e-2e3f4a5b6c7d";
export const RUNNER_C = "7d2b9c2a-0b20-4e75-8b8f-3f4a5b6c7d8e";
export const PROJECT = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
