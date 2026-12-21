import { describe, expect, it } from "vitest";
import { AUTO_DETECTED_CLIS, collectCapabilities, detectCliVersion, withConnectors } from "../src/capabilities.js";
import { CommandNotFoundError, type CommandRunner } from "../src/exec.js";

/** A command that delivers a fixed output for `--version` per CLI; unknown CLIs are missing. */
function fakeRunner(outputs: Record<string, string>): CommandRunner {
  return (command) => {
    const stdout = outputs[command];
    if (stdout === undefined) {
      return Promise.reject(new CommandNotFoundError(command));
    }
    return Promise.resolve({ stdout, stderr: "", exitCode: 0 });
  };
}

describe("Automatically detected CLIs (FR-HOST-03)", () => {
  it("detects claude and codex via --version", () => {
    expect(AUTO_DETECTED_CLIS).toEqual(["claude", "codex"]);
  });

  it("reads the version from the output of codex --version", async () => {
    expect(await detectCliVersion("codex", fakeRunner({ codex: "codex-cli 0.174.0\n" }))).toBe("0.174.0");
    expect(await detectCliVersion("claude", fakeRunner({ claude: "2.1.337 (Claude Code)\n" }))).toBe("2.1.337");
  });

  it("does not report a missing CLI as a capability", async () => {
    const capabilities = await collectCapabilities([], fakeRunner({ claude: "2.1.337 (Claude Code)" }));
    expect(capabilities).toEqual([{ name: "claude", version: "2.1.337" }]);
  });

  it("combines codex and custom capabilities; custom ones win on the same name", async () => {
    const capabilities = await collectCapabilities(
      [{ name: "codex", version: "custom" }, { name: "gpu" }],
      fakeRunner({ codex: "codex-cli 0.174.0", claude: "2.1.337 (Claude Code)" }),
    );
    expect(capabilities).toEqual([
      { name: "claude", version: "2.1.337" },
      { name: "codex", version: "custom" },
      { name: "gpu" },
    ]);
  });
});

describe("withConnectors", () => {
  it("announces the connectors capability once", () => {
    expect(withConnectors([{ name: "claude", version: "1.0.0" }]).map((capability) => capability.name)).toEqual(["claude", "connectors"]);
    expect(withConnectors(withConnectors([])).filter((capability) => capability.name === "connectors")).toHaveLength(1);
  });
});
