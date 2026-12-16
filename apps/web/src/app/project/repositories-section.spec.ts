import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { setLocale } from "../i18n/i18n";
import { hostElement } from "../test-dom";
import { RepositoriesSection } from "./repositories-section";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT_ID = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
const PROJECT_URL = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}`;
const repository = {
  id: "9a8b7c6d-1111-4222-8333-444455556666",
  projectId: PROJECT_ID,
  url: "https://github.com/company/game.git",
  defaultBranch: "main",
  alias: "game-client",
  createdAt: "2026-12-05T10:01:00.000Z",
};

describe("RepositoriesSection (repository form)", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<RepositoriesSection>;
  let section: RepositoriesSection;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(RepositoriesSection);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
    fixture.detectChanges();
    section = fixture.componentInstance;
  });

  afterEach(() => {
    setLocale("en");
    http.verify();
  });

  function query(selector: string): HTMLElement | null {
    return hostElement(fixture).querySelector<HTMLElement>(selector);
  }

  it("prefills the default branch with \"main\" and requires alias and URL", () => {
    expect(section.form.controls.defaultBranch.value).toBe("main");
    section.form.markAllAsTouched();
    expect(section.form.controls.alias.invalid).toBe(true);
    expect(section.form.controls.url.invalid).toBe(true);
    section.form.controls.alias.setValue("game-client");
    section.form.controls.url.setValue("https://github.com/company/game.git");
    expect(section.form.valid).toBe(true);
  });

  it("checks aliases like the server (folder name)", () => {
    const { alias } = section.form.controls;
    for (const bad of ["", "Game", "-client", "a b", "a/b", "a_b", "x".repeat(64)]) {
      alias.setValue(bad);
      expect(alias.invalid, bad).toBe(true);
    }
    for (const ok of ["a", "game-client", "0assets", "x".repeat(63)]) {
      alias.setValue(ok);
      expect(alias.valid, ok).toBe(true);
    }
  });

  it("accepts https, ssh and git@ URLs, rejects others and URLs with credentials", () => {
    const { url } = section.form.controls;
    for (const ok of ["https://github.com/a/b.git", "ssh://git@host.example/a/b.git", "git@github.com:a/b.git"]) {
      url.setValue(ok);
      expect(url.valid, ok).toBe(true);
    }
    for (const bad of ["", "http://github.com/a/b.git", "ftp://x/a", "github.com/a/b", "https://user:pw@github.com/a/b.git", "https://token@github.com/a/b.git"]) {
      url.setValue(bad);
      expect(url.invalid, bad).toBe(true);
    }
  });

  it("shows the error message in the template once the field was touched", () => {
    section.form.controls.url.setValue("http://x");
    section.form.markAllAsTouched();
    fixture.detectChanges();
    expect(query("form")?.textContent).toContain("https:// or ssh address");
  });

  it("shows the error message in German when the language is German", () => {
    setLocale("de");
    section.form.controls.url.setValue("http://x");
    section.form.markAllAsTouched();
    fixture.detectChanges();
    expect(query("form")?.textContent).toContain("https://- oder ssh-Adresse");
  });

  it("sends nothing for invalid input", () => {
    section.add();
    http.expectNone(`${PROJECT_URL}/repositories`);
  });

  it("adds a repository with normalized values and shows it in the list", () => {
    section.form.setValue({ alias: " game-client ", url: " https://github.com/company/game.git ", defaultBranch: "develop" });
    section.add();
    const request = http.expectOne(`${PROJECT_URL}/repositories`);
    expect(request.request.method).toBe("POST");
    expect(request.request.body).toEqual({ alias: "game-client", url: "https://github.com/company/game.git", defaultBranch: "develop" });
    request.flush({ ...repository, defaultBranch: "develop" });
    fixture.detectChanges();
    expect(query("[data-testid=repo-list]")?.textContent).toContain("game-client");
    expect(section.form.controls.defaultBranch.value).toBe("main");
  });

  it("shows the server message for a duplicate alias (409)", () => {
    section.form.setValue({ alias: "game-client", url: "https://github.com/company/game.git", defaultBranch: "main" });
    section.add();
    http.expectOne(`${PROJECT_URL}/repositories`).flush({ message: "The alias \"game-client\" is already used in this project." }, { status: 409, statusText: "Conflict" });
    fixture.detectChanges();
    expect(query("[data-testid=repo-error]")?.textContent).toContain("already used");
  });

  it("removes a repository", () => {
    section.form.setValue({ alias: "game-client", url: "https://github.com/company/game.git", defaultBranch: "main" });
    section.add();
    http.expectOne(`${PROJECT_URL}/repositories`).flush(repository);
    fixture.detectChanges();
    const removeButton = query("[data-testid=repo-list] button");
    expect(removeButton).not.toBeNull();
    removeButton?.click();
    const request = http.expectOne(`${PROJECT_URL}/repositories/${repository.id}`);
    expect(request.request.method).toBe("DELETE");
    expect(request.request.body).toEqual({});
    request.flush({ ok: true });
    fixture.detectChanges();
    expect(query("[data-testid=repo-list]")).toBeNull();
  });

  it("shows members only the list, without form and without \"Remove\"", () => {
    fixture.componentRef.setInput("initial", [repository]);
    fixture.componentRef.setInput("canManage", false);
    section.ngOnInit();
    fixture.detectChanges();
    expect(query("[data-testid=repo-list]")?.textContent).toContain("game-client");
    expect(query("[data-testid=repo-list] button")).toBeNull();
    expect(query("form")).toBeNull();
    expect(query("[data-testid=repo-readonly-hint]")?.textContent).toContain("owners and admins");
  });

  it("shows owners and admins the form and \"Remove\"", () => {
    fixture.componentRef.setInput("initial", [repository]);
    section.ngOnInit();
    fixture.detectChanges();
    expect(query("form")).not.toBeNull();
    expect(query("[data-testid=repo-list] button")).not.toBeNull();
    expect(query("[data-testid=repo-readonly-hint]")).toBeNull();
  });
});
