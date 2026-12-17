import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter, TitleStrategy } from "@angular/router";
import { AttentionTitleStrategy } from "../attention/attention-title";
import { RouterTestingHarness } from "@angular/router/testing";
import { AuthState } from "../auth/auth-state";
import { fakeStreamProviders } from "../realtime/stream-test-helpers";
import { THEME_STORAGE_KEY } from "../ui/theme";
import { WorkspaceState } from "../workspace/workspace-state";
import { AppShell } from "./app-shell";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const OTHER_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b02";
const PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const PROJECT_TWO = "44444444-4444-4444-8444-444444444444";
const ME = "11111111-1111-4111-8111-111111111111";

@Component({ selector: "orca-dummy", template: "<p>Page</p>" })
class DummyPage {}

function project(id: string, name: string): Record<string, unknown> {
  return { id, workspaceId: WORKSPACE_ID, name, description: "", createdAt: "2026-12-05T09:00:00.000Z", archivedAt: null, remoteWorkAllowed: true };
}

function host(id: string, name: string, status: string): Record<string, unknown> {
  return {
    id,
    workspaceId: WORKSPACE_ID,
    name,
    ownerId: ME,
    ownerName: "Ada",
    status,
    capabilities: [],
    resources: { cpus: 4, memoryMb: 8192 },
    version: "0.0.0",
    maxRunners: 4,
    activeRunners: 2,
    lastSeenAt: "2026-12-05T10:00:00.000Z",
    logins: null,
    createdAt: "2026-12-05T09:00:00.000Z",
  };
}

describe("AppShell", () => {
  let http: HttpTestingController;
  let harness: RouterTestingHarness;

  async function open(url: string, isInstanceAdmin = false, activity: readonly Record<string, unknown>[] = []): Promise<HTMLElement> {
    localStorage.clear();
    document.documentElement.classList.remove("dark");
    TestBed.configureTestingModule({
      providers: [
        ...fakeStreamProviders().providers,
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: TitleStrategy, useExisting: AttentionTitleStrategy },
        provideRouter([
          {
            path: "",
            component: AppShell,
            children: [
              { path: "", pathMatch: "full", component: DummyPage },
              { path: "admin", component: DummyPage },
              { path: "w/:workspaceId", component: DummyPage },
              { path: "w/:workspaceId/members", component: DummyPage },
              { path: "w/:workspaceId/hosts", component: DummyPage },
              { path: "w/:workspaceId/team-templates", component: DummyPage },
              { path: "w/:workspaceId/p/:projectId", component: DummyPage },
            ],
          },
        ]),
      ],
    });
    TestBed.inject(AuthState).setUser({ id: ME, email: "ada@example.com", displayName: "Ada Lovelace", isInstanceAdmin });
    http = TestBed.inject(HttpTestingController);
    const state = TestBed.inject(WorkspaceState);
    state.load();
    http.expectOne("/api/workspaces").flush({
      workspaces: [
        { id: WORKSPACE_ID, name: "Studio", role: "owner" },
        { id: OTHER_ID, name: "Second", role: "member" },
      ],
    });
    harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    harness.detectChanges();
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/projects`).flush({ projects: [project(PROJECT_ID, "Game"), project(PROJECT_TWO, "Website")] });
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/hosts`).flush({ hosts: [host("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "Mini", "online"), host("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "Build", "offline")] });
    harness.detectChanges();
    for (const request of http.match(`/api/workspaces/${WORKSPACE_ID}/sidebar-jobs`)) {
      request.flush({ jobs: [] });
    }
    for (const request of http.match(`/api/workspaces/${WORKSPACE_ID}/sidebar-schedules`)) {
      request.flush({ schedules: [] });
    }
    for (const request of http.match(`/api/workspaces/${WORKSPACE_ID}/chat-activity`)) {
      request.flush({ activity });
    }
    harness.detectChanges();
    const element: unknown = harness.fixture.nativeElement;
    if (!(element instanceof HTMLElement)) {
      throw new Error("No element");
    }
    return element;
  }

  afterEach(() => {
    http.verify();
  });

  it("shows workspace, projects and hosts in the sidebar", async () => {
    const root = await open(`/w/${WORKSPACE_ID}`);
    expect(root.querySelector("[data-testid=sidebar-workspace-name]")?.textContent.trim()).toBe("Studio");
    const projects = Array.from(root.querySelectorAll("[data-testid=nav-projects] a")).map((link) => link.textContent.trim());
    expect(projects).toEqual(["Game", "Website"]);
    const hosts = root.querySelectorAll("[data-testid=nav-hosts] a");
    expect(hosts).toHaveLength(2);
    expect(hosts[0]?.querySelector(".status-dot--busy")).toBeNull();
    expect(hosts[0]?.querySelector(".status-dot--online")).not.toBeNull();
    expect(hosts[1]?.querySelector(".status-dot--online")).toBeNull();
    expect(hosts[0]?.textContent).toContain("2/4");
  });

  it("links to the team templates page for owners", async () => {
    const root = await open(`/w/${WORKSPACE_ID}`);
    const link = root.querySelector("[data-testid=nav-team-templates]");
    expect(link?.textContent.trim()).toBe("Team templates");
    expect(link?.getAttribute("href")).toBe(`/w/${WORKSPACE_ID}/team-templates`);
  });

  it("counts change sets to approve as waiting on you unless switched off in «Waiting on you»", async () => {
    const CHAT = "55555555-5555-4555-8555-555555555555";
    const root = await open(`/w/${WORKSPACE_ID}/p/${PROJECT_TWO}?chat=${CHAT}`, false, [
      { projectId: PROJECT_TWO, chatId: null, state: "working", reasons: [], working: true },
      { projectId: PROJECT_TWO, chatId: CHAT, state: "attention", reasons: ["approval"], working: false },
    ]);
    flushChats([{ id: CHAT, projectId: PROJECT_TWO, title: "Rebuild login", createdByUserId: ME, forkedFrom: null, archived: false, createdAt: "2026-12-16T09:00:00.000Z", lastMessageAt: "2026-12-16T09:05:00.000Z" }]);
    const chatStates = () => Array.from(root.querySelectorAll("[data-testid=nav-chat-activity]")).map((icon) => icon.getAttribute("aria-label"));
    expect(chatStates()).toEqual(["Working right now", "Your input is needed"]);
    expect(document.title).toMatch(/^\(1\)/);

    // The dialog from the user menu switches approvals off: the chat no longer shows anything, the tab no number.
    root.querySelector<HTMLButtonElement>("[data-testid=user-menu]")?.click();
    harness.detectChanges();
    root.querySelector<HTMLButtonElement>("[data-testid=attention-settings]")?.click();
    harness.detectChanges();
    const approval = document.querySelector<HTMLInputElement>("[data-testid=attention-reason-approval]");
    expect(approval?.checked).toBe(true);
    approval?.click();
    harness.detectChanges();
    expect(chatStates()).toEqual(["Working right now"]);
    expect(document.title).not.toMatch(/^\(\d+\)/);
    expect(JSON.parse(localStorage.getItem("hello-orca.attention") ?? "{}")).toMatchObject({ reasons: { approval: false, plan: true, conflict: true } });
    document.querySelector<HTMLButtonElement>("[data-testid=attention-close]")?.click();
    harness.detectChanges();
    expect(document.querySelector("[data-testid=attention-reason-approval]")).toBeNull();
  });

  it("marks the active entry with aria-current", async () => {
    const root = await open(`/w/${WORKSPACE_ID}/p/${PROJECT_TWO}`);
    flushChats([]);
    const current = Array.from(root.querySelectorAll("nav [aria-current=page]")).map((link) => link.textContent.trim());
    expect(current).toEqual(["Website"]);
  });

  function flushChats(chats: readonly Record<string, unknown>[]): void {
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_TWO}/chats?archived=false`).flush({ chats });
    harness.detectChanges();
  }

  it("shows the main chat and the chats below the open project; the selected one is marked", async () => {
    const CHAT = "55555555-5555-4555-8555-555555555555";
    const root = await open(`/w/${WORKSPACE_ID}/p/${PROJECT_TWO}?chat=${CHAT}`, false, [
      { projectId: PROJECT_TWO, chatId: null, state: "working", reasons: [], working: true },
      { projectId: PROJECT_TWO, chatId: CHAT, state: "attention", reasons: ["approval"], working: false },
      { projectId: PROJECT_ID, chatId: null, state: "working", reasons: [], working: true },
    ]);
    flushChats([
      {
        id: CHAT,
        projectId: PROJECT_TWO,
        title: "Rebuild login",
        createdByUserId: ME,
        forkedFrom: { chatId: null, messageId: "66666666-6666-4666-8666-666666666666" },
        archived: false,
        createdAt: "2026-12-16T09:00:00.000Z",
        lastMessageAt: "2026-12-16T09:05:00.000Z",
      },
    ]);
    const chats = Array.from(root.querySelectorAll("[data-testid=nav-chats] li")).map((item) => item.textContent.trim());
    expect(chats).toEqual(["Main chat", "Rebuild login"]);
    expect(root.querySelector("[data-testid=nav-chat][aria-current=true]")?.textContent.trim()).toBe("Rebuild login");
    expect(root.querySelector("[data-testid=nav-chat-main]")?.getAttribute("aria-current")).toBeNull();
    // Only the open project expands its chats.
    expect(root.querySelectorAll("[data-testid=nav-chats]")).toHaveLength(1);

    // Status: a spinner or yellow dot per chat; the project summarises (input needed takes precedence).
    const chatStates = Array.from(root.querySelectorAll("[data-testid=nav-chat-activity]")).map((icon) => icon.getAttribute("aria-label"));
    expect(chatStates).toEqual(["Working right now", "Your input is needed"]);
    const projectStates = Array.from(root.querySelectorAll("[data-testid=nav-project-activity]")).map((icon) => icon.getAttribute("aria-label"));
    expect(projectStates).toEqual(["Working right now", "Your input is needed"]);

    // Clicking the open project collapses and expands the chats.
    const projectButton = root.querySelector<HTMLButtonElement>("button[data-testid=nav-project]");
    projectButton?.click();
    harness.detectChanges();
    expect(root.querySelector("[data-testid=nav-chats]")).toBeNull();
    expect(projectButton?.classList.contains("active")).toBe(true);
    projectButton?.click();
    harness.detectChanges();
    expect(root.querySelector("[data-testid=nav-chats]")).not.toBeNull();
    // When expanded only the chat is marked, not the project as well.
    expect(projectButton?.classList.contains("active")).toBe(false);
  });

  it("marks only «Overview» as active on the overview", async () => {
    const root = await open(`/w/${WORKSPACE_ID}`);
    const current = Array.from(root.querySelectorAll("nav [aria-current=page]")).map((link) => link.textContent.trim());
    expect(current).toEqual(["Overview"]);
  });

  it("lists the workspaces in the switcher and offers «Create new workspace»", async () => {
    const root = await open(`/w/${WORKSPACE_ID}`);
    root.querySelector<HTMLButtonElement>("[data-testid=workspace-switcher]")?.click();
    harness.detectChanges();
    const items = Array.from(root.querySelectorAll("[role=menuitem] .grow")).map((item) => item.textContent.trim());
    expect(items).toEqual(["Studio", "Second", "Create new workspace"]);
    root.querySelector<HTMLButtonElement>("[data-testid=new-workspace]")?.click();
    harness.detectChanges();
    expect(root.ownerDocument.querySelector("[role=dialog]")).not.toBeNull();
  });

  it("shows and hides the runs on the right and remembers it", async () => {
    const root = await open(`/w/${WORKSPACE_ID}`);
    // Default on wide screens: open.
    expect(root.querySelector("[data-testid=runs-panel]")).not.toBeNull();
    expect(root.querySelector("[data-testid=runs-group-active]")?.textContent).toContain("Nothing running right now");
    root.querySelector<HTMLButtonElement>("[data-testid=runs-close]")?.click();
    harness.detectChanges();
    expect(root.querySelector("[data-testid=runs-panel]")).toBeNull();
    expect(localStorage.getItem("hello-orca.runs-panel.open")).toBe("0");
    const toggle = root.querySelector<HTMLButtonElement>("[data-testid=runs-toggle]");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    toggle?.click();
    harness.detectChanges();
    expect(root.querySelector("[data-testid=runs-panel]")).not.toBeNull();
  });

  it("shows server status to instance admins only", async () => {
    const admin = await open(`/w/${WORKSPACE_ID}`, true);
    expect(admin.querySelector("[data-testid=admin-link]")?.getAttribute("href")).toBe("/admin");
  });

  it("hides server status from non-admins", async () => {
    const root = await open(`/w/${WORKSPACE_ID}`);
    expect(root.querySelector("[data-testid=admin-link]")).toBeNull();
  });

  it("opens and closes the drawer with the header button", async () => {
    const root = await open(`/w/${WORKSPACE_ID}`);
    const toggle = root.querySelector<HTMLButtonElement>("[data-testid=drawer-toggle]");
    toggle?.click();
    harness.detectChanges();
    expect(root.querySelector(".sidebar--open")).not.toBeNull();
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    root.querySelector<HTMLElement>("[data-testid=drawer-scrim]")?.click();
    harness.detectChanges();
    expect(root.querySelector(".sidebar--open")).toBeNull();
  });

  it("switches the appearance and remembers it", async () => {
    const root = await open(`/w/${WORKSPACE_ID}`);
    const toggle = root.querySelector<HTMLButtonElement>("[data-testid=theme-toggle]");
    toggle?.click();
    harness.detectChanges();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    toggle?.click();
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");
  });

  it("offers light, dark and system in the user menu", async () => {
    const root = await open(`/w/${WORKSPACE_ID}`);
    root.querySelector<HTMLButtonElement>("[data-testid=user-menu]")?.click();
    harness.detectChanges();
    root.querySelector<HTMLButtonElement>("[data-testid=theme-dark]")?.click();
    harness.detectChanges();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(root.querySelector("[data-testid=logout]")).toBeNull(); // menu closed after the selection
  });

  it("changes the password through the dialog in the user menu", async () => {
    const root = await open(`/w/${WORKSPACE_ID}`);
    root.querySelector<HTMLButtonElement>("[data-testid=user-menu]")?.click();
    harness.detectChanges();
    root.querySelector<HTMLButtonElement>("[data-testid=change-password]")?.click();
    harness.detectChanges();
    const current = root.querySelector<HTMLInputElement>("#current-password");
    const next = root.querySelector<HTMLInputElement>("#new-password");
    expect(current).not.toBeNull();
    // New password too short: no request, error on the field.
    for (const [input, value] of [[current, "old-password-123"], [next, "short"]] as const) {
      if (input !== null) {
        input.value = value;
        input.dispatchEvent(new Event("input"));
      }
    }
    root.querySelector<HTMLFormElement>("orca-change-password-dialog form")?.dispatchEvent(new Event("submit"));
    harness.detectChanges();
    http.expectNone("/api/auth/password");
    if (next !== null) {
      next.value = "a-new-password";
      next.dispatchEvent(new Event("input"));
    }
    root.querySelector<HTMLFormElement>("orca-change-password-dialog form")?.dispatchEvent(new Event("submit"));
    const request = http.expectOne("/api/auth/password");
    expect(request.request.body).toEqual({ currentPassword: "old-password-123", newPassword: "a-new-password" });
    request.flush({ ok: true });
    harness.detectChanges();
    expect(root.querySelector("[data-testid=password-changed]")).not.toBeNull();
  });
});
