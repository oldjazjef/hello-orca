import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import type { EmbeddingSettings } from "@orca/protocol";
import { EmbeddingsCard } from "./embeddings-card";

const SETTINGS: EmbeddingSettings = { vector: "unavailable", providerId: null, model: "", providers: [], indexed: 0, total: 0, lastError: null };
const URL = "/api/admin/knowledge/embeddings";

function elementOf(fixture: { readonly nativeElement: unknown }): HTMLElement {
  const element = fixture.nativeElement;
  if (!(element instanceof HTMLElement)) {
    throw new Error("no element");
  }
  return element;
}

describe("EmbeddingsCard", () => {
  function setup(settings: EmbeddingSettings) {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const fixture = TestBed.createComponent(EmbeddingsCard);
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne(URL).flush(settings);
    fixture.detectChanges();
    return { fixture, http, element: elementOf(fixture) };
  }

  it("explains that the database cannot do vector search", () => {
    const { element } = setup(SETTINGS);
    expect(element.textContent).toContain("no vector extension");
    expect(element.querySelector('[data-testid="embeddings-provider"]')).toBeNull();
  });

  it("saves the chosen provider and model", () => {
    const provider = { id: "7d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d", name: "Ollama", workspaceName: "Acme", baseUrl: "http://ollama:11434/v1" };
    const { fixture, http, element } = setup({ ...SETTINGS, vector: "installable", providers: [provider] });
    const select = element.querySelector<HTMLSelectElement>('[data-testid="embeddings-provider"]');
    const model = element.querySelector<HTMLInputElement>('[data-testid="embeddings-model"]');
    if (select !== null && model !== null) {
      select.value = provider.id;
      select.dispatchEvent(new Event("change"));
      model.value = "nomic-embed-text";
      model.dispatchEvent(new Event("input"));
    }
    fixture.detectChanges();
    element.querySelector<HTMLButtonElement>('[data-testid="embeddings-save"]')?.click();
    const request = http.expectOne({ method: "PUT", url: URL });
    expect(request.request.body).toEqual({ providerId: provider.id, model: "nomic-embed-text" });
    request.flush({ ...SETTINGS, vector: "ready", providerId: provider.id, model: "nomic-embed-text", providers: [provider], indexed: 3, total: 5 });
    fixture.detectChanges();
    expect(element.textContent).toContain("3 of 5 entries indexed");
  });
});
