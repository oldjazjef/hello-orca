import { TestBed } from "@angular/core/testing";
import type { JobRepository } from "@orca/protocol";
import { changeSetEntry } from "./job-labels";
import { ChangeSetView } from "./change-set";
import { hostElement } from "../test-dom";

const base: JobRepository = { alias: "hello", branch: "orca/job-7", pushed: true, commitCount: 1, pullRequestUrl: null, compareUrl: null, error: null };

describe("changeSetEntry (FR-MERGE-01/02)", () => {
  it("nennt PR, Vergleich, keine Änderungen und nicht gepushte Commits", () => {
    expect(changeSetEntry({ ...base, pullRequestUrl: "https://github.com/o/r/pull/1", commitCount: 3 })).toEqual({
      note: "3 Commits",
      link: { label: "Pull Request öffnen", url: "https://github.com/o/r/pull/1" },
      error: undefined,
    });
    expect(changeSetEntry({ ...base, compareUrl: "https://github.com/o/r/compare/a...b" }).link?.label).toBe("Vergleich öffnen");
    expect(changeSetEntry({ ...base, commitCount: 0, pushed: false })).toEqual({ note: "keine Änderungen", link: undefined, error: undefined });
    expect(changeSetEntry({ ...base, pushed: false, commitCount: 1 }).note).toBe("1 Commit, nicht gepusht");
    expect(changeSetEntry({ ...base, commitCount: 0, error: "Worktree fehlt" })).toEqual({ note: "", link: undefined, error: "Worktree fehlt" });
  });
});

describe("ChangeSetView", () => {
  it("zeigt je Repository Branch, Link und Fehler; ohne Einträge einen Hinweis", () => {
    const fixture = TestBed.createComponent(ChangeSetView);
    fixture.componentRef.setInput("repositories", []);
    fixture.detectChanges();
    expect(hostElement(fixture).querySelector("[data-testid=change-set-empty]")?.textContent).toContain("Noch keine Ergebnisse.");

    fixture.componentRef.setInput("repositories", [{ ...base, pullRequestUrl: "https://github.com/o/r/pull/2" }, { ...base, alias: "docs", commitCount: 0, pushed: false }]);
    fixture.detectChanges();
    const items = hostElement(fixture).querySelectorAll("[data-testid=change-set-item]");
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain("orca/job-7");
    expect(hostElement(fixture).querySelector("[data-testid=change-set-link]")?.getAttribute("href")).toBe("https://github.com/o/r/pull/2");
    expect(items[1]?.textContent).toContain("keine Änderungen");
  });
});
