import type { RunnerLimits, RunnerReport } from "@orca/protocol";
import type { ContainerInfo, ContainerSpec, DockerAdapter, DockerCheck } from "../src/docker.js";
import type { Logger } from "../src/runner-manager.js";

/** Docker-Fake im Arbeitsspeicher; Tests steuern den Containerzustand direkt über `containers`. */
export class FakeDocker implements DockerAdapter {
  readonly started: ContainerSpec[] = [];
  readonly removed: string[] = [];
  readonly removedVolumes: string[] = [];
  readonly limitUpdates: { name: string; limits: RunnerLimits }[] = [];
  readonly containers = new Map<string, ContainerInfo>();
  checkResult: DockerCheck = { ok: true, version: "99.0.0" };
  imagePresent = true;
  startError: string | undefined;
  /** Hält `start` an, bis das Versprechen erfüllt ist (langsames `docker run`). */
  startGate: Promise<void> | undefined;
  /** `inspect` schlägt mit dieser Meldung fehl (Docker antwortet nicht). */
  inspectError: string | undefined;
  logs = "";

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
    });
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
    return Promise.resolve([...this.containers.values()]);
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
      throw new Error(`Container ${name} unbekannt`);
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
