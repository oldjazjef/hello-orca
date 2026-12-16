import { describe, expect, it } from "vitest";
import { activityOf, MAX_ACTIVITY_LENGTH, toolActivity } from "../src/jobs/job-activity.js";

describe("Activity of a job from the live output", () => {
  it("describes the usual tools briefly and in English", () => {
    expect(toolActivity('Read {"file_path":"/work/web/src/app/login.ts"}')).toBe("Reads login.ts");
    expect(toolActivity('Edit {"file_path":"C:\\\\repo\\\\README.md","old_string":"a"}')).toBe("Edits README.md");
    expect(toolActivity('Grep {"pattern":"loginForm","path":"src"}')).toBe("Searches \"loginForm\"");
    expect(toolActivity('Bash {"command":"pnpm test"}')).toBe("Runs: pnpm test");
    expect(toolActivity('Bash {"command":"pnpm test","description":"Runs the tests"}')).toBe("Runs the tests");
    expect(toolActivity("Glob")).toBe("Looks at the files");
    expect(toolActivity('mcp__orca__propose_plan {"summary":"x"}')).toBe("Writes the plan");
    expect(toolActivity('mcp__orca__request_job {"target":"graphics"}')).toBe("Assigns a task to @graphics");
    expect(toolActivity('mcp__browser__browser_navigate {"url":"http://localhost"}')).toBe("Checks in the browser");
    expect(toolActivity("SomethingNew")).toBe("Uses SomethingNew");
  });

  it("also reads fields from truncated JSON", () => {
    expect(toolActivity('Read {"file_path":"/work/a/very/long/path/to/file.ts", "offset": 1 …')).toBe("Reads file.ts");
    expect(toolActivity('Bash {"command":"echo \\"hello\\" && ls')).toBe('Runs: echo "hello" && ls');
  });

  it("takes the last meaningful chunk of a block", () => {
    expect(activityOf([{ kind: "tool", text: 'Read {"file_path":"a.ts"}' }, { kind: "text", text: "I see…" }])).toBe("Thinks and formulates");
    expect(activityOf([{ kind: "text", text: "x" }, { kind: "tool", text: 'Read {"file_path":"a.ts"}' }, { kind: "status", text: "Run ended." }])).toBe("Reads a.ts");
    expect(activityOf([{ kind: "status", text: "Session started." }])).toBe("Reads up");
    expect(activityOf([{ kind: "error", text: "broken" }])).toBeUndefined();
    const long = activityOf([{ kind: "tool", text: `Bash {"command":"${"x".repeat(300)}"}` }]);
    expect(long?.length).toBe(MAX_ACTIVITY_LENGTH);
    expect(long?.endsWith("…")).toBe(true);
  });
});
