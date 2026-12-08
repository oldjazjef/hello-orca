import { TestBed } from "@angular/core/testing";
import type { ChangeSet, JobRepository } from "@orca/protocol";
import { changeSetEntry } from "./job-labels";
import { ChangeSetView, showApprove, showRefresh, showResolveConflicts } from "./change-set";
import { hostElement } from "../test-dom";

const base: JobRepository = {
  alias: "hello",
  branch: "orca/job-7",
  pushed: true,
  commitCount: 1,
  pullRequestUrl: null,
  compareUrl: null,
  error: null,
  prNumber: null,
  prState: null,
  mergeable: null,
  mergeCommitSha: null,
  mergeError: null,
  mergeOrder: null,
};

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

const changeSetBase: ChangeSet = {
  id: "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b02",
  jobId: "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b03",
  status: "open",
  mergeMethod: "squash",
  approvedById: null,
  approvedByName: null,
  approvedAt: null,
  mergedAt: null,
  error: null,
  mergeableByOrca: true,
  canApprove: true,
  canResolveConflicts: false,
  autoMergeNote: null,
};
const prRepository: JobRepository = {
  ...base,
  pullRequestUrl: "https://github.com/o/r/pull/3",
  prNumber: 3,
  prState: "open",
  mergeable: true,
  mergeOrder: 0,
};

describe("Change-Set-Schaltflächen (FR-MERGE-03/05)", () => {
  it("zeigt Freigeben nur für Berechtigte, offene und mergebare Change Sets", () => {
    expect(showApprove(changeSetBase)).toBe(true);
    expect(showApprove({ ...changeSetBase, canApprove: false })).toBe(false);
    expect(showApprove({ ...changeSetBase, status: "conflict" })).toBe(false);
    expect(showApprove({ ...changeSetBase, mergeableByOrca: false })).toBe(false);
  });

  it("zeigt Status aktualisieren ausser während eines Merges und Konfliktlösung nur bei Konflikt", () => {
    expect(showRefresh(changeSetBase)).toBe(true);
    expect(showRefresh({ ...changeSetBase, status: "merging" })).toBe(false);
    expect(showRefresh({ ...changeSetBase, status: "approved" })).toBe(false);
    expect(showResolveConflicts({ ...changeSetBase, status: "conflict", canResolveConflicts: true })).toBe(true);
    expect(showResolveConflicts({ ...changeSetBase, status: "open", canResolveConflicts: true })).toBe(false);
    expect(showResolveConflicts({ ...changeSetBase, status: "conflict", canResolveConflicts: false })).toBe(false);
  });
});

describe("ChangeSetView (Zustände und Schaltflächen)", () => {
  function render(repositories: JobRepository[], changeSet: ChangeSet | null, busy = false) {
    const fixture = TestBed.createComponent(ChangeSetView);
    fixture.componentRef.setInput("repositories", repositories);
    fixture.componentRef.setInput("changeSet", changeSet);
    fixture.componentRef.setInput("busy", busy);
    fixture.detectChanges();
    return hostElement(fixture);
  }

  it("zeigt PR-Zustand, Merge-Reihenfolge und die Freigabe-Schaltfläche", () => {
    const element = render([prRepository], changeSetBase);
    expect(element.querySelector("[data-testid=pr-state]")?.textContent).toContain("offen");
    expect(element.querySelector("[data-testid=pr-state]")?.getAttribute("data-state")).toBe("open");
    expect(element.querySelector("[data-testid=merge-order]")?.textContent).toContain("Reihenfolge 1");
    expect(element.querySelector("[data-testid=approve-merge]")?.textContent).toContain("Freigeben und mergen");
    expect(element.querySelector("[data-testid=refresh-change-set]")).not.toBeNull();
    expect(element.querySelector("[data-testid=resolve-conflicts]")).toBeNull();
  });

  it("zeigt im Konflikt den Konfliktjob und keine Freigabe", () => {
    const element = render([{ ...prRepository, prState: "conflict", mergeable: false }], { ...changeSetBase, status: "conflict", canResolveConflicts: true });
    expect(element.querySelector("[data-testid=change-set-status]")?.textContent).toContain("Konflikt");
    expect(element.querySelector("[data-testid=approve-merge]")).toBeNull();
    expect(element.querySelector("[data-testid=resolve-conflicts]")).not.toBeNull();
  });

  it("zeigt bei fehlendem PR „manuell mergen“ mit Vergleichslink und keine Freigabe", () => {
    const compareOnly: JobRepository = { ...base, compareUrl: "https://github.com/o/r/compare/main...orca/job-7" };
    const element = render([compareOnly], { ...changeSetBase, mergeableByOrca: false });
    expect(element.querySelector("[data-testid=manual-merge]")?.textContent).toContain("manuell mergen");
    expect(element.querySelector("[data-testid=change-set-link]")?.textContent).toContain("Vergleich öffnen");
    expect(element.querySelector("[data-testid=change-set-manual]")).not.toBeNull();
    expect(element.querySelector("[data-testid=approve-merge]")).toBeNull();
  });

  it("blendet die Freigabe für Nicht-Berechtigte aus und sperrt Schaltflächen während einer Aktion", () => {
    const hidden = render([prRepository], { ...changeSetBase, canApprove: false });
    expect(hidden.querySelector("[data-testid=approve-merge]")).toBeNull();
    const busy = render([prRepository], changeSetBase, true);
    expect(busy.querySelector<HTMLButtonElement>("[data-testid=approve-merge]")?.disabled).toBe(true);
  });

  it("zeigt den Endstand mit Freigeber und Fehler, sobald gemergt oder abgebrochen wurde", () => {
    const element = render(
      [{ ...prRepository, prState: "merged", mergeable: null, mergeCommitSha: "a".repeat(40) }],
      { ...changeSetBase, status: "partially_merged", approvedByName: "Ada", error: "Merge von «hello» fehlgeschlagen" },
    );
    expect(element.querySelector("[data-testid=change-set-status]")?.textContent).toContain("teilweise gemergt");
    expect(element.querySelector("[data-testid=change-set-approver]")?.textContent).toContain("Ada");
    expect(element.querySelector("[data-testid=change-set-final]")?.textContent).toContain("Merge von «hello» fehlgeschlagen");
    expect(element.querySelector("[data-testid=approve-merge]")).toBeNull();
  });
});
