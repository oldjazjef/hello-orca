import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import type { ProjectReference } from "@orca/protocol";
import { hostElement } from "../test-dom";
import { ImageViewerState } from "../ui/image-viewer";
import { draftToSheet, ReferencesSection } from "./references-section";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT_ID = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
const BASE = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}/references`;

const mira: ProjectReference = {
  slug: "mira",
  sheet: { version: 1, name: "Mira", kind: "character", description: "Apprentice mage.",
    context: "Main figure of the forest level.",
    traits: ["red hair"],
    decisions: [{ at: "2026-12-17T09:00:00.000Z", by: "Eme", decision: "No hat", reason: "Hid the face." }],
    palette: ["#d9452b"],
    promptTemplate: "Sprite of Mira, {pose}.",
    linkedFiles: [],
    history: [
      { at: "2026-12-16T10:00:00.000Z", by: "Eme", kind: "created", text: "Mira" },
      { at: "2026-12-17T09:00:00.000Z", by: "Eme", kind: "decision", text: "No hat" },
      { at: "2026-12-17T10:00:00.000Z", by: "Agent (job #4)", kind: "edited", text: "", fields: ["description", "palette"] },
    ],
  },
  problem: null,
  images: [
    {
      id: "7d0b0c1e-2f3a-4b5c-8d6e-7f8091a2b3c4",
      projectId: PROJECT_ID,
      path: "references/mira/front.png",
      mimeType: "image/png",
      sizeBytes: 3,
      sha256: "0".repeat(64),
      updatedBy: { kind: "user", userId: null, name: "Eme" },
      createdAt: "2026-12-16T10:00:00.000Z",
      updatedAt: "2026-12-16T10:00:00.000Z",
    },
  ],
  files: [],
  updatedAt: "2026-12-16T10:00:00.000Z",
};

describe("draftToSheet", () => {
  it("drops empty trait lines and lowercases colours", () => {
    expect(
      draftToSheet({
        name: " Mira ",
        kind: "style",
        description: " x ",
        context: " bg ",
        traits: "a\n\n  b  \n",
        decisions: [
          { at: "2026-12-17T09:00:00.000Z", by: "Eme", decision: " No hat ", reason: " " },
          { by: "", decision: "  ", reason: "dropped" },
        ],
        palette: ["#AABBCC"],
        promptTemplate: " p ",
        linkedFiles: ["art/a.png"],
      }),
    ).toEqual({
      version: 1,
      name: "Mira",
      kind: "style",
      description: "x",
      context: "bg",
      traits: ["a", "b"],
      decisions: [{ at: "2026-12-17T09:00:00.000Z", by: "Eme", decision: "No hat", reason: "" }],
      palette: ["#aabbcc"],
      promptTemplate: "p",
      linkedFiles: ["art/a.png"],
    });
  });
});

describe("ReferencesSection", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<ReferencesSection>;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(ReferencesSection);
    fixture.componentRef.setInput("workspaceId", WORKSPACE_ID);
    fixture.componentRef.setInput("projectId", PROJECT_ID);
    fixture.detectChanges();
  });

  afterEach(() => {
    http.verify();
  });

  function query(selector: string): HTMLElement {
    const found = hostElement(fixture).querySelector(selector);
    if (!(found instanceof HTMLElement)) {
      throw new Error(`${selector} is missing`);
    }
    return found;
  }

  function field(selector: string): HTMLInputElement | HTMLTextAreaElement {
    const found = query(selector);
    if (!(found instanceof HTMLInputElement || found instanceof HTMLTextAreaElement)) {
      throw new Error(`${selector} is not a field`);
    }
    return found;
  }

  function button(selector: string): HTMLButtonElement {
    const found = query(selector);
    if (!(found instanceof HTMLButtonElement)) {
      throw new Error(`${selector} is not a button`);
    }
    return found;
  }

  function type(selector: string, value: string): void {
    const input = field(selector);
    input.value = value;
    input.dispatchEvent(new Event("input"));
    fixture.detectChanges();
  }

  it("shows a linked file with its path and only removes the link", () => {
    const sheet = mira.sheet;
    const image = mira.images[0];
    if (sheet === null || image === undefined) {
      throw new Error("The fixture has no sheet or image");
    }
    http.expectOne(BASE).flush({ references: [{ ...mira, sheet: { ...sheet, linkedFiles: ["art/front.png"] }, images: [{ ...image, path: "art/front.png" }] }] });
    fixture.detectChanges();
    button("[data-testid=reference-card]").click();
    fixture.detectChanges();
    expect(query("[data-testid=reference-images] figcaption").textContent).toBe("art/front.png");
    button("[data-testid=reference-images] figure button").click();
    const request = http.expectOne(`${BASE}/mira`);
    expect(request.request.method).toBe("PUT");
    expect(request.request.body).toMatchObject({ name: "Mira", linkedFiles: [] });
    request.flush({ ...mira, images: [] });
    fixture.detectChanges();
    expect(hostElement(fixture).querySelector("[data-testid=reference-images] img")).toBeNull();
  });

  it("lists references and opens one in the editor", () => {
    http.expectOne(BASE).flush({ references: [mira] });
    fixture.detectChanges();
    const card = button("[data-testid=reference-card]");
    expect(card.textContent).toContain("Mira");
    expect(card.textContent).toContain("1 image");
    card.click();
    fixture.detectChanges();
    expect(field("[data-testid=reference-name]").value).toBe("Mira");
    expect(field("[data-testid=reference-traits]").value).toBe("red hair");
    expect(hostElement(fixture).querySelectorAll("[data-testid=reference-images] img")).toHaveLength(1);
    expect(hostElement(fixture).textContent).toContain("{pose}");
    expect(field("[data-testid=reference-context]").value).toBe("Main figure of the forest level.");
    expect(field("[data-testid=reference-decision-text]").value).toBe("No hat");
    expect(field("[data-testid=reference-decision-reason]").value).toBe("Hid the face.");
    const history = query("[data-testid=reference-history]");
    expect(history.textContent).toContain("History (3)");
    expect(history.querySelector("li")?.textContent).toContain("Edited: description, palette");
    expect(history.textContent).toContain("Agent (job #4)");
  });

  it("shows a card's image full screen without opening the editor, with all images to browse", () => {
    const [front] = mira.images;
    if (front === undefined) {
      throw new Error("image missing");
    }
    const images = ["front", "side", "back", "top"].map((name, at) => ({ ...front, id: `7d0b0c1e-2f3a-4b5c-8d6e-7f8091a2b3c${String(at)}`, path: `references/mira/${name}.png` }));
    http.expectOne(BASE).flush({ references: [{ ...mira, images }] });
    fixture.detectChanges();
    const thumbs = hostElement(fixture).querySelectorAll<HTMLElement>("[data-testid=reference-thumb]");
    expect(thumbs).toHaveLength(3);
    thumbs[1]?.click();
    fixture.detectChanges();
    const viewer = TestBed.inject(ImageViewerState);
    expect(viewer.images().map((image) => image.name)).toEqual(["front.png", "side.png", "back.png", "top.png"]);
    expect(viewer.current()?.name).toBe("side.png");
    expect(viewer.current()?.src).toContain("/7d0b0c1e-2f3a-4b5c-8d6e-7f8091a2b3c1/content");
    expect(hostElement(fixture).querySelector("[data-testid=reference-editor]")).toBeNull();
  });

  it("shows an image of the editor full screen", () => {
    http.expectOne(BASE).flush({ references: [mira] });
    fixture.detectChanges();
    button("[data-testid=reference-card]").click();
    fixture.detectChanges();
    query("[data-testid=reference-image-link]").click();
    expect(TestBed.inject(ImageViewerState).current()?.name).toBe("front.png");
  });

  it("adds a decision and sends it without date so the server dates it", () => {
    http.expectOne(BASE).flush({ references: [mira] });
    fixture.detectChanges();
    button("[data-testid=reference-card]").click();
    fixture.detectChanges();
    button("[data-testid=reference-add-decision]").click();
    fixture.detectChanges();
    const texts = hostElement(fixture).querySelectorAll<HTMLInputElement>("[data-testid=reference-decision-text]");
    expect(texts).toHaveLength(2);
    const added = texts[1];
    if (added === undefined) {
      throw new Error("new decision missing");
    }
    added.value = "Blue cloak only";
    added.dispatchEvent(new Event("input"));
    fixture.detectChanges();
    button("[data-testid=reference-save]").click();
    const request = http.expectOne(`${BASE}/mira`);
    expect(request.request.body).toHaveProperty("decisions", [
      { at: "2026-12-17T09:00:00.000Z", by: "Eme", decision: "No hat", reason: "Hid the face." },
      { by: "", decision: "Blue cloak only", reason: "" },
    ]);
    request.flush(mira);
  });

  it("creates a new reference under a folder derived from the name", () => {
    http.expectOne(BASE).flush({ references: [] });
    fixture.detectChanges();
    button("[data-testid=references-add]").click();
    fixture.detectChanges();
    type("[data-testid=reference-name]", "Old Bob");
    expect(hostElement(fixture).textContent).toContain("references/old-bob/");
    type("[data-testid=reference-traits]", "grey beard\nbrown hat");
    button("[data-testid=reference-add-color]").click();
    fixture.detectChanges();
    button("[data-testid=reference-save]").click();
    const request = http.expectOne(`${BASE}/old-bob`);
    expect(request.request.method).toBe("PUT");
    expect(request.request.body).toEqual({ version: 1, name: "Old Bob", kind: "style", description: "", context: "", traits: ["grey beard", "brown hat"], decisions: [], palette: ["#d9452b"], promptTemplate: "", linkedFiles: [] });
    request.flush({ ...mira, slug: "old-bob", images: [], sheet: { ...mira.sheet, name: "Old Bob" } });
    fixture.detectChanges();
    expect(hostElement(fixture).querySelectorAll("[data-testid=reference-card]")).toHaveLength(1);
    expect(hostElement(fixture).textContent).toContain("Add files");
  });

  it("refuses a name whose folder exists already", () => {
    http.expectOne(BASE).flush({ references: [mira] });
    fixture.detectChanges();
    button("[data-testid=references-add]").click();
    fixture.detectChanges();
    type("[data-testid=reference-name]", "MIRA");
    expect(hostElement(fixture).textContent).toContain("exists already");
    expect(button("[data-testid=reference-save]").disabled).toBe(true);
  });
});
