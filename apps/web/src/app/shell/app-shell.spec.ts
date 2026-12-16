import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { Component } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { provideRouter } from "@angular/router";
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

@Component({ selector: "orca-dummy", template: "<p>Seite</p>" })
class DummyPage {}

function project(id: string, name: string): Record<string, unknown> {
  return { id, workspaceId: WORKSPACE_ID, name, description: "", createdAt: "2026-12-05T09:00:00.000Z", archivedAt: null };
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
        { id: OTHER_ID, name: "Zweiter", role: "member" },
      ],
    });
    harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    harness.detectChanges();
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/projects`).flush({ projects: [project(PROJECT_ID, "Spiel"), project(PROJECT_TWO, "Webseite")] });
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/hosts`).flush({ hosts: [host("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "Mini", "online"), host("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "Build", "offline")] });
    harness.detectChanges();
    for (const request of http.match(`/api/workspaces/${WORKSPACE_ID}/sidebar-jobs`)) {
      request.flush({ jobs: [] });
    }
    for (const request of http.match(`/api/workspaces/${WORKSPACE_ID}/chat-activity`)) {
      request.flush({ activity });
    }
    harness.detectChanges();
    const element: unknown = harness.fixture.nativeElement;
    if (!(element instanceof HTMLElement)) {
      throw new Error("Kein Element");
    }
    return element;
  }

  afterEach(() => {
    http.verify();
  });

  it("zeigt Workspace, Projekte und Hosts in der Seitenleiste", async () => {
    const root = await open(`/w/${WORKSPACE_ID}`);
    expect(root.querySelector("[data-testid=sidebar-workspace-name]")?.textContent.trim()).toBe("Studio");
    const projects = Array.from(root.querySelectorAll("[data-testid=nav-projects] a")).map((link) => link.textContent.trim());
    expect(projects).toEqual(["Spiel", "Webseite"]);
    const hosts = root.querySelectorAll("[data-testid=nav-hosts] a");
    expect(hosts).toHaveLength(2);
    expect(hosts[0]?.querySelector(".status-dot--busy")).toBeNull();
    expect(hosts[0]?.querySelector(".status-dot--online")).not.toBeNull();
    expect(hosts[1]?.querySelector(".status-dot--online")).toBeNull();
    expect(hosts[0]?.textContent).toContain("2/4");
  });

  it("markiert den aktiven Eintrag mit aria-current", async () => {
    const root = await open(`/w/${WORKSPACE_ID}/p/${PROJECT_TWO}`);
    flushChats([]);
    const current = Array.from(root.querySelectorAll("nav [aria-current=page]")).map((link) => link.textContent.trim());
    expect(current).toEqual(["Webseite"]);
  });

  function flushChats(chats: readonly Record<string, unknown>[]): void {
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_TWO}/chats?archived=false`).flush({ chats });
    harness.detectChanges();
  }

  it("zeigt unter dem offenen Projekt den Hauptchat und die eigenen Chats; der gewählte ist markiert", async () => {
    const CHAT = "55555555-5555-4555-8555-555555555555";
    const root = await open(`/w/${WORKSPACE_ID}/p/${PROJECT_TWO}?chat=${CHAT}`, false, [
      { projectId: PROJECT_TWO, chatId: null, state: "working" },
      { projectId: PROJECT_TWO, chatId: CHAT, state: "attention" },
      { projectId: PROJECT_ID, chatId: null, state: "working" },
    ]);
    flushChats([
      {
        id: CHAT,
        projectId: PROJECT_TWO,
        title: "Login neu bauen",
        createdByUserId: ME,
        forkedFrom: { chatId: null, messageId: "66666666-6666-4666-8666-666666666666" },
        archived: false,
        createdAt: "2026-12-16T09:00:00.000Z",
        lastMessageAt: "2026-12-16T09:05:00.000Z",
      },
    ]);
    const chats = Array.from(root.querySelectorAll("[data-testid=nav-chats] li")).map((item) => item.textContent.trim());
    expect(chats).toEqual(["Hauptchat", "Login neu bauen"]);
    expect(root.querySelector("[data-testid=nav-chat][aria-current=true]")?.textContent.trim()).toBe("Login neu bauen");
    expect(root.querySelector("[data-testid=nav-chat-main]")?.getAttribute("aria-current")).toBeNull();
    // Nur das offene Projekt klappt seine Chats auf.
    expect(root.querySelectorAll("[data-testid=nav-chats]")).toHaveLength(1);

    // Status: je Chat Spinner bzw. gelber Punkt; das Projekt fasst zusammen (gefragt geht vor).
    const chatStates = Array.from(root.querySelectorAll("[data-testid=nav-chat-activity]")).map((icon) => icon.getAttribute("aria-label"));
    expect(chatStates).toEqual(["Es wird gerade gearbeitet", "Deine Eingabe ist gefragt"]);
    const projectStates = Array.from(root.querySelectorAll("[data-testid=nav-project-activity]")).map((icon) => icon.getAttribute("aria-label"));
    expect(projectStates).toEqual(["Es wird gerade gearbeitet", "Deine Eingabe ist gefragt"]);

    // Ein Klick auf das offene Projekt klappt die Chats zu und wieder auf.
    const projectButton = root.querySelector<HTMLButtonElement>("button[data-testid=nav-project]");
    projectButton?.click();
    harness.detectChanges();
    expect(root.querySelector("[data-testid=nav-chats]")).toBeNull();
    expect(projectButton?.classList.contains("active")).toBe(true);
    projectButton?.click();
    harness.detectChanges();
    expect(root.querySelector("[data-testid=nav-chats]")).not.toBeNull();
    // Aufgeklappt ist nur der Chat markiert, nicht zusätzlich das Projekt.
    expect(projectButton?.classList.contains("active")).toBe(false);
  });

  it("markiert auf der Übersicht nur «Übersicht» als aktiv", async () => {
    const root = await open(`/w/${WORKSPACE_ID}`);
    const current = Array.from(root.querySelectorAll("nav [aria-current=page]")).map((link) => link.textContent.trim());
    expect(current).toEqual(["Übersicht"]);
  });

  it("listet die Workspaces im Wechsler und bietet «Neuen Workspace erstellen» an", async () => {
    const root = await open(`/w/${WORKSPACE_ID}`);
    root.querySelector<HTMLButtonElement>("[data-testid=workspace-switcher]")?.click();
    harness.detectChanges();
    const items = Array.from(root.querySelectorAll("[role=menuitem] .grow")).map((item) => item.textContent.trim());
    expect(items).toEqual(["Studio", "Zweiter", "Neuen Workspace erstellen"]);
    root.querySelector<HTMLButtonElement>("[data-testid=new-workspace]")?.click();
    harness.detectChanges();
    expect(root.ownerDocument.querySelector("[role=dialog]")?.textContent).toContain("Neuen Workspace erstellen");
  });

  it("blendet die Läufe rechts ein und aus und merkt sich das", async () => {
    const root = await open(`/w/${WORKSPACE_ID}`);
    // Standard auf breiten Bildschirmen: offen.
    expect(root.querySelector("[data-testid=runs-panel]")).not.toBeNull();
    expect(root.querySelector("[data-testid=runs-group-active]")?.textContent).toContain("Gerade läuft nichts");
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

  it("zeigt Server-Status nur Instanz-Admins", async () => {
    const admin = await open(`/w/${WORKSPACE_ID}`, true);
    expect(admin.querySelector("[data-testid=admin-link]")?.getAttribute("href")).toBe("/admin");
  });

  it("zeigt Server-Status Nicht-Admins nicht", async () => {
    const root = await open(`/w/${WORKSPACE_ID}`);
    expect(root.querySelector("[data-testid=admin-link]")).toBeNull();
  });

  it("öffnet und schliesst das Schubfach mit dem Kopfzeilen-Knopf", async () => {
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

  it("wechselt das Erscheinungsbild und merkt es sich", async () => {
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

  it("bietet im Benutzermenü Hell, Dunkel und System an", async () => {
    const root = await open(`/w/${WORKSPACE_ID}`);
    root.querySelector<HTMLButtonElement>("[data-testid=user-menu]")?.click();
    harness.detectChanges();
    root.querySelector<HTMLButtonElement>("[data-testid=theme-dark]")?.click();
    harness.detectChanges();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(root.querySelector("[data-testid=logout]")).toBeNull(); // Menü schloss sich nach der Auswahl
  });

  it("ändert das Passwort über den Dialog im Benutzermenü", async () => {
    const root = await open(`/w/${WORKSPACE_ID}`);
    root.querySelector<HTMLButtonElement>("[data-testid=user-menu]")?.click();
    harness.detectChanges();
    root.querySelector<HTMLButtonElement>("[data-testid=change-password]")?.click();
    harness.detectChanges();
    const current = root.querySelector<HTMLInputElement>("#current-password");
    const next = root.querySelector<HTMLInputElement>("#new-password");
    expect(current).not.toBeNull();
    // Zu kurzes neues Passwort: keine Anfrage, Fehler am Feld.
    for (const [input, value] of [[current, "alt-passwort-123"], [next, "kurz"]] as const) {
      if (input !== null) {
        input.value = value;
        input.dispatchEvent(new Event("input"));
      }
    }
    root.querySelector<HTMLFormElement>("orca-change-password-dialog form")?.dispatchEvent(new Event("submit"));
    harness.detectChanges();
    http.expectNone("/api/auth/password");
    if (next !== null) {
      next.value = "ein-neues-passwort";
      next.dispatchEvent(new Event("input"));
    }
    root.querySelector<HTMLFormElement>("orca-change-password-dialog form")?.dispatchEvent(new Event("submit"));
    const request = http.expectOne("/api/auth/password");
    expect(request.request.body).toEqual({ currentPassword: "alt-passwort-123", newPassword: "ein-neues-passwort" });
    request.flush({ ok: true });
    harness.detectChanges();
    expect(root.querySelector("[data-testid=password-changed]")).not.toBeNull();
  });
});
