import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
import { RouterTestingHarness } from "@angular/router/testing";
import { JOB_STATUS_LABELS } from "../chat/job-labels";
import { AdminPage } from "./admin-page";

const STATUS_URL = "/api/admin/status";
const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b02";
const HOST_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b03";
const RUNNER_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b04";
const JOB_A = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b05";
const JOB_B = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b06";

function job(id: string, number: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    number,
    status: "running",
    agentHandle: "code-reviewer",
    agentName: "Code-Reviewer",
    projectId: PROJECT_ID,
    projectName: "Game",
    workspaceId: WORKSPACE_ID,
    workspaceName: "Studio",
    hostId: HOST_ID,
    hostName: "Laptop",
    runnerId: RUNNER_ID,
    createdAt: "2026-12-05T10:00:00.000Z",
    startedAt: "2026-12-05T10:00:05.000Z",
    finishedAt: null,
    durationMs: null,
    ...overrides,
  };
}

function status(overrides: Record<string, unknown> = {}, users = 3): Record<string, unknown> {
  return {
    info: {
      version: "1.2.3",
      startedAt: "2026-12-05T08:00:00.000Z",
      uptimeSeconds: 7380,
      nodeVersion: "v22.1.0",
      database: { ok: true, latencyMs: 1.5, sizeBytes: 13 * 1024 * 1024 },
    },
    counts: {
      users,
      workspaces: 2,
      projects: 4,
      hosts: { online: 1, total: 2 },
      runners: { starting: 0, running: 1, stopped: 2, failed: 0 },
      jobs: { queued: 0, assigned: 0, running: 1, waiting_for_input: 0, succeeded: 5, failed: 1, cancelled: 0 },
      jobsLast24h: { finished: 6, failed: 1 },
    },
    hosts: [
      {
        id: HOST_ID,
        name: "Laptop",
        status: "online",
        lastSeenAt: "2026-12-05T10:00:00.000Z",
        workspaceId: WORKSPACE_ID,
        workspaceName: "Studio",
        ownerName: "Ada",
        version: "0.0.0",
        maxRunners: 2,
        runners: [
          {
            id: RUNNER_ID,
            state: "running",
            policy: "own_only",
            projectId: PROJECT_ID,
            projectName: "Game",
            error: null,
            lastHeartbeatAt: "2026-12-05T10:00:00.000Z",
            currentJob: { id: JOB_A, number: 7, status: "running" },
          },
        ],
      },
    ],
    activeJobs: [job(JOB_A, 7)],
    recentJobs: [job(JOB_B, 6, { status: "failed", finishedAt: "2026-12-05T09:59:00.000Z", durationMs: 12_000 })],
    ...overrides,
  };
}

describe("AdminPage", () => {
  let http: HttpTestingController;
  let harness: RouterTestingHarness;

  beforeEach(async () => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([{ path: "admin", component: AdminPage }])],
    });
    http = TestBed.inject(HttpTestingController);
    harness = await RouterTestingHarness.create();
  });

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
  });

  function text(selector: string): string {
    const element: unknown = harness.routeNativeElement;
    return element instanceof HTMLElement ? (element.querySelector(selector)?.textContent.replace(/\s+/g, " ").trim() ?? "") : "";
  }

  async function open(): Promise<void> {
    await harness.navigateByUrl("/admin", AdminPage);
    await vi.advanceTimersByTimeAsync(0);
  }

  it("shows figures, jobs and hosts with runners", async () => {
    await open();
    http.expectOne(STATUS_URL).flush(status());
    harness.detectChanges();

    expect(text("[data-testid=tile-version]")).toBe("1.2.3");
    expect(text("[data-testid=tile-uptime]")).toBe("2 h 3 min");
    expect(text("[data-testid=tile-database]")).toBe("ok (1.5 ms)");
    expect(text("[data-testid=tile-hosts]")).toBe("1 / 2");
    expect(text("[data-testid=tile-jobs-24h]")).toBe("6 finished, 1 failed");
    expect(text("[data-testid=active-jobs]")).toContain("#7");
    expect(text("[data-testid=active-jobs]")).toContain(JOB_STATUS_LABELS.running);
    expect(text("[data-testid=recent-jobs]")).toContain(JOB_STATUS_LABELS.failed);
    expect(text("[data-testid=recent-jobs]")).toContain("12 s");
    expect(text("[data-testid=host-badge]")).toBe("online");
    expect(text("[data-testid=host-runners]")).toContain("own jobs only");
    expect(text("[data-testid=host-runners]")).toContain("#7");
    const link = harness.routeNativeElement?.querySelector("[data-testid=active-jobs] a");
    expect(link?.getAttribute("href")).toBe(`/w/${WORKSPACE_ID}/p/${PROJECT_ID}`);
  });

  it("shows empty states", async () => {
    await open();
    http.expectOne(STATUS_URL).flush(status({ hosts: [], activeJobs: [], recentJobs: [] }));
    harness.detectChanges();
    expect(text("[data-testid=no-active-jobs]")).toContain("No job is active");
    expect(text("[data-testid=no-recent-jobs]")).toContain("No jobs have finished");
    expect(text("[data-testid=no-hosts]")).toContain("No hosts");
  });

  it("shows non-admins a clear message and stops polling afterwards", async () => {
    await open();
    http.expectOne(STATUS_URL).flush({ message: "Instance admin rights are required." }, { status: 403, statusText: "Forbidden" });
    harness.detectChanges();
    expect(text("[data-testid=admin-forbidden]")).toContain("only available to instance admins");

    await vi.advanceTimersByTimeAsync(10_000);
    http.expectNone(STATUS_URL);
  });

  it("refreshes every 5 seconds, on button press and stops with the page", async () => {
    await open();
    http.expectOne(STATUS_URL).flush(status());
    harness.detectChanges();

    await vi.advanceTimersByTimeAsync(5000);
    http.expectOne(STATUS_URL).flush(status({}, 9));
    harness.detectChanges();
    expect(text("[data-testid=tile-users]")).toBe("9");

    const button = harness.routeNativeElement?.querySelector<HTMLButtonElement>("[data-testid=admin-refresh]");
    button?.click();
    http.expectOne(STATUS_URL).flush(status());

    TestBed.resetTestingModule();
    await vi.advanceTimersByTimeAsync(20_000);
    http.expectNone(STATUS_URL);
  });

  it("keeps the last data and shows a hint when a refresh fails", async () => {
    await open();
    http.expectOne(STATUS_URL).flush(status());
    await vi.advanceTimersByTimeAsync(5000);
    http.expectOne(STATUS_URL).flush({}, { status: 500, statusText: "Server Error" });
    harness.detectChanges();
    expect(text("[data-testid=admin-refresh-error]")).toContain("could not be loaded");
    expect(text("[data-testid=tile-version]")).toBe("1.2.3");
  });
});
