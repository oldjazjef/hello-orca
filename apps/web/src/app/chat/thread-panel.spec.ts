import { provideRouter } from "@angular/router";
import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import type { ChangeSet, ChatMessage, Job, JobDetail } from "@orca/protocol";
import { fakeStreamProviders } from "../realtime/stream-test-helpers";
import { ChatStore } from "./chat-store";
import { ThreadPanel } from "./thread-panel";
import { hostElement } from "../test-dom";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT_ID = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
const ROOT_ID = "9a8b7c6d-1111-4222-8333-444455556666";
const JOB_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const AGENT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TEAM_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const ME = "11111111-1111-4111-8111-111111111111";
const PROJECT_URL = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}`;

/** The detail (with change set) of a job, as the server delivers it. */
function detailOf(job: Job): JobDetail {
  return { ...job, repositories: [], summaryLength: null, changeSet: null };
}

function jobWith(overrides: Partial<Job>): Job {
  return {
    id: JOB_ID,
    projectId: PROJECT_ID,
    number: 142,
    agentId: AGENT_ID,
    agentHandle: "coder",
    agentName: "Coder",
    teamId: TEAM_ID,
    teamName: "Development",
    model: null,
    effort: null,
    instruction: "hello",
    repositoryAliases: ["game-client"],
    createdById: ME,
    createdByName: "Ada",
    priority: 0,
    status: "queued",
    runnerId: null,
    hostName: null,
    runnerOwnerName: null,
    queueReason: null,
    waitingForLogin: null,
    usageLimitUntil: null,
    error: null,
    threadRootMessageId: ROOT_ID,
    workJobId: null,
    workThreadId: ROOT_ID,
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
    branch: "orca/job-142",
    createdAt: "2026-12-06T10:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    ...overrides,
  };
}

describe("ThreadPanel (states of a task)", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<ThreadPanel>;
  let store: ChatStore;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]), ChatStore, ...fakeStreamProviders().providers],
    });
    http = TestBed.inject(HttpTestingController);
    store = TestBed.inject(ChatStore);
    fixture = TestBed.createComponent(ThreadPanel);
    // The chat state is connected to the project (cancelling needs the IDs); we answer the load requests with empty ones.
    store.start(WORKSPACE_ID, PROJECT_ID);
    http.expectOne(`${PROJECT_URL}/messages`).flush({ messages: [], nextCursor: null });
    http.expectOne(`${PROJECT_URL}/jobs`).flush({ jobs: [] });
    http.expectOne(`${PROJECT_URL}/thread-images`).flush({ images: [] });
    http.expectOne(`${PROJECT_URL}/mention-candidates`).flush({ candidates: [] });
    http.expectOne(`${PROJECT_URL}/context-mention-candidates?files=true`).flush({ candidates: [] });
  });

  afterEach(() => {
    http.verify();
  });

  function show(job: Job): void {
    store.jobs.set([job]);
    store.openThreadId.set(ROOT_ID);
    fixture.detectChanges();
    // The view loads the job's output on opening; the response is empty here.
    for (const request of http.match((req) => req.url.endsWith("/output"))) {
      request.flush({ entries: [], nextAfterSeq: null });
    }
  }

  function query(selector: string): HTMLElement | null {
    return hostElement(fixture).querySelector<HTMLElement>(selector);
  }

  it("shows status and resume time while waiting for usage", () => {
    show(jobWith({ status: "queued", queueReason: "Waiting for usage allowance (Claude) until approx. 15:04 UTC", usageLimitUntil: new Date(Date.now() + 60_000).toISOString() }));
    expect(query("[data-testid=job-status]")?.textContent).toContain("Waiting for usage");
    expect(query("[data-testid=usage-limit]")?.textContent).toContain("Resumes");
    // The reason with the server's UTC time does not appear twice next to the local time.
    expect(query("[data-testid=queue-reason]")).toBeNull();
  });

  it("shows waiting jobs with the reason from the queue (FR-JOB-04)", () => {
    show(jobWith({ status: "queued", queueReason: "No Claude runner available" }));
    expect(query("[data-testid=job-status]")?.textContent).toContain("Queued");
    expect(query("[data-testid=queue-reason]")?.textContent).toContain("No Claude runner available");
    expect(query("[data-testid=job-host]")?.textContent).toContain("No host assigned yet");
    expect(query("[data-testid=cancel-job]")).not.toBeNull();
    expect(query("h3")?.textContent).toContain("#142");
  });

  it("shows the direct way to sign in for a signed-out host", () => {
    const hostId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    show(jobWith({ status: "queued", queueReason: "Waiting for sign-in: Claude on host Laptop", waitingForLogin: { hostId, hostName: "Laptop", provider: "claude" } }));
    expect(query("[data-testid=login-required]")?.textContent).toContain("Claude is signed out on Laptop");
    expect(query("[data-testid=login-required-link]")?.getAttribute("href")).toBe(`/w/${WORKSPACE_ID}/hosts?login=${hostId}&provider=claude`);
  });

  it("shows running jobs with branch, host and runner owner (FR-JOB-11)", () => {
    show(jobWith({ status: "running", queueReason: null, hostName: "My laptop", runnerOwnerName: "Ada" }));
    expect(query("[data-testid=job-status]")?.textContent).toContain("Running");
    expect(query("[data-testid=queue-reason]")).toBeNull();
    expect(query("[data-testid=job-host]")?.textContent).toContain("My laptop");
    expect(query("[data-testid=job-owner]")?.textContent).toContain("Ada");
    expect(query("[data-testid=job-facts]")?.textContent).toContain("orca/job-142");
    expect(query("[data-testid=cancel-job]")).not.toBeNull();
  });

  it("shows no job cards in the thread that only point to the same job", () => {
    show(jobWith({ status: "succeeded" }));
    const message = (id: string, jobId: string | null): ChatMessage => ({ id, projectId: PROJECT_ID, threadId: id === ROOT_ID ? null : ROOT_ID, chatId: null, kind: "agent", authorUserId: null, authorName: "Coder", authorAgentId: AGENT_ID, body: id, mentions: [], jobId, question: null, planId: null, attachments: [], files: [], knowledgeHint: null, createdAt: "2026-12-06T10:00:00.000Z" });
    const OTHER_JOB = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    store.threadMessages.set([message(ROOT_ID, JOB_ID), message("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", JOB_ID), message("ffffffff-ffff-4fff-8fff-ffffffffffff", OTHER_JOB)]);
    fixture.detectChanges();
    expect(hostElement(fixture).querySelectorAll("[data-testid=chat-message]")).toHaveLength(3);
    // Only the card of the other job (e.g. a retry) remains.
    expect(hostElement(fixture).querySelectorAll("[data-testid=job-chip]")).toHaveLength(1);
  });

  it("shows a sub-task's card once, on its root message, and its steps in the header", () => {
    show(jobWith({ status: "succeeded" }));
    const SUB_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const SUB_ROOT = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    store.jobs.set([...store.jobs(), jobWith({ id: SUB_ID, number: 143, threadRootMessageId: SUB_ROOT, workJobId: JOB_ID, workThreadId: ROOT_ID, status: "running" })]);
    const message = (id: string, jobId: string | null): ChatMessage => ({ id, projectId: PROJECT_ID, threadId: id === ROOT_ID ? null : ROOT_ID, chatId: null, kind: "agent", authorUserId: null, authorName: "Coder", authorAgentId: AGENT_ID, body: id, mentions: [], jobId, question: null, planId: null, attachments: [], files: [], knowledgeHint: null, createdAt: "2026-12-06T10:00:00.000Z" });
    store.threadMessages.set([message(ROOT_ID, JOB_ID), message(SUB_ROOT, SUB_ID), message("ffffffff-ffff-4fff-8fff-ffffffffffff", SUB_ID)]);
    fixture.detectChanges();
    expect(hostElement(fixture).querySelectorAll("[data-testid=job-chip]")).toHaveLength(1);
    const steps = hostElement(fixture).querySelectorAll<HTMLButtonElement>("[data-testid=thread-step]");
    expect(steps).toHaveLength(1);
    expect(steps[0]?.textContent).toContain("#143");
    // A step opens the sub-task in the same thread, with the way back.
    steps[0]?.click();
    fixture.detectChanges();
    expect(store.focusJobId()).toBe(SUB_ID);
    expect(store.openThreadId()).toBe(ROOT_ID);
    for (const request of http.match(() => true)) {
      request.flush(request.request.url.endsWith("/output") ? { entries: [], nextAfterSeq: null } : detailOf(jobWith({ id: SUB_ID, number: 143 })));
    }
    fixture.detectChanges();
    query("[data-testid=thread-back]")?.click();
    fixture.detectChanges();
    expect(store.focusJobId()).toBeNull();
    for (const request of http.match(() => true)) {
      request.flush(request.request.url.endsWith("/output") ? { entries: [], nextAfterSeq: null } : detailOf(jobWith({ status: "succeeded" })));
    }
  });

  it("shows cancelled jobs without a cancel button", () => {
    show(jobWith({ status: "cancelled", hostName: "My laptop", runnerOwnerName: "Ada", finishedAt: "2026-12-06T10:05:00.000Z" }));
    expect(query("[data-testid=job-status]")?.textContent).toContain("Cancelled");
    expect(query("[data-testid=cancel-job]")).toBeNull();
  });

  it("shows an error message from the server when cancelling (e.g. 403)", () => {
    show(jobWith({ status: "running", hostName: "My laptop" }));
    query("[data-testid=cancel-job]")?.click();
    http
      .expectOne(`${PROJECT_URL}/jobs/${JOB_ID}/cancel`)
      .flush({ message: "Only the creator, the runner owner or an admin can cancel this job." }, { status: 403, statusText: "Forbidden" });
    fixture.detectChanges();
    expect(query("[data-testid=cancel-error]")?.textContent).toContain("Only the creator");
  });

  it("shows \"Try again\" only for failed and cancelled jobs (FR-JOB-10)", () => {
    show(jobWith({ status: "failed", error: "CLI exited with code 1", hostName: "My laptop" }));
    expect(query("[data-testid=retry-job]")?.textContent).toContain("Try again");
    expect(query("[data-testid=job-error]")?.textContent).toContain("CLI exited with code 1");
    expect(query("[data-testid=cancel-job]")).toBeNull();
  });

  it("hides \"Try again\" for running and successful jobs", () => {
    show(jobWith({ status: "running", hostName: "My laptop" }));
    expect(query("[data-testid=retry-job]")).toBeNull();
  });

  it("starts the retry via the API and opens the new job as a sub-task in the same thread", () => {
    show(jobWith({ status: "cancelled", finishedAt: "2026-12-06T10:05:00.000Z" }));
    query("[data-testid=retry-job]")?.click();
    const newRoot = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const retried = { id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", number: 143, status: "queued" as const, threadRootMessageId: newRoot, workJobId: JOB_ID, workThreadId: ROOT_ID, branch: "orca/job-143", retryOfJobId: JOB_ID };
    http.expectOne(`${PROJECT_URL}/jobs/${JOB_ID}/retry`).flush(jobWith(retried));
    fixture.detectChanges();
    // The thread stays open; the new attempt is in focus, with the way back to the work.
    expect(store.openThreadId()).toBe(ROOT_ID);
    expect(store.focusJobId()).toBe(retried.id);
    expect(store.openJob()?.number).toBe(143);
    expect(query("[data-testid=thread-breadcrumb]")?.textContent).toContain("#143");
    expect(store.jobs().map((job) => job.number)).toEqual([142, 143]);
    // The new thread loads its messages, its detail and its output.
    for (const request of http.match(() => true)) {
      if (request.request.url.endsWith("/output")) {
        request.flush({ entries: [], nextAfterSeq: null });
      } else if (request.request.url.endsWith("/messages")) {
        request.flush({ messages: [], nextCursor: null });
      } else {
        request.flush(detailOf(jobWith(retried)));
      }
    }
  });

  it("shows the job's change set with PR and comparison link and without changes", () => {
    show(jobWith({ status: "succeeded", finishedAt: "2026-12-06T10:05:00.000Z" }));
    store.openJobDetail.set({
      ...jobWith({ status: "succeeded", finishedAt: "2026-12-06T10:05:00.000Z" }),
      repositories: [
        { alias: "game-client", branch: "orca/job-142", pushed: true, commitCount: 2, pullRequestUrl: "https://github.com/o/game-client/pull/7", compareUrl: null, error: null, prNumber: 7, prState: "open", mergeable: true, mergeCommitSha: null, mergeError: null, mergeOrder: 0 },
        { alias: "assets", branch: "orca/job-142", pushed: true, commitCount: 1, pullRequestUrl: null, compareUrl: "https://github.com/o/assets/compare/main...orca/job-142", error: "PR failed", prNumber: null, prState: null, mergeable: null, mergeCommitSha: null, mergeError: null, mergeOrder: null },
        { alias: "docs", branch: "orca/job-142", pushed: false, commitCount: 0, pullRequestUrl: null, compareUrl: null, error: null, prNumber: null, prState: null, mergeable: null, mergeCommitSha: null, mergeError: null, mergeOrder: null },
      ],
      summaryLength: 10,
      changeSet: null,
    });
    fixture.detectChanges();
    const items = hostElement(fixture).querySelectorAll<HTMLElement>("[data-testid=change-set-item]");
    expect(items).toHaveLength(3);
    expect(items[0]?.querySelector("a")?.getAttribute("href")).toBe("https://github.com/o/game-client/pull/7");
    expect(items[0]?.textContent).toContain("2 commits");
    expect(items[1]?.querySelector("a")?.getAttribute("href")).toBe("https://github.com/o/assets/compare/main...orca/job-142");
    expect(items[1]?.querySelector("[data-testid=change-set-error]")?.textContent).toContain("PR failed");
    expect(items[2]?.textContent).toContain("no changes");
    expect(items[2]?.querySelector("a")).toBeNull();
  });
  it("shows \"Approve and merge\" only if the server allows approval, and triggers it via the API", () => {
    const changeSet: ChangeSet = {
      id: "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b02",
      jobId: JOB_ID,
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
    const job = jobWith({ status: "succeeded", finishedAt: "2026-12-06T10:05:00.000Z" });
    show(job);
    store.openJobDetail.set({ ...detailOf(job), changeSet });
    fixture.detectChanges();
    expect(query("[data-testid=approve-merge]")).not.toBeNull();
    expect(query("[data-testid=change-set-status]")?.textContent).toContain("open");

    query("[data-testid=approve-merge]")?.click();
    http.expectOne(`${PROJECT_URL}/jobs/${JOB_ID}/change-set/approve-and-merge`).flush({ ...changeSet, status: "merging" });
    for (const request of http.match(() => true)) {
      if (request.request.url.endsWith("/output")) {
        request.flush({ entries: [], nextAfterSeq: null });
      } else if (request.request.url.endsWith("/messages")) {
        request.flush({ messages: [], nextCursor: null });
      } else {
        request.flush({ ...detailOf(job), changeSet: { ...changeSet, status: "merging" } });
      }
    }
    fixture.detectChanges();
    expect(query("[data-testid=approve-merge]")).toBeNull();
  });

  it("keeps details collapsed and offers approval in the action bar above the composer, without scrolling up", () => {
    const changeSet: ChangeSet = {
      id: "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b02",
      jobId: JOB_ID,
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
    const job = jobWith({ status: "succeeded", finishedAt: "2026-12-06T10:05:00.000Z", pendingDecision: "approval" });
    show(job);
    store.openJobDetail.set({ ...detailOf(job), changeSet });
    fixture.detectChanges();
    expect(query("[data-testid=job-details]")?.hasAttribute("open")).toBe(false);
    const actions = hostElement(fixture).querySelectorAll<HTMLElement>("[data-testid=thread-actions] li");
    expect(actions).toHaveLength(1);
    expect(actions[0]?.textContent).toContain("#142");
    query("[data-testid=thread-action]")?.click();
    http.expectOne(`${PROJECT_URL}/jobs/${JOB_ID}/change-set/approve-and-merge`).flush({ ...changeSet, status: "merging" });
    for (const request of http.match(() => true)) {
      if (request.request.url.endsWith("/output")) {
        request.flush({ entries: [], nextAfterSeq: null });
      } else if (request.request.url.endsWith("/messages")) {
        request.flush({ messages: [], nextCursor: null });
      } else {
        request.flush({ ...detailOf(job), changeSet: { ...changeSet, status: "merging" } });
      }
    }
    // The stream then reports the job without an open decision.
    store.jobs.set([{ ...job, pendingDecision: null }]);
    fixture.detectChanges();
    expect(query("[data-testid=thread-actions]")).toBeNull();
  });

  it("shows a task root right below the human request that started it only as a card", () => {
    const SUB_ID = "dddddddd-0000-4ddd-8ddd-000000000002";
    const job = jobWith({ status: "running", instruction: "Build the banner", threadRootMessageId: SUB_ID });
    show(job);
    const message = (id: string, kind: ChatMessage["kind"], body: string, jobId: string | null): ChatMessage => ({ id, projectId: PROJECT_ID, threadId: id === ROOT_ID ? null : ROOT_ID, chatId: null, kind, authorUserId: kind === "human" ? ME : null, authorName: kind === "human" ? "Ada" : "Orca", authorAgentId: null, body, mentions: [], jobId, question: null, planId: null, attachments: [], files: [], knowledgeHint: null, createdAt: "2026-12-06T10:00:00.000Z" });
    store.threadMessages.set([
      message(ROOT_ID, "human", "Start the work", null),
      message("dddddddd-0000-4ddd-8ddd-000000000001", "human", "@coder Build the banner", null),
      message(SUB_ID, "system", "Task for @coder: Build the banner", JOB_ID),
    ]);
    fixture.detectChanges();
    const items = hostElement(fixture).querySelectorAll<HTMLElement>(".thread-messages li");
    const last = items[items.length - 1];
    expect(last?.classList.contains("attached")).toBe(true);
    expect(last?.querySelector("article")?.classList.contains("message--card-only")).toBe(true);
    expect(items[0]?.classList.contains("attached")).toBe(false);
  });

  it("shows an agent question for waiting jobs with status and loads the answer into the composer (FR-MCP-03)", () => {
    show(jobWith({ status: "waiting_for_input", hostName: "My laptop", runnerOwnerName: "Ada" }));
    store.threadMessages.set([
      {
        id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        projectId: PROJECT_ID,
        threadId: ROOT_ID,
        chatId: null,
        kind: "agent",
        authorUserId: null,
        authorName: "Coder",
        authorAgentId: AGENT_ID,
        body: "Which branch strategy should I use?",
        jobId: JOB_ID,
        mentions: [],
        createdAt: "2026-12-06T10:02:00.000Z",
        question: {
          id: "abababab-abab-4bab-8bab-abababababab",
          status: "pending",
          answerMessageId: null,
          options: [
            { label: "One branch", description: "Everything lands in one PR." },
            { label: "Two branches", description: "Server and web separate." },
          ],
          recommended: 0,
          choice: null,
          answerText: null,
          answeredBy: null,
          threadId: ROOT_ID,
          mirror: false,
          review: null,
        },
        planId: null,
        attachments: [],
        files: [],
        knowledgeHint: null,
      },
    ]);
    fixture.detectChanges();
    expect(hostElement(fixture).querySelector<HTMLTextAreaElement>("#thread-composer")?.placeholder).toBe("Answer the question …");
    const message = query("[data-testid=chat-message]");
    expect(message?.classList.contains("message--question")).toBe(true);
    expect(query("[data-testid=question-heading]")?.textContent).toContain("Question from @coder");
    expect(query("[data-testid=question-status]")?.textContent).toContain("Waiting for reply");
    const options = hostElement(fixture).querySelectorAll<HTMLButtonElement>("[data-testid=question-option]");
    expect(options.length).toBe(2);
    expect(options[0]?.textContent).toContain("Recommended");
    expect(options[1]?.textContent).toContain("Server and web separate.");
    options[1]?.click();
    const answer = http.expectOne(`${PROJECT_URL}/questions/abababab-abab-4bab-8bab-abababababab/answer`);
    expect(answer.request.method).toBe("POST");
    expect(answer.request.body).toEqual({ choice: 1 });
  });

  it("shows images of an agent message that open in a new tab; without text the text paragraph is omitted", () => {
    show(jobWith({ status: "running" }));
    const imageId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    store.threadMessages.set([
      {
        id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        projectId: PROJECT_ID,
        threadId: ROOT_ID,
        chatId: null,
        kind: "agent",
        authorUserId: null,
        authorName: "Coder",
        authorAgentId: AGENT_ID,
        body: "",
        jobId: JOB_ID,
        mentions: [],
        createdAt: "2026-12-06T10:02:00.000Z",
        question: null,
        planId: null,
        attachments: [{ id: imageId, mimeType: "image/png", fileName: "start.png", sizeBytes: 1234 }],
        files: [],
        knowledgeHint: null,
      },
    ]);
    fixture.detectChanges();
    const url = `${PROJECT_URL}/attachments/${imageId}`;
    const image = query("[data-testid=chat-image]");
    // A smaller preview is shown; the link leads to the full image.
    expect(image?.getAttribute("src")).toBe(`${url}?width=640`);
    expect(image?.getAttribute("alt")).toBe("start.png");
    expect(image?.getAttribute("loading")).toBe("lazy");
    const link = query("[data-testid=chat-image-link]");
    expect(link?.getAttribute("href")).toBe(url);
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener");
    expect(query("[data-testid=chat-message] .body")).toBeNull();
  });

  it("shows attached files of a human: images as a preview, documents as a download, deleted ones greyed out", () => {
    show(jobWith({ status: "running" }));
    const imageId = "aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaaa";
    const pdfId = "bbbbbbbb-2222-4bbb-8bbb-bbbbbbbbbbbb";
    store.threadMessages.set([
      {
        id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeef",
        projectId: PROJECT_ID,
        threadId: ROOT_ID,
        chatId: null,
        kind: "human",
        authorUserId: null,
        authorName: "Ada",
        authorAgentId: null,
        body: "Take a look",
        jobId: null,
        mentions: [],
        createdAt: "2026-12-06T10:02:00.000Z",
        question: null,
        planId: null,
        attachments: [],
        files: [
          { fileId: imageId, path: "chat/2026-12-06/1-sketch.png", fileName: "1-sketch.png", mimeType: "image/png", sizeBytes: 2048 },
          { fileId: pdfId, path: "chat/2026-12-06/2-report.pdf", fileName: "2-report.pdf", mimeType: "application/pdf", sizeBytes: 3 * 1024 * 1024 },
          { fileId: null, path: "chat/2026-12-06/3-old.txt", fileName: "3-old.txt", mimeType: "text/plain", sizeBytes: 10 },
        ],
        knowledgeHint: null,
      },
    ]);
    fixture.detectChanges();
    expect(query("[data-testid=chat-file-image]")?.getAttribute("src")).toBe(`${PROJECT_URL}/files/${imageId}/content`);
    const chips = Array.from(hostElement(fixture).querySelectorAll("[data-testid=chat-file]"));
    expect(chips).toHaveLength(2);
    expect(chips[0]?.getAttribute("href")).toBe(`${PROJECT_URL}/files/${pdfId}/content?download=1`);
    expect(chips[0]?.textContent).toContain("PDF");
    expect(chips[0]?.textContent).toContain("3.0 MB");
    expect(chips[1]?.tagName).toBe("SPAN");
    expect(chips[1]?.textContent).toContain("deleted");
  });
});
