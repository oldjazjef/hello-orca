import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import { hostElement } from "../test-dom";
import { catalogFixture, HOST_ID, SOURCE_ID, sourceFixture } from "./knowledge-connectors-test-helpers";
import { KnowledgeSourceDialog } from "./knowledge-source-dialog";
import { KNOWLEDGE_URL, PROJECT_ID, WORKSPACE_ID } from "./knowledge-test-helpers";

describe("KnowledgeSourceDialog", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<KnowledgeSourceDialog>;
  let element: HTMLElement;

  function setup(mode: "create" | "edit", source = mode === "edit" ? sourceFixture() : null) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(KnowledgeSourceDialog);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
    fixture.componentRef.setInput("mode", mode);
    fixture.componentRef.setInput("source", source);
    fixture.componentRef.setInput("catalog", catalogFixture());
    fixture.detectChanges();
    element = hostElement(fixture);
  }

  function click(testId: string): void {
    element.querySelector<HTMLElement>(`[data-testid=${testId}]`)?.click();
    fixture.detectChanges();
  }

  function type(testId: string, value: string): void {
    const input = element.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-testid=${testId}]`);
    if (input === null) {
      throw new Error(`No field ${testId}`);
    }
    input.value = value;
    input.dispatchEvent(new Event("input"));
    fixture.detectChanges();
  }

  afterEach(() => {
    http.verify();
  });

  it("walks through the wizard, tests the connection with a switched-off draft and then saves it switched on", () => {
    setup("create");
    const saved = vi.fn();
    fixture.componentInstance.saved.subscribe(saved);
    expect(element.querySelector("[data-testid=source-steps]")?.textContent).toContain("Connector");

    click("connector-confluence");
    click("source-next");
    // The form comes from the manifest: four fields, the token is a password field.
    expect(element.querySelectorAll("[data-testid=connector-fields] .field")).toHaveLength(4);
    expect(element.querySelector<HTMLInputElement>("[data-testid=field-apiToken]")?.type).toBe("password");
    click("source-next");
    expect(element.querySelector("[data-testid=source-missing]")?.textContent).toContain("Base URL");

    type("field-baseUrl", "https://acme.atlassian.net/wiki");
    type("field-email", "docs@acme.example");
    type("field-apiToken", "secret-token");
    type("field-spaceKeys", "SHOP");
    click("source-next");
    // Host and network: the allowlist names the host of the URL.
    expect(element.textContent).toContain("acme.atlassian.net");
    click("source-next");
    click("source-next");
    click("source-next");
    expect(element.querySelector("[data-testid=source-save]")).not.toBeNull();

    click("source-test");
    const create = http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/sources` });
    expect(create.request.body).toMatchObject({
      connectorId: "confluence",
      name: "Confluence",
      settings: { baseUrl: "https://acme.atlassian.net/wiki", email: "docs@acme.example", spaceKeys: "SHOP" },
      secrets: { apiToken: "secret-token" },
      enabled: false,
      networkMode: "allowlist",
    });
    create.flush({ source: sourceFixture({ enabled: false }), webhookToken: "orca-wh-1" });
    http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/sources/${SOURCE_ID}/test` }).flush({ ok: true, error: null, sampleTitle: "Checkout flow", runId: SOURCE_ID });
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=source-test-ok]")?.textContent).toContain("Checkout flow");

    click("source-save");
    const update = http.expectOne({ method: "PUT", url: `${KNOWLEDGE_URL}/sources/${SOURCE_ID}` });
    expect(update.request.body).toMatchObject({ enabled: true });
    update.flush({ source: sourceFixture(), webhookToken: null });
    // The token of the draft is passed on so the page can show it once.
    expect(saved).toHaveBeenCalledWith({ source: sourceFixture(), webhookToken: "orca-wh-1" });
  });

  it("shows the failure of a connection test", () => {
    setup("create");
    click("connector-confluence");
    click("source-next");
    type("field-baseUrl", "https://acme.atlassian.net/wiki");
    type("field-email", "docs@acme.example");
    type("field-apiToken", "t");
    type("field-spaceKeys", "SHOP");
    for (let step = 0; step < 4; step += 1) {
      click("source-next");
    }
    click("source-test");
    http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/sources` }).flush({ source: sourceFixture({ enabled: false }), webhookToken: null });
    http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/sources/${SOURCE_ID}/test` }).flush({ ok: false, error: "401 Unauthorized", sampleTitle: null, runId: SOURCE_ID });
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=source-test-failed]")?.textContent).toContain("401 Unauthorized");
  });

  it("removes the switched-off draft when the wizard is closed after a test", () => {
    setup("create");
    click("connector-confluence");
    click("source-next");
    type("field-baseUrl", "https://acme.atlassian.net/wiki");
    type("field-email", "docs@acme.example");
    type("field-apiToken", "t");
    type("field-spaceKeys", "SHOP");
    for (let step = 0; step < 4; step += 1) {
      click("source-next");
    }
    click("source-test");
    http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/sources` }).flush({ source: sourceFixture({ enabled: false }), webhookToken: null });
    http.expectOne({ method: "POST", url: `${KNOWLEDGE_URL}/sources/${SOURCE_ID}/test` }).flush({ ok: true, error: null, sampleTitle: null, runId: SOURCE_ID });
    const closed = vi.fn();
    fixture.componentInstance.closed.subscribe(closed);
    element.querySelector<HTMLElement>("button.btn-ghost")?.click();
    http.expectOne({ method: "DELETE", url: `${KNOWLEDGE_URL}/sources/${SOURCE_ID}` }).flush(null, { status: 204, statusText: "No Content" });
    expect(closed).toHaveBeenCalled();
  });

  it("edits on one page: a saved secret shows as set, replacing sends only the new value", () => {
    setup("edit");
    expect(element.querySelector("[data-testid=source-steps]")).toBeNull();
    expect(element.querySelector<HTMLInputElement>("[data-testid=source-name]")?.value).toBe("Confluence space Shop");
    expect(element.querySelector<HTMLInputElement>("[data-testid=field-baseUrl]")?.value).toBe("https://acme.atlassian.net/wiki");
    // The secret never comes back: only "set" with Replace.
    expect(element.querySelector("[data-testid=field-apiToken]")).toBeNull();
    expect(element.querySelector("[data-testid=secret-set-apiToken]")?.textContent).toContain("set");
    expect(element.querySelector("[data-testid=secret-remove-apiToken]")).toBeNull();
    expect(element.querySelector<HTMLSelectElement>("[data-testid=source-host]")?.value).toBe(HOST_ID);

    click("secret-replace-apiToken");
    type("field-apiToken", "new-token");
    type("source-limit-jobs", "5");
    click("source-save");
    const update = http.expectOne({ method: "PUT", url: `${KNOWLEDGE_URL}/sources/${SOURCE_ID}` });
    expect(update.request.body).toMatchObject({
      secrets: { apiToken: "new-token" },
      limits: { maxDocumentsPerSync: 200, maxExtractionJobsPerDay: 5, maxCharsPerDay: 200_000 },
      schedule: { kind: "cron", expression: "0 3 * * *" },
    });
    update.flush({ source: sourceFixture(), webhookToken: null });
  });

  it("asks for a host when a folder is named", () => {
    setup("create");
    click("connector-obsidian");
    click("source-next");
    type("field-vaultPath", "/home/me/vault");
    click("source-next");
    expect(element.querySelector("[data-testid=source-host-folder]")).not.toBeNull();
    // The step does not advance while the host is missing.
    click("source-next");
    expect(element.querySelector("[data-testid=source-steps] .current")?.textContent).toContain("Host and network");
    const select = element.querySelector<HTMLSelectElement>("[data-testid=source-host]");
    if (select !== null) {
      select.value = HOST_ID;
      select.dispatchEvent(new Event("change"));
    }
    fixture.detectChanges();
    expect(element.querySelector("[data-testid=source-host-folder]")).toBeNull();
  });
});
