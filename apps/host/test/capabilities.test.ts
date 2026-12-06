import { describe, expect, it } from "vitest";
import { AUTO_DETECTED_CLIS, collectCapabilities, detectCliVersion } from "../src/capabilities.js";
import { CommandNotFoundError, type CommandRunner } from "../src/exec.js";

/** Ein Befehl, der je CLI eine feste Ausgabe für `--version` liefert; unbekannte CLIs fehlen. */
function fakeRunner(outputs: Record<string, string>): CommandRunner {
  return (command) => {
    const stdout = outputs[command];
    if (stdout === undefined) {
      return Promise.reject(new CommandNotFoundError(command));
    }
    return Promise.resolve({ stdout, stderr: "", exitCode: 0 });
  };
}

describe("Automatisch erkannte CLIs (FR-HOST-03)", () => {
  it("erkennt claude und codex über --version", () => {
    expect(AUTO_DETECTED_CLIS).toEqual(["claude", "codex"]);
  });

  it("liest die Version aus der Ausgabe von codex --version", async () => {
    expect(await detectCliVersion("codex", fakeRunner({ codex: "codex-cli 0.174.0\n" }))).toBe("0.174.0");
    expect(await detectCliVersion("claude", fakeRunner({ claude: "2.1.337 (Claude Code)\n" }))).toBe("2.1.337");
  });

  it("meldet eine fehlende CLI nicht als Capability", async () => {
    const capabilities = await collectCapabilities([], fakeRunner({ claude: "2.1.337 (Claude Code)" }));
    expect(capabilities).toEqual([{ name: "claude", version: "2.1.337" }]);
  });

  it("nimmt codex und eigene Capabilities zusammen; eigene gewinnen bei gleichem Namen", async () => {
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
