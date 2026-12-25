import { ImageViewerState } from "../ui/image-viewer";
import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, type TestRequest, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { provideRouter, Router } from "@angular/router";
import { RouterTestingHarness } from "@angular/router/testing";
import type { Job } from "@orca/protocol";
import { jobStatusDisplay } from "../chat/job-labels";
import { fakeStreamProviders } from "../realtime/stream-test-helpers";
import { WorkspaceState } from "../workspace/workspace-state";
import { ProjectPage } from "./project-page";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT_ID = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
const PROJECT_URL = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}`;
const PAGE_URL = `/w/${WORKSPACE_ID}/p/${PROJECT_ID}`;
const ROOT_ID = "9a8b7c6d-1111-4222-8333-444455556666";
const JOB_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const project = {
  id: PROJECT_ID,
  workspaceId: WORKSPACE_ID,
  name: "Game",
  description: "Browser game",
  createdAt: "2026-12-05T10:00:00.000Z",
  archivedAt: null, remoteWorkAllowed: true,
  repositories: [],
  plugins: ["scratchpad", "board"],
};
const job: Job = {
  id: JOB_ID,
  projectId: PROJECT_ID,
  number: 7,
  agentId: null,
  agentHandle: "coder",
  agentName: "Coder",
  teamId: null,
  teamName: "Development",
  model: null,
  effort: null,
  instruction: "@coder Build the start screen",
  repositoryAliases: ["game-client"],
  createdById: null,
  createdByName: "Ada",
  priority: 0,
  status: "running",
  runnerId: null,
  hostName: "Mini",
  runnerOwnerName: "Ada",
  queueReason: null,
  waitingForLogin: null,
  usageLimitUntil: null,
  error: null,
  threadRootMessageId: ROOT_ID,
  workJobId: null,
  workThreadId: ROOT_ID,
  branch: "orca/job-7",
  attempt: 1,
  retryOfJobId: null,
  requestedByJobId: null,
  coordinator: false,
  verify: null,
  chainHeld: false,
  activity: null,
  latestReply: null,
  changeSetStatus: null,
  pendingDecision: null,
  dependsOnJobIds: [],
  plannedByJobId: null,
  plan: null,
  schedule: null,
  reviewsJobId: null,
  closedAt: null,
  closeReason: null,
  flowArchivedAt: null,
  usage: null,
  createdAt: "2026-12-06T10:00:00.000Z",
  startedAt: "2026-12-06T10:01:00.000Z",
  finishedAt: null,
};
const rootMessage = {
  id: ROOT_ID,
  projectId: PROJECT_ID,
  threadId: null,
  kind: "human",
  authorUserId: null,
  authorName: "Ada",
  authorAgentId: null,
  body: "@coder Build the start screen",
  mentions: [],
  jobId: JOB_ID,
  planId: null,
  attachments: [],
  files: [],
  question: null,
  createdAt: "2026-12-06T10:00:00.000Z",
};

/** Notice in the main channel that the server writes when the change set is ready: a message of its own with the job ID. */
const readyNotice = {
  ...rootMessage,
  id: "9a8b7c6d-2222-4222-8333-444455556666",
  kind: "system",
  authorName: null,
  body: "@ada Change set #7 is ready for approval",
  createdAt: "2026-12-06T10:05:00.000Z",
};

/** An image the agent showed in the task's thread (`post_image`). */
const previewImage = {
  threadId: ROOT_ID,
  messageId: "9a8b7c6d-3333-4222-8333-444455556666",
  attachment: { id: "9a8b7c6d-4444-4222-8333-444455556666", mimeType: "image/png", fileName: "preview.png", sizeBytes: 10905 },
};

describe("ProjectPage (header, tabs, side panel)", () => {
  let http: HttpTestingController;
  let harness: RouterTestingHarness;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([{ path: "w/:workspaceId/p/:projectId", component: ProjectPage }]),
        ...fakeStreamProviders().providers,
      ],
    });
    http = TestBed.inject(HttpTestingController);
    harness = await RouterTestingHarness.create();
  });

  afterEach(() => {
    http.verify();
  });

  /** Answers all open requests like a server, with the project of this test. */
  async function settle(options: { readonly jobs?: readonly Job[] } = {}): Promise<void> {
    for (let round = 0; round < 6; round++) {
      await harness.fixture.whenStable();
      harness.detectChanges();
      const pending = http.match(() => true);
      if (pending.length === 0) {
        return;
      }
      for (const request of pending) {
        answer(request, options.jobs ?? []);
      }
    }
  }

  function answer(request: TestRequest, jobs: readonly Job[]): void {
    const url = request.request.urlWithParams;
    if (url === PROJECT_URL) {
      request.flush(project);
    } else if (url === `${PROJECT_URL}/messages`) {
      request.flush({ messages: jobs.length > 0 ? [rootMessage, readyNotice] : [], nextCursor: null });
    } else if (url.startsWith(`${PROJECT_URL}/messages?threadId=`)) {
      request.flush({ messages: [], nextCursor: null });
    } else if (url === `${PROJECT_URL}/jobs`) {
      request.flush({ jobs });
    } else if (url === `${PROJECT_URL}/jobs/${JOB_ID}`) {
      request.flush({ ...job, repositories: [], summaryLength: null, changeSet: null });
    } else if (url.includes("/output")) {
      request.flush({ entries: [], nextAfterSeq: null });
    } else if (url === `${PROJECT_URL}/thread-images`) {
      request.flush({ images: jobs.length > 0 ? [previewImage] : [] });
    } else if (url === `${PROJECT_URL}/mention-candidates` || url === `${PROJECT_URL}/context-mention-candidates?files=true`) {
      request.flush({ candidates: [] });
    } else if (url === `${PROJECT_URL}/files`) {
      request.flush({ files: [], usedBytes: 0, quotaBytes: 1024, fileMaxBytes: 1024 });
    } else if (url === `${PROJECT_URL}/references`) {
      request.flush({ references: [] });
    } else if (url === `${PROJECT_URL}/runners`) {
      request.flush({ runners: [] });
    } else if (url === `/api/workspaces/${WORKSPACE_ID}/hosts`) {
      request.flush({ hosts: [] });
    } else if (url === `${PROJECT_URL}/teams`) {
      request.flush({ teams: [] });
    } else if (url === `/api/workspaces/${WORKSPACE_ID}/team-templates`) {
      request.flush({ templates: [] });
    } else if (url === `${PROJECT_URL}/schedules`) {
      request.flush({ schedules: [], settings: { coordinatorMayManage: false } });
    } else if (url === `${PROJECT_URL}/merge-settings`) {
      request.flush({ mergeOrder: [], mergeMethod: "squash", membersMayMerge: false, autoMerge: false });
    } else if (url === `${PROJECT_URL}/coordinator`) {
      request.flush({ handle: "koordinator", planApprovalRequired: true, maxParallelJobs: 3, prompt: "" });
    } else if (url === `/api/workspaces/${WORKSPACE_ID}`) {
      request.flush({ id: WORKSPACE_ID, name: "Company", role: "owner", members: [] });
    } else {
      throw new Error(`Unexpected request: ${request.request.method} ${url}`);
    }
  }

  async function open(query = "", jobs: readonly Job[] = []): Promise<void> {
    await harness.navigateByUrl(`${PAGE_URL}${query}`, ProjectPage);
    await settle({ jobs });
  }

  function element(selector: string): HTMLElement | null {
    const root: unknown = harness.routeNativeElement;
    return root instanceof HTMLElement ? root.querySelector<HTMLElement>(selector) : null;
  }

  function elements(selector: string): HTMLElement[] {
    const root: unknown = harness.routeNativeElement;
    return root instanceof HTMLElement ? Array.from(root.querySelectorAll<HTMLElement>(selector)) : [];
  }

  function tab(id: string): HTMLElement | null {
    return element(`[data-testid=tab-${id}]`);
  }

  describe("header and tabs", () => {
    it("shows \"# Name\", the description and the tabs Chat, Jobs, Files and Settings", async () => {
      await open();
      expect(element("[data-testid=project-name]")?.textContent).toContain("# Game");
      expect(element("orca-project-header")?.textContent).toContain("Browser game");
      const labels = Array.from(element("[role=tablist]")?.querySelectorAll("[role=tab]") ?? []).map((item) => item.textContent.trim());
      expect(labels).toEqual(["Chat", "Jobs", "Board", "Files", "Knowledge", "Settings"]);
      expect(tab("chat")?.getAttribute("aria-selected")).toBe("true");
      expect(element("#panel-chat")?.hidden).toBe(false);
      expect(element("#panel-jobs")).toBeNull();
      expect(element("#panel-settings")).toBeNull();
    });

    it("shows the runner status with a link to the runner settings", async () => {
      await open();
      const status = element("[data-testid=runner-status]");
      expect(status?.getAttribute("href")).toContain("tab=settings");
      expect(status?.getAttribute("href")).toContain("section=runner");
    });

    it("switches the tab on click through the URL", async () => {
      await open();
      tab("jobs")?.click();
      await settle();
      expect(TestBed.inject(Router).url).toContain("tab=jobs");
      expect(tab("jobs")?.getAttribute("aria-selected")).toBe("true");
      expect(element("#panel-jobs")).not.toBeNull();
      expect(element("#panel-chat")?.hidden).toBe(true);
    });

    it("operates the tabs with arrow keys, Home and End", async () => {
      await open();
      const press = (key: string): void => {
        element("[role=tab][aria-selected=true]")?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      };
      press("ArrowRight");
      await settle();
      expect(tab("jobs")?.getAttribute("aria-selected")).toBe("true");
      press("End");
      await settle();
      expect(tab("settings")?.getAttribute("aria-selected")).toBe("true");
      press("Home");
      await settle();
      expect(tab("chat")?.getAttribute("aria-selected")).toBe("true");
    });

    it("shows the settings to members too, but without merge and coordinator", async () => {
      TestBed.inject(WorkspaceState).add({ id: WORKSPACE_ID, name: "Company", role: "member" });
      await open("?tab=settings&section=coordinator");
      expect(tab("settings")?.getAttribute("aria-selected")).toBe("true");
      expect(element("[data-testid=settings-nav-teams]")).not.toBeNull();
      expect(element("[data-testid=settings-nav-runner]")).not.toBeNull();
      expect(element("[data-testid=settings-nav-merge]")).toBeNull();
      expect(element("[data-testid=settings-nav-coordinator]")).toBeNull();
      expect(element("[data-testid=settings-section-teams]")).not.toBeNull();
    });
  });

  describe("old links (?tab=teams, runner, repositories, settings)", () => {
    it.each([
      ["teams", "teams"],
      ["runner", "runner"],
      ["repositories", "repositories"],
      ["settings", "merge"],
    ])("?tab=%s opens settings in the section %s", async (old, section) => {
      await open(`?tab=${old}`);
      expect(tab("settings")?.getAttribute("aria-selected")).toBe("true");
      expect(element(`[data-testid=settings-nav-${section}]`)?.getAttribute("aria-current")).toBe("page");
      expect(element(`[data-testid=settings-section-${section}]`)).not.toBeNull();
    });

    it("opens files with ?tab=files", async () => {
      await open("?tab=files");
      expect(tab("files")?.getAttribute("aria-selected")).toBe("true");
      expect(element("[data-testid=project-files]")).not.toBeNull();
    });

    it("falls back to the chat for unknown values", async () => {
      await open("?tab=does-not-exist");
      expect(tab("chat")?.getAttribute("aria-selected")).toBe("true");
    });
  });

  describe("settings sub-navigation", () => {
    it("shows exactly one section and switches it through the URL (section)", async () => {
      await open("?tab=settings&section=teams");
      expect(Array.from(element("nav[aria-label=Settings]")?.querySelectorAll("a") ?? []).map((link) => link.textContent.trim())).toEqual([
        "General",
        "Teams & agents",
        "Repositories",
        "Runner",
        "Schedules",
        "Merge",
        "Coordinator",
        "Knowledge",
        "Harness",
        "Storage",
        "Remote work",
        "Delete project",
      ]);
      expect(element("orca-project-teams")).not.toBeNull();
      expect(element("orca-runner-section")).toBeNull();

      element("[data-testid=settings-nav-runner]")?.click();
      await settle();
      expect(TestBed.inject(Router).url).toContain("section=runner");
      expect(element("orca-project-teams")).toBeNull();
      expect(element("orca-runner-section")).not.toBeNull();
      expect(element("[data-testid=settings-nav-runner]")?.getAttribute("aria-current")).toBe("page");
      expect(element("[data-testid=settings-nav-teams]")?.getAttribute("aria-current")).toBeNull();
    });

    it("keeps the section when switching between tabs", async () => {
      await open("?tab=settings&section=repositories");
      tab("chat")?.click();
      await settle();
      tab("settings")?.click();
      await settle();
      expect(element("[data-testid=settings-nav-repositories]")?.getAttribute("aria-current")).toBe("page");
    });
  });

  describe("side panel for a task", () => {
    it("opens on a click on the task card, writes ?job= into the URL and closes with Escape", async () => {
      await open("", [job]);
      expect(element("[data-testid=thread-panel]")).toBeNull();
      elements("[data-testid=job-chip]")[0]?.click();
      await settle({ jobs: [job] });
      const panel = element("[data-testid=thread-panel]");
      expect(panel).not.toBeNull();
      expect(panel?.getAttribute("role")).toBe("complementary");
      expect(TestBed.inject(Router).url).toContain(`job=${JOB_ID}`);
      expect(element("[data-testid=job-chip]")?.getAttribute("aria-current")).toBe("true");
      expect(element("#thread-heading")?.textContent).toContain("#7");

      panel?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await settle({ jobs: [job] });
      expect(element("[data-testid=thread-panel]")).toBeNull();
      expect(TestBed.inject(Router).url).not.toContain("job=");
    });

    it("opens the task thread with the change set from the \"change set ready\" notice", async () => {
      await open("", [job]);
      const chips = elements("[data-testid=job-chip]");
      expect(chips).toHaveLength(2);
      chips[1]?.click();
      await settle({ jobs: [job] });
      expect(element("#thread-heading")?.textContent).toContain("#7");
      expect(element("[data-testid=change-set]")).not.toBeNull();
      expect(TestBed.inject(Router).url).toContain(`job=${JOB_ID}`);
      expect(elements("[data-testid=job-chip]").map((chip) => chip.getAttribute("aria-current"))).toEqual(["true", "true"]);
    });

    it("shows images from the thread as a preview on the task's newest card", async () => {
      await open("", [job]);
      const previews = elements("[data-testid=job-previews]");
      expect(previews).toHaveLength(1);
      const image = element("[data-testid=job-preview]");
      expect(image?.getAttribute("src")).toBe(`${PROJECT_URL}/attachments/${previewImage.attachment.id}?width=160`);
      expect(image?.getAttribute("alt")).toBe("preview.png");
      expect(element("[data-testid=job-preview-link]")?.getAttribute("href")).toBe(`${PROJECT_URL}/attachments/${previewImage.attachment.id}`);
      // The preview hangs on the notice (the newest message about the task), not on the triggering message.
      expect(elements("[data-testid=chat-message]")[1]?.querySelector("[data-testid=job-previews]")).not.toBeNull();
      // A click opens the image right away in the viewer instead of searching for it in the thread.
      image?.click();
      await settle({ jobs: [job] });
      expect(TestBed.inject(ImageViewerState).current()?.src).toBe(`${PROJECT_URL}/attachments/${previewImage.attachment.id}`);
      expect(element("#thread-heading")).toBeNull();
    });

    it("opens on load with ?job= and closes through the button", async () => {
      await open(`?job=${JOB_ID}`, [job]);
      expect(element("[data-testid=thread-panel]")).not.toBeNull();
      expect(element("[data-testid=job-status]")?.textContent).toContain(jobStatusDisplay(job).label);
      element("[data-testid=thread-close]")?.click();
      await settle({ jobs: [job] });
      expect(element("[data-testid=thread-panel]")).toBeNull();
      expect(TestBed.inject(Router).url).not.toContain("job=");
    });

    it("opens from the flow graph", async () => {
      localStorage.removeItem("orca.jobs.view");
      await open("?tab=jobs", [job]);
      const node = element("[data-testid=graph-node]");
      expect(node?.textContent).toContain("Build the start screen");
      expect(node?.getAttribute("data-tone")).toBe("active");
      node?.click();
      await settle({ jobs: [job] });
      expect(element("[data-testid=thread-panel]")).not.toBeNull();
      expect(TestBed.inject(Router).url).toContain(`job=${JOB_ID}`);
    });

    it("opens from the job list", async () => {
      await open("?tab=jobs", [job]);
      element("[data-testid=jobs-view-list]")?.click();
      await settle({ jobs: [job] });
      expect(element("[data-testid=jobs-table]")?.textContent).toContain("Build the start screen");
      element("[data-testid=job-row-open]")?.click();
      await settle({ jobs: [job] });
      expect(element("[data-testid=thread-panel]")).not.toBeNull();
      expect(TestBed.inject(Router).url).toContain(`job=${JOB_ID}`);
      localStorage.removeItem("orca.jobs.view");
    });

    it("archives a flow, hides it and brings it back through \"Show archived\"", async () => {
      localStorage.removeItem("orca.jobs.view");
      const failed: Job = { ...job, status: "failed", error: "Broken", activity: null };
      await open("?tab=jobs", [failed]);
      expect(element("[data-testid=graph-summary]")?.textContent).toContain("1 failed");

      element("[data-testid=flow-archive]")?.click();
      harness.detectChanges();
      const archive = http.expectOne(`${PROJECT_URL}/jobs/archive-flow`);
      expect(archive.request.body).toEqual({ jobIds: [JOB_ID], archived: true });
      const archivedJob: Job = { ...failed, flowArchivedAt: "2026-12-16T09:00:00.000Z" };
      archive.flush({ jobs: [archivedJob] });
      await settle({ jobs: [archivedJob] });
      expect(elements("[data-testid=job-flow]")).toHaveLength(0);
      expect(element("[data-testid=graph-all-archived]")).not.toBeNull();
      expect(element("[data-testid=graph-summary]")?.textContent).not.toContain("failed");

      element("[data-testid=graph-show-archived]")?.click();
      harness.detectChanges();
      expect(element("[data-testid=job-flow]")?.getAttribute("data-archived")).toBe("true");
      element("[data-testid=flow-restore]")?.click();
      harness.detectChanges();
      const restore = http.expectOne(`${PROJECT_URL}/jobs/archive-flow`);
      expect(restore.request.body).toEqual({ jobIds: [JOB_ID], archived: false });
      restore.flush({ jobs: [failed] });
      await settle({ jobs: [failed] });
      expect(element("[data-testid=job-flow]")?.getAttribute("data-archived")).toBe("false");
      expect(element("[data-testid=graph-show-archived]")).toBeNull();
    });

    it("shows an empty state in the Jobs tab without jobs", async () => {
      localStorage.removeItem("orca.jobs.view");
      await open("?tab=jobs");
      expect(element("[data-testid=graph-empty]")).not.toBeNull();
    });
  });
});
