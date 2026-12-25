import { filesViewOf, resolveLocation, visibleSections } from "./project-location";

describe("resolveLocation (tab and section from the URL)", () => {
  it("shows the chat without a tab or with an unknown one", () => {
    expect(resolveLocation(null, null, true).tab).toBe("chat");
    expect(resolveLocation("does-not-exist", null, true).tab).toBe("chat");
    expect(resolveLocation("chat", null, true).tab).toBe("chat");
  });

  it("knows the Jobs tab", () => {
    expect(resolveLocation("jobs", null, true).tab).toBe("jobs");
  });

  it("maps old tabs to settings with the matching section", () => {
    expect(resolveLocation("teams", null, true)).toEqual({ tab: "settings", section: "teams" });
    expect(resolveLocation("runner", null, true)).toEqual({ tab: "settings", section: "runner" });
    expect(resolveLocation("repositories", null, true)).toEqual({ tab: "settings", section: "repositories" });
  });

  it("leads the old \"settings\" to merge without a section and to the section with one", () => {
    expect(resolveLocation("settings", null, true)).toEqual({ tab: "settings", section: "merge" });
    expect(resolveLocation("settings", "coordinator", true)).toEqual({ tab: "settings", section: "coordinator" });
    expect(resolveLocation("settings", "runner", true)).toEqual({ tab: "settings", section: "runner" });
  });

  it("falls back to teams for an unknown section", () => {
    expect(resolveLocation("settings", "does-not-exist", true).section).toBe("teams");
  });

  it("opens the knowledge tab", () => {
    expect(resolveLocation("knowledge", null, false)).toEqual({ tab: "knowledge", section: "teams" });
  });

  it("keeps members out of merge, coordinator and delete", () => {
    expect(resolveLocation("settings", null, false)).toEqual({ tab: "settings", section: "teams" });
    expect(resolveLocation("settings", "coordinator", false).section).toBe("teams");
    expect(resolveLocation("settings", "delete", false).section).toBe("teams");
    expect(resolveLocation("settings", "delete", true).section).toBe("delete");
    expect(visibleSections(false).map((section) => section.id)).toEqual(["teams", "repositories", "runner", "schedules", "knowledge"]);
    expect(visibleSections(true).length).toBe(12);
  });
});

describe("filesViewOf (view of the files tab from the URL)", () => {
  it("shows the references only for ?view=references, otherwise the file list", () => {
    expect(filesViewOf("references")).toBe("references");
    expect(filesViewOf(null)).toBe("list");
    expect(filesViewOf("unknown")).toBe("list");
  });
});
