import { provideHttpClient } from "@angular/common/http";
import { HttpTestingController, provideHttpClientTesting } from "@angular/common/http/testing";
import { TestBed } from "@angular/core/testing";
import type { KnowledgeHealth } from "@orca/protocol";
import { healthVerdict, KnowledgeHealthView, sparklinePoints } from "./knowledge-health";
import { KNOWLEDGE_URL, PROJECT_ID, WORKSPACE_ID } from "./knowledge-test-helpers";

const HEALTH: KnowledgeHealth = {
  score: 72,
  counts: { entries: 10, approved: 8, proposed: 2, outdated: 1, contradictions: 1, stale: 2, gaps: 0, requirements: 0, coveredRequirements: 0 },
  components: [
    { name: "review", weight: 25, value: 0.8 },
    { name: "coverage", weight: 10, value: null },
  ],
  history: [
    { day: "2026-11-01", score: 40 },
    { day: "2026-12-01", score: 72 },
  ],
};

function elementOf(fixture: { readonly nativeElement: unknown }): HTMLElement {
  const element = fixture.nativeElement;
  if (!(element instanceof HTMLElement)) {
    throw new Error("no element");
  }
  return element;
}

describe("knowledge health", () => {
  it("places the history on a time axis with a fixed 0–100 value axis", () => {
    const [first, last] = sparklinePoints([
      { day: "2026-12-01", score: 0 },
      { day: "2026-12-11", score: 100 },
    ]);
    expect(first?.x).toBeLessThan(last?.x ?? 0);
    expect(first?.y).toBeGreaterThan(last?.y ?? 0);
    expect(sparklinePoints([])).toEqual([]);
  });

  it("names the score", () => {
    expect([healthVerdict(80), healthVerdict(50), healthVerdict(49)]).toEqual(["good", "fair", "poor"]);
  });

  it("shows the score, its parts and the history", () => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    const fixture = TestBed.createComponent(KnowledgeHealthView);
    fixture.componentRef.setInput("base", { kind: "project", workspaceId: WORKSPACE_ID, projectId: PROJECT_ID });
    fixture.detectChanges();
    TestBed.inject(HttpTestingController).expectOne(`${KNOWLEDGE_URL}/health`).flush(HEALTH);
    fixture.detectChanges();
    const element = elementOf(fixture);
    expect(element.querySelector('[data-testid="knowledge-health-score"]')?.textContent.trim()).toBe("72");
    expect(element.querySelectorAll('[data-testid="knowledge-health-component"]')).toHaveLength(2);
    expect(element.textContent).toContain("8 approved, 2 waiting for review");
    expect(element.textContent).toContain("Not counted");
    expect(element.querySelector('[data-testid="knowledge-health-spark"]')).not.toBeNull();
  });
});
