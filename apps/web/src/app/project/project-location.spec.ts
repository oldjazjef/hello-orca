import { resolveLocation, visibleSections } from "./project-location";

describe("resolveLocation (Reiter und Abschnitt aus der URL)", () => {
  it("zeigt ohne oder mit unbekanntem Reiter den Chat", () => {
    expect(resolveLocation(null, null, true).tab).toBe("chat");
    expect(resolveLocation("gibt-es-nicht", null, true).tab).toBe("chat");
    expect(resolveLocation("chat", null, true).tab).toBe("chat");
  });

  it("kennt den Reiter Jobs", () => {
    expect(resolveLocation("jobs", null, true).tab).toBe("jobs");
  });

  it("bildet alte Reiter auf Einstellungen mit dem passenden Abschnitt ab", () => {
    expect(resolveLocation("teams", null, true)).toEqual({ tab: "settings", section: "teams" });
    expect(resolveLocation("runner", null, true)).toEqual({ tab: "settings", section: "runner" });
    expect(resolveLocation("repositories", null, true)).toEqual({ tab: "settings", section: "repositories" });
  });

  it("führt das alte «settings» ohne Abschnitt zu Merge, mit Abschnitt dorthin", () => {
    expect(resolveLocation("settings", null, true)).toEqual({ tab: "settings", section: "merge" });
    expect(resolveLocation("settings", "coordinator", true)).toEqual({ tab: "settings", section: "coordinator" });
    expect(resolveLocation("settings", "runner", true)).toEqual({ tab: "settings", section: "runner" });
  });

  it("fällt bei unbekanntem Abschnitt auf Teams zurück", () => {
    expect(resolveLocation("settings", "gibt-es-nicht", true).section).toBe("teams");
  });

  it("lässt Mitglieder nicht in Merge, Koordinator und Löschen", () => {
    expect(resolveLocation("settings", null, false)).toEqual({ tab: "settings", section: "teams" });
    expect(resolveLocation("settings", "coordinator", false).section).toBe("teams");
    expect(resolveLocation("settings", "delete", false).section).toBe("teams");
    expect(resolveLocation("settings", "delete", true).section).toBe("delete");
    expect(visibleSections(false).map((section) => section.id)).toEqual(["teams", "repositories", "runner"]);
    expect(visibleSections(true).length).toBe(7);
  });
});
