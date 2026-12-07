import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import { provideRouter, Router } from "@angular/router";
import { RouterTestingHarness } from "@angular/router/testing";
import { fakeStreamProviders } from "../realtime/stream-test-helpers";
import { WorkspaceState } from "../workspace/workspace-state";
import { ProjectPage } from "./project-page";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT_ID = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
const PROJECT_URL = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}`;
const project = {
  id: PROJECT_ID,
  workspaceId: WORKSPACE_ID,
  name: "Spiel",
  description: "",
  createdAt: "2026-12-05T10:00:00.000Z",
  archivedAt: null,
  repositories: [],
};
const repository = {
  id: "9a8b7c6d-1111-4222-8333-444455556666",
  projectId: PROJECT_ID,
  url: "https://github.com/firma/spiel.git",
  defaultBranch: "main",
  alias: "game-client",
  createdAt: "2026-12-05T10:01:00.000Z",
};

describe("ProjectPage (Repository-Formular und Runner)", () => {
  let http: HttpTestingController;
  let harness: RouterTestingHarness;
  let page: ProjectPage;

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
    page = await harness.navigateByUrl(`/w/${WORKSPACE_ID}/p/${PROJECT_ID}`, ProjectPage);
    http.expectOne(PROJECT_URL).flush(project);
    harness.detectChanges();
    // Der Runner-Abschnitt lädt Hosts und Runner des Projekts.
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/hosts`).flush({ hosts: [] });
    http.expectOne(`${PROJECT_URL}/runners`).flush({ runners: [] });
    // Der Chat lädt Nachrichten, Jobs und @mention-Vorschläge; die Teams-Abschnitte Teams und Vorlagen.
    http.expectOne(`${PROJECT_URL}/messages`).flush({ messages: [], nextCursor: null });
    http.expectOne(`${PROJECT_URL}/jobs`).flush({ jobs: [] });
    http.expectOne(`${PROJECT_URL}/mention-candidates`).flush({ candidates: [] });
    http.expectOne(`${PROJECT_URL}/teams`).flush({ teams: [] });
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/team-templates`).flush({ templates: [] });
    // Die Merge-Einstellungen lädt der Abschnitt und die Rolle des Benutzers im Workspace.
    http.expectOne(`${PROJECT_URL}/merge-settings`).flush({ mergeOrder: [], mergeMethod: "squash", membersMayMerge: false });
    // Der Koordinator-Abschnitt lädt seine Einstellungen; Merge- und Koordinator-Abschnitt lesen die Rolle.
    http.expectOne(`${PROJECT_URL}/coordinator`).flush({ handle: "koordinator", planApprovalRequired: true, prompt: "" });
    for (const request of http.match(`/api/workspaces/${WORKSPACE_ID}`)) {
      request.flush({ id: WORKSPACE_ID, name: "Firma", role: "owner", members: [] });
    }
    harness.detectChanges();
  });

  afterEach(() => {
    http.verify();
  });

  function query(selector: string): HTMLElement | null {
    const element: unknown = harness.routeNativeElement;
    return element instanceof HTMLElement ? element.querySelector<HTMLElement>(selector) : null;
  }

  it("zeigt den Runner-Abschnitt mit Hinweis, solange kein Host verfügbar ist", () => {
    expect(query("orca-runner-section")?.textContent).toContain("noch kein Runner");
    expect(query("[data-testid=no-host]")).not.toBeNull();
  });

  it("füllt den Default-Branch mit «main» vor und verlangt Alias und URL", () => {
    expect(page.form.controls.defaultBranch.value).toBe("main");
    page.form.markAllAsTouched();
    expect(page.form.controls.alias.invalid).toBe(true);
    expect(page.form.controls.url.invalid).toBe(true);
    page.form.controls.alias.setValue("game-client");
    page.form.controls.url.setValue("https://github.com/firma/spiel.git");
    expect(page.form.valid).toBe(true);
  });

  it("prüft Aliasse wie der Server (Ordnername)", () => {
    const { alias } = page.form.controls;
    for (const bad of ["", "Game", "-client", "a b", "a/b", "a_b", "x".repeat(64)]) {
      alias.setValue(bad);
      expect(alias.invalid, bad).toBe(true);
    }
    for (const ok of ["a", "game-client", "0assets", "x".repeat(63)]) {
      alias.setValue(ok);
      expect(alias.valid, ok).toBe(true);
    }
  });

  it("akzeptiert https-, ssh- und git@-URLs, lehnt andere und URLs mit Zugangsdaten ab", () => {
    const { url } = page.form.controls;
    for (const ok of ["https://github.com/a/b.git", "ssh://git@host.example/a/b.git", "git@github.com:a/b.git"]) {
      url.setValue(ok);
      expect(url.valid, ok).toBe(true);
    }
    for (const bad of ["", "http://github.com/a/b.git", "ftp://x/a", "github.com/a/b", "https://user:pw@github.com/a/b.git", "https://token@github.com/a/b.git"]) {
      url.setValue(bad);
      expect(url.invalid, bad).toBe(true);
    }
  });

  it("zeigt die Fehlermeldung im Template, sobald das Feld berührt wurde", () => {
    page.form.controls.url.setValue("http://x");
    page.form.markAllAsTouched();
    harness.detectChanges();
    expect(query("form")?.textContent).toContain("https://- oder ssh-Adresse");
  });

  it("sendet bei ungültigen Eingaben nichts", () => {
    page.add(WORKSPACE_ID, { ...project });
    http.expectNone(`${PROJECT_URL}/repositories`);
  });

  it("fügt ein Repository mit normalisierten Werten hinzu und zeigt es in der Liste", () => {
    page.form.setValue({ alias: " game-client ", url: " https://github.com/firma/spiel.git ", defaultBranch: "develop" });
    page.add(WORKSPACE_ID, { ...project });
    const request = http.expectOne(`${PROJECT_URL}/repositories`);
    expect(request.request.method).toBe("POST");
    expect(request.request.body).toEqual({ alias: "game-client", url: "https://github.com/firma/spiel.git", defaultBranch: "develop" });
    request.flush({ ...repository, defaultBranch: "develop" });
    harness.detectChanges();
    expect(query("[data-testid=repo-list]")?.textContent).toContain("game-client");
    expect(page.form.controls.defaultBranch.value).toBe("main");
  });

  it("zeigt bei doppeltem Alias (409) die Meldung des Servers", () => {
    page.form.setValue({ alias: "game-client", url: "https://github.com/firma/spiel.git", defaultBranch: "main" });
    page.add(WORKSPACE_ID, { ...project });
    http.expectOne(`${PROJECT_URL}/repositories`).flush({ message: "Der Alias «game-client» wird in diesem Projekt schon verwendet." }, { status: 409, statusText: "Conflict" });
    harness.detectChanges();
    expect(query("[data-testid=repo-error]")?.textContent).toContain("schon verwendet");
  });

  it("entfernt ein Repository", () => {
    page.form.setValue({ alias: "game-client", url: "https://github.com/firma/spiel.git", defaultBranch: "main" });
    page.add(WORKSPACE_ID, { ...project });
    http.expectOne(`${PROJECT_URL}/repositories`).flush(repository);
    harness.detectChanges();
    page.form.reset();
    const removeButton = query("[data-testid=repo-list] button");
    expect(removeButton).not.toBeNull();
    removeButton?.click();
    const request = http.expectOne(`${PROJECT_URL}/repositories/${repository.id}`);
    expect(request.request.method).toBe("DELETE");
    expect(request.request.body).toEqual({});
    request.flush({ ok: true });
    harness.detectChanges();
    expect(query("[data-testid=repo-list]")).toBeNull();
  });
  describe("Reiter (URL-Parameter tab)", () => {
    async function settle(): Promise<void> {
      await harness.fixture.whenStable();
      harness.detectChanges();
    }

    function tab(id: string): HTMLElement | null {
      return query(`[data-testid=tab-${id}]`);
    }

    it("zeigt den Chat als Standardreiter und blendet die übrigen Tafeln aus", () => {
      expect(tab("chat")?.getAttribute("aria-selected")).toBe("true");
      expect(query("#panel-chat")?.hidden).toBe(false);
      expect(query("#panel-teams")?.hidden).toBe(true);
      expect(query("#panel-runner")?.hidden).toBe(true);
      expect(query("#panel-repositories")?.hidden).toBe(true);
      expect(query("#panel-settings")?.hidden).toBe(true);
    });

    it("bietet die Reiter Chat, Teams, Runner, Repositories, Ablage und Einstellungen als Tablist an", () => {
      const list = query("[role=tablist]");
      expect(list).not.toBeNull();
      const labels = Array.from(list?.querySelectorAll("[role=tab]") ?? []).map((element) => element.textContent.trim());
      expect(labels).toEqual(["Chat", "Teams", "Runner", "Repositories", "Ablage", "Einstellungen"]);
    });

    it("wechselt den Reiter per Klick über die URL, sodass Zurück und Neuladen ihn behalten", async () => {
      tab("teams")?.click();
      await settle();
      expect(TestBed.inject(Router).url).toContain("tab=teams");
      expect(tab("teams")?.getAttribute("aria-selected")).toBe("true");
      expect(tab("chat")?.getAttribute("aria-selected")).toBe("false");
      expect(query("#panel-teams")?.hidden).toBe(false);
      expect(query("#panel-chat")?.hidden).toBe(true);
    });

    it("liest den Reiter aus der URL und fällt bei Unbekanntem auf den Chat zurück", async () => {
      await harness.navigateByUrl(`/w/${WORKSPACE_ID}/p/${PROJECT_ID}?tab=repositories`);
      await settle();
      expect(tab("repositories")?.getAttribute("aria-selected")).toBe("true");
      expect(query("#panel-repositories")?.hidden).toBe(false);

      await harness.navigateByUrl(`/w/${WORKSPACE_ID}/p/${PROJECT_ID}?tab=gibt-es-nicht`);
      await settle();
      expect(tab("chat")?.getAttribute("aria-selected")).toBe("true");
    });

    it("bedient die Reiter mit Pfeiltasten, Pos1 und Ende", async () => {
      const press = (key: string): void => {
        query("[role=tab][aria-selected=true]")?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      };
      press("ArrowRight");
      await settle();
      expect(tab("teams")?.getAttribute("aria-selected")).toBe("true");
      expect(document.activeElement).toBe(tab("teams"));

      press("End");
      await settle();
      expect(tab("settings")?.getAttribute("aria-selected")).toBe("true");

      press("ArrowRight");
      await settle();
      expect(tab("chat")?.getAttribute("aria-selected")).toBe("true");

      press("ArrowLeft");
      await settle();
      expect(tab("settings")?.getAttribute("aria-selected")).toBe("true");

      press("Home");
      await settle();
      expect(tab("chat")?.getAttribute("aria-selected")).toBe("true");
    });

    it("blendet den Reiter Einstellungen für Mitglieder aus", async () => {
      expect(tab("settings")).not.toBeNull();
      TestBed.inject(WorkspaceState).add({ id: WORKSPACE_ID, name: "Firma", role: "member" });
      await settle();
      expect(tab("settings")).toBeNull();
      expect(query("#panel-settings")).toBeNull();
      expect(query("[role=tablist]")?.querySelectorAll("[role=tab]").length).toBe(5);
    });
  });
});
