import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { type ComponentFixture, TestBed } from "@angular/core/testing";
import type { ChatQuestion, ImageReview, ProjectFile } from "@orca/protocol";
import { hostElement } from "../test-dom";
import { ImageViewerState } from "../ui/image-viewer";
import { ChatStore } from "./chat-store";
import { relativePosition, ReviewPanel } from "./review-panel";

const WORKSPACE_ID = "0c9c4a3e-5f7a-4f55-9d5e-6f5d1d1c9b01";
const PROJECT_ID = "5b0f7a0e-8f0e-4c53-8f6d-1d2e3f4a5b6c";
const QUESTION_ID = "abababab-abab-4bab-8bab-abababababab";
const BASE = `/api/workspaces/${WORKSPACE_ID}/projects/${PROJECT_ID}`;

function file(id: string, path: string): ProjectFile {
  return {
    id,
    projectId: PROJECT_ID,
    path,
    mimeType: "image/png",
    sizeBytes: 3,
    sha256: "0".repeat(64),
    updatedBy: { kind: "agent", jobId: null, jobNumber: 3, name: "Agent artist" },
    createdAt: "2026-12-16T10:00:00.000Z",
    updatedAt: "2026-12-16T10:00:00.000Z",
  };
}

const review: ImageReview = {
  reference: { slug: "mira", name: "Mira", images: [file("11111111-1111-4111-8111-111111111111", "references/mira/front.png")] },
  images: [file("22222222-2222-4222-8222-222222222222", "art/run-1.png"), file("33333333-3333-4333-8333-333333333333", "art/run-2.png")],
  verdicts: null,
};

function question(overrides: Partial<ChatQuestion> = {}): ChatQuestion {
  return {
    id: QUESTION_ID,
    status: "pending",
    answerMessageId: null,
    options: [],
    recommended: null,
    choice: null,
    answerText: null,
    answeredBy: null,
    threadId: null,
    mirror: true,
    review,
    ...overrides,
  };
}

describe("ReviewPanel", () => {
  let http: HttpTestingController;
  let fixture: ComponentFixture<ReviewPanel>;

  function setUp(q: ChatQuestion): void {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting(), { provide: ChatStore, useValue: { projectScope: { workspaceId: WORKSPACE_ID, projectId: PROJECT_ID } } }],
    });
    http = TestBed.inject(HttpTestingController);
    fixture = TestBed.createComponent(ReviewPanel);
    fixture.componentRef.setInput("question", q);
    fixture.componentRef.setInput("review", q.review);
    fixture.detectChanges();
  }

  afterEach(() => {
    http.verify();
  });

  function all(selector: string): HTMLElement[] {
    return Array.from(hostElement(fixture).querySelectorAll<HTMLElement>(selector));
  }

  it("shows the reference next to the results and sends one verdict per image with comment and marks", () => {
    setUp(question());
    expect(hostElement(fixture).textContent).toContain("Reference: Mira");
    expect(all("[data-testid=review-image]")).toHaveLength(2);
    const send = all("[data-testid=review-send]")[0];
    expect(send?.hasAttribute("disabled")).toBe(true);

    all("[data-testid=review-approve]")[0]?.click();
    all("[data-testid=review-reject]")[1]?.click();
    fixture.detectChanges();
    const comment = hostElement(fixture).querySelector<HTMLTextAreaElement>("[data-testid=review-comment]");
    if (comment === null) {
      throw new Error("comment field is missing");
    }
    comment.value = "Hair is brown";
    comment.dispatchEvent(new Event("input"));
    const imageButton = all("[data-testid=review-image] .image-button")[0];
    imageButton?.dispatchEvent(new MouseEvent("click", { clientX: 0, clientY: 0 }));
    fixture.detectChanges();
    expect(all(".mark")).toHaveLength(1);

    all("[data-testid=review-send]")[0]?.click();
    const request = http.expectOne(`${BASE}/questions/${QUESTION_ID}/review`);
    expect(request.request.body).toEqual({
      verdicts: [
        { approved: true, comment: "", marks: [] },
        { approved: false, comment: "Hair is brown", marks: [{ x: 0, y: 0 }] },
      ],
      comment: "",
    });
    request.flush({});
  });

  it("opens images full screen on a click, also while a rejected image takes marks", () => {
    setUp(question());
    const viewer = TestBed.inject(ImageViewerState);
    all("[data-testid=review-image-link]")[0]?.click();
    expect(viewer.images().map((image) => image.name)).toEqual(["front.png", "run-1.png", "run-2.png"]);
    expect(viewer.current()?.name).toBe("run-1.png");
    all("[data-testid=review-reference-link]")[0]?.click();
    expect(viewer.current()?.name).toBe("front.png");
    viewer.close();

    all("[data-testid=review-reject]")[1]?.click();
    fixture.detectChanges();
    all(".image-button")[0]?.click();
    expect(viewer.isOpen()).toBe(false);
    all("[data-testid=review-enlarge]")[0]?.click();
    expect(viewer.current()?.name).toBe("run-2.png");
  });

  it("after the review shows the verdicts and adds an approved image to the reference", () => {
    setUp(
      question({
        status: "answered",
        answeredBy: "Eme",
        review: { ...review, verdicts: [{ approved: true, comment: "", marks: [] }, { approved: false, comment: "Hair is brown", marks: [{ x: 0.5, y: 0.2 }] }] },
      }),
    );
    expect(hostElement(fixture).textContent).toContain("Approved");
    expect(hostElement(fixture).textContent).toContain("Hair is brown");
    expect(all("[data-testid=review-send]")).toHaveLength(0);
    const buttons = all("[data-testid=review-to-reference]");
    expect(buttons).toHaveLength(1);
    buttons[0]?.click();
    const request = http.expectOne(`${BASE}/references/mira/images`);
    expect(request.request.body).toEqual({ fileId: "22222222-2222-4222-8222-222222222222" });
    request.flush({ slug: "mira", sheet: null, problem: "x", images: [], updatedAt: "2026-12-16T10:00:00.000Z" });
    fixture.detectChanges();
    expect(hostElement(fixture).textContent).toContain("Added to “Mira”");
  });

  it("computes marks relative to the image", () => {
    const element = document.createElement("div");
    element.getBoundingClientRect = () => DOMRect.fromRect({ x: 10, y: 20, width: 100, height: 50 });
    expect(relativePosition(new MouseEvent("click", { clientX: 60, clientY: 45 }), element)).toEqual({ x: 0.5, y: 0.5 });
    expect(relativePosition(new MouseEvent("click", { clientX: 500, clientY: 0 }), element)).toEqual({ x: 1, y: 0 });
  });
});
