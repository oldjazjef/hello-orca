import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { DEFAULT_KNOWLEDGE_SETTINGS } from "@orca/protocol";
import { hostElement } from "../test-dom";
import { KnowledgeSettingsSection } from "./knowledge-settings-section";
import { KNOWLEDGE_URL, PROJECT_ID, WORKSPACE_ID } from "./knowledge-test-helpers";

const OTHER_PROJECT = "99999999-9999-4999-8999-999999999999";

describe("KnowledgeSettingsSection", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<KnowledgeSettingsSection>;

  function setup(canEdit: boolean): HTMLElement {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(KnowledgeSettingsSection);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
    fixture.componentRef.setInput("canEdit", canEdit);
    fixture.detectChanges();
    http.expectOne(`${KNOWLEDGE_URL}/settings`).flush(DEFAULT_KNOWLEDGE_SETTINGS);
    http.expectOne(`/api/workspaces/${WORKSPACE_ID}/projects`).flush({
      projects: [
        { id: PROJECT_ID, workspaceId: WORKSPACE_ID, name: "Web shop", description: "", createdAt: "2026-12-01T10:00:00.000Z", archivedAt: null, remoteWorkAllowed: true },
        { id: OTHER_PROJECT, workspaceId: WORKSPACE_ID, name: "Admin tool", description: "", createdAt: "2026-12-01T10:00:00.000Z", archivedAt: null, remoteWorkAllowed: true },
      ],
    });
    fixture.detectChanges();
    return hostElement(fixture);
  }

  afterEach(() => {
    http.verify();
  });

  it("explains each proactivity level and saves the changes", () => {
    const element = setup(true);
    expect(element.querySelectorAll("input[name=knowledge-proactivity]")).toHaveLength(5);
    expect(element.querySelector<HTMLInputElement>("[data-testid=knowledge-proactivity-silent]")?.checked).toBe(true);
    expect(element.textContent).toContain("The chat asks whether to apply");

    element.querySelector<HTMLInputElement>("[data-testid=knowledge-proactivity-hints]")?.click();
    fixture.detectChanges();
    const hints = element.querySelector<HTMLSelectElement>("[data-testid=knowledge-max-hints]");
    expect(hints?.value).toBe("3");
    if (hints !== null) {
      hints.value = "5";
      hints.dispatchEvent(new Event("change"));
    }
    element.querySelector<HTMLInputElement>("[data-testid=knowledge-trusted-chat_message]")?.click();
    const sharing = element.querySelector<HTMLSelectElement>("[data-testid=knowledge-share-with]");
    if (sharing !== null) {
      sharing.value = "selected";
      sharing.dispatchEvent(new Event("change"));
    }
    fixture.detectChanges();
    element.querySelector<HTMLInputElement>("[data-testid=knowledge-share-project]")?.click();
    element.querySelector<HTMLInputElement>("[data-testid=knowledge-counts-as-waiting]")?.click();
    fixture.detectChanges();
    expect(element.querySelectorAll("[data-testid=knowledge-share-project]")).toHaveLength(1);
    element.querySelector("[data-testid=knowledge-settings-form]")?.dispatchEvent(new Event("submit"));

    const request = http.expectOne({ method: "PUT", url: `${KNOWLEDGE_URL}/settings` });
    expect(request.request.body).toEqual({
      proactivity: "hints",
      trustedSources: ["repo_file", "human_answer"],
      reviewers: "owner_admin",
      shareWith: "selected",
      shareProjectIds: [OTHER_PROJECT],
      reviewCountsAsWaiting: false,
      maxHints: 5,
      suppressedEntryIds: [],
    });
    request.flush({ ...DEFAULT_KNOWLEDGE_SETTINGS, proactivity: "hints" });
    fixture.detectChanges();
    expect(element.textContent).toContain("Saved.");
  });

  it("is read-only for members", () => {
    const element = setup(false);
    expect(element.textContent).toContain("Only owners and admins can change these settings.");
    expect(element.querySelector("[data-testid=knowledge-settings-save]")).toBeNull();
    expect(element.querySelector<HTMLFieldSetElement>("fieldset")?.disabled).toBe(true);
  });
});
