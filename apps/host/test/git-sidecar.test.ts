import { describe, expect, it } from "vitest";
import { sidecarRunArgs, type SidecarRunSpec } from "../src/git-sidecar.js";
import { RUNNER_A } from "./fakes.js";

const BASE: SidecarRunSpec = {
  name: "orca-git-1",
  image: "orca-runner",
  user: "1000:1000",
  securityOpts: ["seccomp=unconfined"],
  mounts: [
    { hostPath: "/home/ada/.ssh", containerPath: "/orca/host-login/ssh", readOnly: true },
    { hostPath: "/home/ada/.git-credentials", containerPath: "/orca/host-login/git-credentials", readOnly: true },
  ],
  runnerId: RUNNER_A,
  stdinGhHosts: false,
  argv: ["push", "142", "app", "https://github.com/o/app.git", "orca/job-142"],
};

describe("Git-Sidecar: docker run", () => {
  it("starts short-lived with the orca-git script as entrypoint and the runner's image", () => {
    const args = sidecarRunArgs(BASE);
    expect(args.slice(0, 3)).toEqual(["run", "--rm", "--init"]);
    expect(args[args.indexOf("--entrypoint") + 1]).toBe("/usr/local/bin/orca-git");
    // The image comes before the script's arguments.
    expect(args.slice(-6)).toEqual(["orca-runner", "push", "142", "app", "https://github.com/o/app.git", "orca/job-142"]);
  });

  it("shares neither the PID namespace nor a container with the agent and has no additional privileges", () => {
    const text = sidecarRunArgs(BASE).join(" ");
    expect(text).not.toContain("--pid");
    expect(text).not.toContain("--volumes-from");
    expect(text).not.toContain("--network container");
    expect(text).toContain("--security-opt no-new-privileges");
    expect(text).toContain("--security-opt seccomp=unconfined");
    expect(text).toContain("--cap-drop ALL");
    expect(text).toContain("--user 1000:1000");
  });

  it("mounts the mirror writable and clones and worktrees read-only", () => {
    const args = sidecarRunArgs(BASE);
    expect(args).toContain(`orca-mirror-${RUNNER_A}:/orca/mirror`);
    expect(args).toContain(`orca-project-${RUNNER_A}:/project:ro`);
    expect(args).toContain(`orca-work-${RUNNER_A}:/work:ro`);
    expect(args).toContain("/home/ada/.ssh:/orca/host-login/ssh:ro");
    expect(args).toContain("/home/ada/.git-credentials:/orca/host-login/git-credentials:ro");
  });

  it("attaches no runner volumes for gh", () => {
    const args = sidecarRunArgs({ ...BASE, runnerId: undefined, argv: ["gh", "auth", "status"] });
    expect(args.some((arg) => arg.startsWith("orca-mirror-") || arg.startsWith("orca-project-") || arg.startsWith("orca-work-"))).toBe(false);
  });

  it("passes the hello-orca GitHub login via standard input and not as an argument or environment", () => {
    const args = sidecarRunArgs({ ...BASE, stdinGhHosts: true });
    expect(args).toContain("--interactive");
    expect(args).toContain("ORCA_GH_HOSTS_STDIN=1");
    expect(sidecarRunArgs(BASE)).not.toContain("--interactive");
  });

  it("runs without a uid on Windows (no --user)", () => {
    expect(sidecarRunArgs({ ...BASE, user: undefined })).not.toContain("--user");
  });
});
