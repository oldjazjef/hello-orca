import type { ConnectorSettingField } from "@orca/protocol";
import { connectorIcon, isRunActive, limitsOf, missingRequired, needsHostFolder, secretsPayload, settingsDraft, settingsPayload, sourceStatus, usedPercent, webhookUrl } from "./knowledge-source-model";
import { confluenceInfo, obsidianInfo, runFixture, sourceFixture } from "./knowledge-connectors-test-helpers";

const FIELDS: readonly ConnectorSettingField[] = [
  { key: "name", label: "Name", kind: "text", secret: false, required: true },
  { key: "depth", label: "Depth", kind: "number", secret: false, required: false, default: 1 },
  { key: "follow", label: "Follow", kind: "boolean", secret: false, required: false },
  { key: "token", label: "Token", kind: "text", secret: true, required: true },
  { key: "note", label: "Note", kind: "textarea", secret: false, required: false },
];

describe("knowledge source model", () => {
  it("builds the draft from saved values and defaults and leaves secrets out", () => {
    expect(settingsDraft(FIELDS, { name: "Docs" })).toEqual({ name: "Docs", depth: "1", follow: false, note: "" });
  });

  it("sends numbers as numbers, drops empty optional fields and never sends secrets", () => {
    const payload = settingsPayload(FIELDS, { name: " Docs ", depth: "3", follow: true, note: "" });
    expect(payload).toEqual({ name: "Docs", depth: 3, follow: true });
  });

  it("sends entered secrets and removals only", () => {
    expect(secretsPayload({ a: "x", b: "" }, new Set(["c"]))).toEqual({ c: null, a: "x" });
  });

  it("reports required fields that are empty, counting saved secrets as set", () => {
    expect(missingRequired(FIELDS, { name: "", depth: "", follow: false, note: "" }, [], {}, new Set())).toEqual(["Name", "Token"]);
    expect(missingRequired(FIELDS, { name: "x", depth: "", follow: false, note: "" }, ["token"], {}, new Set())).toEqual([]);
    expect(missingRequired(FIELDS, { name: "x", depth: "", follow: false, note: "" }, ["token"], {}, new Set(["token"]))).toEqual(["Token"]);
    expect(missingRequired(FIELDS, { name: "x", depth: "", follow: false, note: "" }, [], { token: "abc" }, new Set())).toEqual([]);
  });

  it("needs a host when a folder is named", () => {
    const manifest = obsidianInfo().manifest;
    expect(needsHostFolder(manifest, { vaultPath: "/home/me/vault" })).toBe(true);
    expect(needsHostFolder(manifest, { vaultPath: "" })).toBe(false);
    expect(needsHostFolder(confluenceInfo().manifest, {})).toBe(false);
  });

  it("computes limits inside the ceilings", () => {
    const defaults = { maxDocumentsPerSync: 200, maxExtractionJobsPerDay: 3, maxCharsPerDay: 200_000 };
    const max = { maxDocumentsPerSync: 2000, maxExtractionJobsPerDay: 50, maxCharsPerDay: 5_000_000 };
    expect(limitsOf({ documents: "99999", jobs: "-4", chars: "abc" }, defaults, max)).toEqual({ maxDocumentsPerSync: 2000, maxExtractionJobsPerDay: 0, maxCharsPerDay: 200_000 });
  });

  it("computes the used share of a limit", () => {
    expect(usedPercent(2, 3)).toBe(67);
    expect(usedPercent(5, 3)).toBe(100);
    expect(usedPercent(5, 0)).toBe(0);
  });

  it("summarises the state of a source", () => {
    expect(sourceStatus(sourceFixture({ enabled: false })).label).toBe("Switched off");
    expect(sourceStatus(sourceFixture({ lastSync: null })).label).toBe("Never synced");
    expect(sourceStatus(sourceFixture({ lastSync: runFixture({ status: "failed" }) }))).toEqual({ variant: "danger", label: "Failed" });
    expect(isRunActive(runFixture({ status: "running" }))).toBe(true);
    expect(isRunActive(runFixture())).toBe(false);
  });

  it("names the icons and the webhook URL", () => {
    expect(connectorIcon("jira")).toBe("lucideSquareKanban");
    expect(connectorIcon("unknown")).toBe("lucideBlocks");
    expect(webhookUrl("https://orca.example/", "/api/knowledge/sources/1/webhook")).toBe("https://orca.example/api/knowledge/sources/1/webhook");
  });
});
