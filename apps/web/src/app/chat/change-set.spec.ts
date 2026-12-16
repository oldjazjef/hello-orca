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
  it("names PR, comparison, no changes and unpushed commits", () => {
    expect(changeSetEntry({ ...base, pullRequestUrl: "https://github.com/o/r/pull/1", commitCount: 3 })).toEqual({
      note: "3 commits",
      link: { label: "Open pull request", url: "https://github.com/o/r/pull/1" },
      error: undefined,
    });
    expect(changeSetEntry({ ...base, compareUrl: "https://github.com/o/r/compare/a...b" }).link?.label).toBe("Open comparison");
    expect(changeSetEntry({ ...base, commitCount: 0, pushed: false })).toEqual({ note: "no changes", link: undefined, error: undefined });
    expect(changeSetEntry({ ...base, pushed: false, commitCount: 1 }).note).toBe("1 commit, not pushed");
    expect(changeSetEntry({ ...base, commitCount: 0, error: "Worktree missing" })).toEqual({ note: "", link: undefined, error: "Worktree missing" });
  });
});

describe("ChangeSetView", () => {
  it("shows branch, link and error per repository; a hint without entries", () => {
    const fixture = TestBed.createComponent(ChangeSetView);
    fixture.componentRef.setInput("repositories", []);
    fixture.detectChanges();
    expect(hostElement(fixture).querySelector("[data-testid=change-set-empty]")?.textContent).toContain("No results yet.");

    fixture.componentRef.setInput("repositories", [{ ...base, pullRequestUrl: "https://github.com/o/r/pull/2" }, { ...base, alias: "docs", commitCount: 0, pushed: false }]);
    fixture.detectChanges();
    const items = hostElement(fixture).querySelectorAll("[data-testid=change-set-item]");
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toContain("orca/job-7");
    expect(hostElement(fixture).querySelector("[data-testid=change-set-link]")?.getAttribute("href")).toBe("https://github.com/o/r/pull/2");
    expect(items[1]?.textContent).toContain("no changes");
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

describe("Change set buttons (FR-MERGE-03/05)", () => {
  it("shows Approve only for authorised users and open, mergeable change sets", () => {
    expect(showApprove(changeSetBase)).toBe(true);
    expect(showApprove({ ...changeSetBase, canApprove: false })).toBe(false);
    expect(showApprove({ ...changeSetBase, status: "conflict" })).toBe(false);
    expect(showApprove({ ...changeSetBase, mergeableByOrca: false })).toBe(false);
  });

  it("shows Refresh status except during a merge, and conflict resolution only for a conflict", () => {
    expect(showRefresh(changeSetBase)).toBe(true);
    expect(showRefresh({ ...changeSetBase, status: "merging" })).toBe(false);
    expect(showRefresh({ ...changeSetBase, status: "approved" })).toBe(false);
    expect(showResolveConflicts({ ...changeSetBase, status: "conflict", canResolveConflicts: true })).toBe(true);
    expect(showResolveConflicts({ ...changeSetBase, status: "open", canResolveConflicts: true })).toBe(false);
    expect(showResolveConflicts({ ...changeSetBase, status: "conflict", canResolveConflicts: false })).toBe(false);
  });
});

describe("ChangeSetView (states and buttons)", () => {
  function render(repositories: JobRepository[], changeSet: ChangeSet | null, busy = false) {
    const fixture = TestBed.createComponent(ChangeSetView);
    fixture.componentRef.setInput("repositories", repositories);
    fixture.componentRef.setInput("changeSet", changeSet);
    fixture.componentRef.setInput("busy", busy);
    fixture.detectChanges();
    return hostElement(fixture);
  }

  it("shows PR state, merge order and the approve button", () => {
    const element = render([prRepository], changeSetBase);
    expect(element.querySelector("[data-testid=pr-state]")?.textContent).toContain("open");
    expect(element.querySelector("[data-testid=pr-state]")?.getAttribute("data-state")).toBe("open");
    expect(element.querySelector("[data-testid=merge-order]")?.textContent).toContain("Order 1");
    expect(element.querySelector("[data-testid=approve-merge]")?.textContent).toContain("Approve and merge");
    expect(element.querySelector("[data-testid=refresh-change-set]")).not.toBeNull();
    expect(element.querySelector("[data-testid=resolve-conflicts]")).toBeNull();
  });

  it("shows the conflict job and no approval on a conflict", () => {
    const element = render([{ ...prRepository, prState: "conflict", mergeable: false }], { ...changeSetBase, status: "conflict", canResolveConflicts: true });
    expect(element.querySelector("[data-testid=change-set-status]")?.textContent).toContain("conflict");
    expect(element.querySelector("[data-testid=approve-merge]")).toBeNull();
    expect(element.querySelector("[data-testid=resolve-conflicts]")).not.toBeNull();
  });

  it("shows \"merge manually\" with a comparison link and no approval when the PR is missing", () => {
    const compareOnly: JobRepository = { ...base, compareUrl: "https://github.com/o/r/compare/main...orca/job-7" };
    const element = render([compareOnly], { ...changeSetBase, mergeableByOrca: false });
    expect(element.querySelector("[data-testid=manual-merge]")?.textContent).toContain("merge manually");
    expect(element.querySelector("[data-testid=change-set-link]")?.textContent).toContain("Open comparison");
    expect(element.querySelector("[data-testid=change-set-manual]")).not.toBeNull();
    expect(element.querySelector("[data-testid=approve-merge]")).toBeNull();
  });

  it("hides approval for unauthorised users and disables buttons during an action", () => {
    const hidden = render([prRepository], { ...changeSetBase, canApprove: false });
    expect(hidden.querySelector("[data-testid=approve-merge]")).toBeNull();
    const busy = render([prRepository], changeSetBase, true);
    expect(busy.querySelector<HTMLButtonElement>("[data-testid=approve-merge]")?.disabled).toBe(true);
  });

  it("shows the final state with approver and error once merged or aborted", () => {
    const element = render(
      [{ ...prRepository, prState: "merged", mergeable: null, mergeCommitSha: "a".repeat(40) }],
      { ...changeSetBase, status: "partially_merged", approvedByName: "Ada", error: "Merge of \"hello\" failed" },
    );
    expect(element.querySelector("[data-testid=change-set-status]")?.textContent).toContain("partially merged");
    expect(element.querySelector("[data-testid=change-set-approver]")?.textContent).toContain("Ada");
    expect(element.querySelector("[data-testid=change-set-final]")?.textContent).toContain("Merge of \"hello\" failed");
    expect(element.querySelector("[data-testid=approve-merge]")).toBeNull();
  });
});
