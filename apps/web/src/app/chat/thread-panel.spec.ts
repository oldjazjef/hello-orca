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

/** Das Detail (mit Change Set) zu einem Job, wie es der Server liefert. */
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
    teamName: "Entwicklung",
    model: null,
    instruction: "hallo",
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
    attempt: 1,
    retryOfJobId: null,
    requestedByJobId: null,
    coordinator: false,
    activity: null,
    latestReply: null,
    changeSetStatus: null,
    dependsOnJobIds: [],
    plannedByJobId: null,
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

describe("ThreadPanel (Zustände eines Auftrags)", () => {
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
    // Der Chat-Zustand ist mit Projekt verbunden (Abbrechen braucht die IDs); die Ladeanfragen beantworten wir leer.
    store.start(WORKSPACE_ID, PROJECT_ID);
    http.expectOne(`${PROJECT_URL}/messages`).flush({ messages: [], nextCursor: null });
    http.expectOne(`${PROJECT_URL}/jobs`).flush({ jobs: [] });
    http.expectOne(`${PROJECT_URL}/thread-images`).flush({ images: [] });
    http.expectOne(`${PROJECT_URL}/mention-candidates`).flush({ candidates: [] });
  });

  afterEach(() => {
    http.verify();
  });

  function show(job: Job): void {
    store.jobs.set([job]);
    store.openThreadId.set(ROOT_ID);
    fixture.detectChanges();
    // Die Ausgabe des Jobs lädt die Ansicht beim Öffnen; die Antwort ist hier leer.
    for (const request of http.match((req) => req.url.endsWith("/output"))) {
      request.flush({ entries: [], nextAfterSeq: null });
    }
  }

  function query(selector: string): HTMLElement | null {
    return hostElement(fixture).querySelector<HTMLElement>(selector);
  }

  it("zeigt bei wartendem Nutzungsvolumen Status und Zeitpunkt des Weiterlaufens", () => {
    show(jobWith({ status: "queued", queueReason: "Wartet auf Nutzungsvolumen (Claude) bis ca. 15:04 UTC", usageLimitUntil: new Date(Date.now() + 60_000).toISOString() }));
    expect(query("[data-testid=job-status]")?.textContent).toContain("Wartet auf Nutzungsvolumen");
    expect(query("[data-testid=usage-limit]")?.textContent).toContain("Weiter");
    // Der Grund mit UTC-Zeit vom Server erscheint nicht doppelt neben der Ortszeit.
    expect(query("[data-testid=queue-reason]")).toBeNull();
  });

  it("zeigt wartende Jobs mit dem Grund aus der Queue (FR-JOB-04)", () => {
    show(jobWith({ status: "queued", queueReason: "Kein Claude-Runner verfügbar" }));
    expect(query("[data-testid=job-status]")?.textContent).toContain("In der Warteschlange");
    expect(query("[data-testid=queue-reason]")?.textContent).toContain("Kein Claude-Runner verfügbar");
    expect(query("[data-testid=job-host]")?.textContent).toContain("Noch kein Host zugewiesen");
    expect(query("[data-testid=cancel-job]")).not.toBeNull();
    expect(query("h3")?.textContent).toContain("#142");
  });

  it("zeigt bei einem abgemeldeten Host den direkten Weg zum Anmelden", () => {
    const hostId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    show(jobWith({ status: "queued", queueReason: "Wartet auf Anmeldung: Claude auf Host Laptop", waitingForLogin: { hostId, hostName: "Laptop", provider: "claude" } }));
    expect(query("[data-testid=login-required]")?.textContent).toContain("Claude ist auf Laptop abgemeldet");
    expect(query("[data-testid=login-required-link]")?.getAttribute("href")).toBe(`/w/${WORKSPACE_ID}/hosts?login=${hostId}&provider=claude`);
  });

  it("zeigt laufende Jobs mit Branch, Host und Besitzer des Runners (FR-JOB-11)", () => {
    show(jobWith({ status: "running", queueReason: null, hostName: "Mein Laptop", runnerOwnerName: "Ada" }));
    expect(query("[data-testid=job-status]")?.textContent).toContain("Läuft");
    expect(query("[data-testid=queue-reason]")).toBeNull();
    expect(query("[data-testid=job-host]")?.textContent).toContain("Mein Laptop");
    expect(query("[data-testid=job-owner]")?.textContent).toContain("Ada");
    expect(query("[data-testid=job-facts]")?.textContent).toContain("orca/job-142");
    expect(query("[data-testid=cancel-job]")).not.toBeNull();
  });

  it("zeigt im Thread keine Job-Karten, die nur auf denselben Job zeigen", () => {
    show(jobWith({ status: "succeeded" }));
    const message = (id: string, jobId: string | null): ChatMessage => ({ id, projectId: PROJECT_ID, threadId: id === ROOT_ID ? null : ROOT_ID, chatId: null, kind: "agent", authorUserId: null, authorName: "Coder", authorAgentId: AGENT_ID, body: id, mentions: [], jobId, question: null, planId: null, attachments: [], files: [], createdAt: "2026-12-06T10:00:00.000Z" });
    const OTHER_JOB = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    store.threadMessages.set([message(ROOT_ID, JOB_ID), message("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", JOB_ID), message("ffffffff-ffff-4fff-8fff-ffffffffffff", OTHER_JOB)]);
    fixture.detectChanges();
    expect(hostElement(fixture).querySelectorAll("[data-testid=chat-message]")).toHaveLength(3);
    // Nur die Karte des anderen Jobs (z. B. ein erneuter Versuch) bleibt.
    expect(hostElement(fixture).querySelectorAll("[data-testid=job-chip]")).toHaveLength(1);
  });

  it("zeigt abgebrochene Jobs ohne Abbrechen-Knopf", () => {
    show(jobWith({ status: "cancelled", hostName: "Mein Laptop", runnerOwnerName: "Ada", finishedAt: "2026-12-06T10:05:00.000Z" }));
    expect(query("[data-testid=job-status]")?.textContent).toContain("Abgebrochen");
    expect(query("[data-testid=cancel-job]")).toBeNull();
  });

  it("zeigt eine Fehlermeldung des Servers beim Abbrechen (z. B. 403)", () => {
    show(jobWith({ status: "running", hostName: "Mein Laptop" }));
    query("[data-testid=cancel-job]")?.click();
    http
      .expectOne(`${PROJECT_URL}/jobs/${JOB_ID}/cancel`)
      .flush({ message: "Nur der Ersteller, der Besitzer des Runners oder ein Admin kann diesen Job abbrechen." }, { status: 403, statusText: "Forbidden" });
    fixture.detectChanges();
    expect(query("[data-testid=cancel-error]")?.textContent).toContain("Nur der Ersteller");
  });

  it("zeigt «Erneut versuchen» nur für fehlgeschlagene und abgebrochene Jobs (FR-JOB-10)", () => {
    show(jobWith({ status: "failed", error: "CLI beendet mit Code 1", hostName: "Mein Laptop" }));
    expect(query("[data-testid=retry-job]")?.textContent).toContain("Erneut versuchen");
    expect(query("[data-testid=job-error]")?.textContent).toContain("CLI beendet mit Code 1");
    expect(query("[data-testid=cancel-job]")).toBeNull();
  });

  it("blendet «Erneut versuchen» bei laufenden und erfolgreichen Jobs aus", () => {
    show(jobWith({ status: "running", hostName: "Mein Laptop" }));
    expect(query("[data-testid=retry-job]")).toBeNull();
  });

  it("startet den erneuten Versuch über die API und öffnet den neuen Job", () => {
    show(jobWith({ status: "cancelled", finishedAt: "2026-12-06T10:05:00.000Z" }));
    query("[data-testid=retry-job]")?.click();
    const newRoot = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    http.expectOne(`${PROJECT_URL}/jobs/${JOB_ID}/retry`).flush(
      jobWith({ id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", number: 143, status: "queued", threadRootMessageId: newRoot, branch: "orca/job-143", retryOfJobId: JOB_ID }),
    );
    fixture.detectChanges();
    expect(store.openThreadId()).toBe(newRoot);
    expect(store.jobs().map((job) => job.number)).toEqual([142, 143]);
    // Der neue Thread lädt seine Nachrichten, sein Detail und seine Ausgabe.
    for (const request of http.match(() => true)) {
      if (request.request.url.endsWith("/output")) {
        request.flush({ entries: [], nextAfterSeq: null });
      } else if (request.request.url.endsWith("/messages")) {
        request.flush({ messages: [], nextCursor: null });
      } else {
        request.flush(detailOf(jobWith({ id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", number: 143, status: "queued", threadRootMessageId: newRoot, branch: "orca/job-143", retryOfJobId: JOB_ID })));
      }
    }
  });

  it("zeigt den Change Set des Jobs mit PR- und Vergleichslink und ohne Änderungen", () => {
    show(jobWith({ status: "succeeded", finishedAt: "2026-12-06T10:05:00.000Z" }));
    store.openJobDetail.set({
      ...jobWith({ status: "succeeded", finishedAt: "2026-12-06T10:05:00.000Z" }),
      repositories: [
        { alias: "game-client", branch: "orca/job-142", pushed: true, commitCount: 2, pullRequestUrl: "https://github.com/o/game-client/pull/7", compareUrl: null, error: null, prNumber: 7, prState: "open", mergeable: true, mergeCommitSha: null, mergeError: null, mergeOrder: 0 },
        { alias: "assets", branch: "orca/job-142", pushed: true, commitCount: 1, pullRequestUrl: null, compareUrl: "https://github.com/o/assets/compare/main...orca/job-142", error: "PR fehlgeschlagen", prNumber: null, prState: null, mergeable: null, mergeCommitSha: null, mergeError: null, mergeOrder: null },
        { alias: "docs", branch: "orca/job-142", pushed: false, commitCount: 0, pullRequestUrl: null, compareUrl: null, error: null, prNumber: null, prState: null, mergeable: null, mergeCommitSha: null, mergeError: null, mergeOrder: null },
      ],
      summaryLength: 10,
      changeSet: null,
    });
    fixture.detectChanges();
    const items = hostElement(fixture).querySelectorAll<HTMLElement>("[data-testid=change-set-item]");
    expect(items).toHaveLength(3);
    expect(items[0]?.querySelector("a")?.getAttribute("href")).toBe("https://github.com/o/game-client/pull/7");
    expect(items[0]?.textContent).toContain("2 Commits");
    expect(items[1]?.querySelector("a")?.getAttribute("href")).toBe("https://github.com/o/assets/compare/main...orca/job-142");
    expect(items[1]?.querySelector("[data-testid=change-set-error]")?.textContent).toContain("PR fehlgeschlagen");
    expect(items[2]?.textContent).toContain("keine Änderungen");
    expect(items[2]?.querySelector("a")).toBeNull();
  });
  it("zeigt «Freigeben und mergen» nur, wenn der Server die Freigabe erlaubt, und löst sie über die API aus", () => {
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
    expect(query("[data-testid=change-set-status]")?.textContent).toContain("offen");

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

  it("zeigt bei wartenden Jobs eine Frage des Agents mit Status und lädt die Antwort in den Composer (FR-MCP-03)", () => {
    show(jobWith({ status: "waiting_for_input", hostName: "Mein Laptop", runnerOwnerName: "Ada" }));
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
        body: "Welche Branch-Strategie soll ich nehmen?",
        jobId: JOB_ID,
        mentions: [],
        createdAt: "2026-12-06T10:02:00.000Z",
        question: {
          id: "abababab-abab-4bab-8bab-abababababab",
          status: "pending",
          answerMessageId: null,
          options: [
            { label: "Ein Branch", description: "Alles landet in einem PR." },
            { label: "Zwei Branches", description: "Server und Web getrennt." },
          ],
          recommended: 0,
          choice: null,
          answerText: null,
          answeredBy: null,
          threadId: ROOT_ID,
          mirror: false,
        },
        planId: null,
        attachments: [],
        files: [],
      },
    ]);
    fixture.detectChanges();
    expect(hostElement(fixture).querySelector<HTMLTextAreaElement>("#thread-composer")?.placeholder).toBe("Antwort auf die Frage …");
    const message = query("[data-testid=chat-message]");
    expect(message?.classList.contains("message--question")).toBe(true);
    expect(query("[data-testid=question-heading]")?.textContent).toContain("Frage von @coder");
    expect(query("[data-testid=question-status]")?.textContent).toContain("Wartet auf Antwort");
    const options = hostElement(fixture).querySelectorAll<HTMLButtonElement>("[data-testid=question-option]");
    expect(options.length).toBe(2);
    expect(options[0]?.textContent).toContain("Empfohlen");
    expect(options[1]?.textContent).toContain("Server und Web getrennt.");
    options[1]?.click();
    const answer = http.expectOne(`${PROJECT_URL}/questions/abababab-abab-4bab-8bab-abababababab/answer`);
    expect(answer.request.method).toBe("POST");
    expect(answer.request.body).toEqual({ choice: 1 });
  });

  it("zeigt Bilder einer Agent-Nachricht, die sich in einem neuen Tab öffnen lassen; ohne Text entfällt der Textabsatz", () => {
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
      },
    ]);
    fixture.detectChanges();
    const url = `${PROJECT_URL}/attachments/${imageId}`;
    const image = query("[data-testid=chat-image]");
    expect(image?.getAttribute("src")).toBe(url);
    expect(image?.getAttribute("alt")).toBe("start.png");
    expect(image?.getAttribute("loading")).toBe("lazy");
    const link = query("[data-testid=chat-image-link]");
    expect(link?.getAttribute("href")).toBe(url);
    expect(link?.getAttribute("target")).toBe("_blank");
    expect(link?.getAttribute("rel")).toBe("noopener");
    expect(query("[data-testid=chat-message] .body")).toBeNull();
  });

  it("zeigt angehängte Dateien eines Menschen: Bilder als Vorschau, Dokumente als Download, gelöschte ausgegraut", () => {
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
        body: "Schau mal",
        jobId: null,
        mentions: [],
        createdAt: "2026-12-06T10:02:00.000Z",
        question: null,
        planId: null,
        attachments: [],
        files: [
          { fileId: imageId, path: "chat/2026-12-06/1-skizze.png", fileName: "1-skizze.png", mimeType: "image/png", sizeBytes: 2048 },
          { fileId: pdfId, path: "chat/2026-12-06/2-bericht.pdf", fileName: "2-bericht.pdf", mimeType: "application/pdf", sizeBytes: 3 * 1024 * 1024 },
          { fileId: null, path: "chat/2026-12-06/3-alt.txt", fileName: "3-alt.txt", mimeType: "text/plain", sizeBytes: 10 },
        ],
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
    expect(chips[1]?.textContent).toContain("gelöscht");
  });
});
